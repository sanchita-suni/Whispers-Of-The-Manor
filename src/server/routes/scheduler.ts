/**
 * The manor's clock. One task, `cycle-tick`, fires at each phase deadline and
 * flips the game forward:
 *
 *   NIGHT deadline -> DAWN: NPCs take their turn, the night resolves
 *     (strike -> vote -> win check), the story is posted, the next DAY begins —
 *     or the game ends and the Ledger of Lies is published.
 *   DAY deadline -> DUSK: the acting window reopens (phase -> NIGHT, AP refills).
 *
 * Each successful tick schedules the next one at the new deadline (one-shot
 * runAt jobs, so the mod-configured cycle length is honoured per game rather
 * than baked into a static cron). Double-fires are neutralised by the
 * (kind, cycle) locks in state.ts — the loser of the hSetNX race exits with no
 * side effects. Missed ticks are re-armed by rearmIfOverdue in the game routes.
 */

import { context, reddit, scheduler } from '@devvit/web/server';
import { Hono } from 'hono';

import {
  assignRoles,
  npcChooseActions,
  npcClaimRoom,
  refillAp,
  resolveNight,
  validateAction,
} from '../../shared/engine';
import { isNpcId } from '../../shared/constants';
import type { Player, Role } from '../../shared/types';
import { getCycleMs } from '../core/config';
import { dawnNarration, ledgerOfLies, npcTestimony } from '../core/prose';
import {
  acquireLock,
  addNarration,
  addReport,
  getActions,
  getAllPlayers,
  getReports,
  getState,
  getUserActions,
  getVotes,
  recordAction,
  resetForNewMatch,
  saveLastMatch,
  setState,
  updatePlayers,
} from '../core/state';

export const schedulerRoutes = new Hono();

const CYCLE_TICK_JOB = 'cycle-tick';

/** How long the reveal lingers before the post deals a fresh match. */
const REVEAL_MS = 90_000;

/**
 * NPCs move late, at dawn, after every human has committed: they must never
 * have information a human couldn't. Each living NPC without actions this
 * cycle takes 1–2 policy actions and files a report (lying 20% of the time),
 * posted by the app account with a clear staff crest so a human never mistakes
 * it for a player.
 */
/**
 * Runs every living NPC's night and records their ledger rows, returning the
 * combined staff testimony as markdown (or '' if none). Nothing is posted here:
 * the caller folds this text into the single dawn comment, because Reddit
 * rate-limits the app account to ~1 comment every few seconds and one tick must
 * emit at most one comment. Ledger rows are written unconditionally, so the
 * reveal stays complete even if that comment is later dropped.
 */
async function runNpcTurn(postId: string, cycle: number): Promise<string> {
  const players = await getAllPlayers(postId);
  const state = await getState(postId);
  const lines: string[] = [];

  for (const npc of players.filter((p) => isNpcId(p.userId) && p.alive)) {
    const existing = await getUserActions(postId, npc.userId, cycle);
    if (existing.length > 0) continue;

    let current = npc;
    for (const action of npcChooseActions(npc, cycle, Math.random)) {
      const verdict = validateAction(current, action, state);
      if (!verdict.ok) break; // an NPC obeys the same rules as everyone else
      current = await recordAction(postId, action);
    }

    const acted = await getUserActions(postId, npc.userId, cycle);
    const last = acted[acted.length - 1];
    if (!last) continue;

    const claimedRoom = npcClaimRoom(last.trueRoom, Math.random);
    // Living residents this NPC might point a finger at — the human included.
    const suspects = players
      .filter((p) => p.alive && p.userId !== npc.userId)
      .map((p) => p.username);
    try {
      await addReport(postId, { userId: npc.userId, claimedRoom, commentId: '' });
      lines.push(npcTestimony({ userId: npc.userId, username: npc.username, claimedRoom, suspects }));
    } catch (error) {
      console.error(`[manor:${postId}] npc report failed for ${npc.userId}:`, error);
    }
  }

  return lines.length > 0
    ? `\n\n---\n\n**The staff give their accounts:**\n\n${lines.join('\n\n')}`
    : '';
}

/** DAWN: resolve the night that just ended. */
async function resolveDawn(postId: string): Promise<void> {
  const state = await getState(postId);
  if (!(await acquireLock(postId, 'dawn', state.cycle))) return; // double-fire: no-op

  // NPCs move first (recording their ledger rows); their testimony rides along
  // in the single dawn comment below.
  const staffTestimony = await runNpcTurn(postId, state.cycle);

  const [players, actions, votes] = await Promise.all([
    getAllPlayers(postId),
    getActions(postId, state.cycle),
    getVotes(postId, state.cycle),
  ]);

  const result = resolveNight(state, actions, votes, players);
  const ended = result.nextState.phase === 'ENDED';
  const cycleMs = await getCycleMs();

  // Persist the resolved board with fresh AP for the coming night.
  await updatePlayers(postId, result.players.map(refillAp));

  const narration = dawnNarration({
    cycle: state.cycle,
    ...(result.eliminated ? { eliminated: result.eliminated } : {}),
    ...(eliminatedRoomOf(result.eliminated, actions) ?? {}),
    ...(result.banished ? { banished: result.banished } : {}),
    ...(result.nextState.winner ? { winner: result.nextState.winner } : {}),
  });
  await addNarration(postId, state.cycle, narration);

  await setState({
    ...result.nextState,
    phaseEndsAt: Date.now() + (ended ? REVEAL_MS : cycleMs),
  });

  // ONE comment per tick. On the final dawn it also carries the full Ledger of
  // Lies, so the reveal never races a separate comment against the rate limit.
  let dawnText = narration + staffTestimony;
  if (ended) {
    dawnText += '\n\n---\n\n' + (await buildEnding(postId, result.players, result.nextState.winner as Role));
  }
  try {
    await reddit.submitComment({ id: postId as `t3_${string}`, text: dawnText, runAs: 'APP' });
  } catch (error) {
    console.error(`[manor:${postId}] dawn comment failed:`, error);
  }

  if (ended) {
    // Keep the post alive: after the reveal lingers, deal a fresh match.
    await scheduler.runJob({
      name: CYCLE_TICK_JOB,
      data: { postId, restart: true },
      runAt: new Date(Date.now() + REVEAL_MS),
    });
  } else {
    await scheduler.runJob({
      name: CYCLE_TICK_JOB,
      data: { postId },
      runAt: new Date(Date.now() + cycleMs),
    });
  }
}

/** Deals a brand-new match on the same post once the reveal has been seen. */
async function restartMatch(postId: string): Promise<void> {
  const state = await getState(postId);
  if (state.phase !== 'ENDED') return; // only a finished game restarts

  const humans = (await getAllPlayers(postId)).filter((p) => !isNpcId(p.userId));
  if (humans.length === 0) {
    console.log(`[manor:${postId}] no humans remain; leaving the manor at rest`);
    return;
  }

  const dealt = assignRoles(humans);
  const cycleMs = await getCycleMs();
  const phaseEndsAt = Date.now() + cycleMs;
  await resetForNewMatch(postId, dealt, phaseEndsAt, state.maxCycles);
  await scheduler.runJob({ name: CYCLE_TICK_JOB, data: { postId }, runAt: new Date(phaseEndsAt) });

  try {
    await reddit.submitComment({
      id: postId as `t3_${string}`,
      text: '**The manor stirs anew.** Fresh roles are dealt and the candles relit — a new night falls. Take your places.',
      runAs: 'APP',
    });
  } catch (error) {
    console.error(`[manor:${postId}] restart comment failed:`, error);
  }
}

function eliminatedRoomOf(
  eliminated: Player | undefined,
  actions: Awaited<ReturnType<typeof getActions>>
): { eliminatedRoom: (typeof actions)[number]['trueRoom'] } | null {
  if (!eliminated) return null;
  const last = actions.filter((a) => a.userId === eliminated.userId).at(-1);
  return last ? { eliminatedRoom: last.trueRoom } : null;
}

/**
 * Builds the reveal text (the full Ledger of Lies) and saves the spectate
 * snapshot. Returns the markdown to fold into the final dawn comment — it is
 * NOT posted here, so the ending is a single comment, never two racing the
 * rate limit.
 */
async function buildEnding(postId: string, players: Player[], winner: Role): Promise<string> {
  const ledger = await getReports(postId);
  const usernames: Record<string, string> = {};
  const roles: Record<string, Role> = {};
  for (const p of players) {
    usernames[p.userId] = p.username;
    roles[p.userId] = p.role;
  }

  await saveLastMatch({ endedAt: Date.now(), winner, roles, usernames, ledger });
  console.log(`[manor:${postId}] game ended; winner=${winner}; ledger rows=${ledger.length}`);
  return ledgerOfLies(ledger, usernames);
}

/** DUSK: reopen the acting window. */
async function fallDusk(postId: string): Promise<void> {
  const state = await getState(postId);
  if (!(await acquireLock(postId, 'dusk', state.cycle))) return;

  const cycleMs = await getCycleMs();
  await setState({ ...state, phase: 'NIGHT', phaseEndsAt: Date.now() + cycleMs });
  await scheduler.runJob({
    name: CYCLE_TICK_JOB,
    data: { postId },
    runAt: new Date(Date.now() + cycleMs),
  });

  try {
    await reddit.submitComment({
      id: postId as `t3_${string}`,
      text: `**Dusk, Cycle ${state.cycle}.** The lamps are doused one by one. Choose your room, and choose what you will say about it.`,
      runAs: 'APP',
    });
  } catch (error) {
    console.error(`[manor:${postId}] dusk comment failed:`, error);
  }
}

schedulerRoutes.post('/cycle-tick', async (c) => {
  try {
    const body = await c.req
      .json<{ data?: { postId?: string; restart?: boolean } }>()
      .catch(() => ({}) as never);
    const postId = body?.data?.postId ?? context.postId;
    if (!postId) throw new Error('cycle-tick without a postId');

    const state = await getState(postId);
    console.log(
      `[manor:${postId}] tick phase=${state.phase} cycle=${state.cycle}${body?.data?.restart ? ' (restart)' : ''}`
    );

    if (body?.data?.restart) await restartMatch(postId);
    else if (state.phase === 'NIGHT') await resolveDawn(postId);
    else if (state.phase === 'DAY') await fallDusk(postId);
    // LOBBY: nothing to advance; ENDED (without restart): the clock has stopped.

    return c.json({ status: 'ok' }, 200);
  } catch (error) {
    console.error('cycle-tick failed:', error);
    return c.json({ status: 'error' }, 500);
  }
});
