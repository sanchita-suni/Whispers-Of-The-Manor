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

import { npcChooseActions, npcClaimRoom, refillAp, resolveNight, validateAction } from '../../shared/engine';
import { isNpcId } from '../../shared/constants';
import type { Player, Role } from '../../shared/types';
import { getCycleMs } from '../core/config';
import { dawnNarration, ledgerOfLies, reportComment } from '../core/prose';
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
  saveLastMatch,
  setState,
  updatePlayers,
} from '../core/state';

export const schedulerRoutes = new Hono();

const CYCLE_TICK_JOB = 'cycle-tick';

/**
 * NPCs move late, at dawn, after every human has committed: they must never
 * have information a human couldn't. Each living NPC without actions this
 * cycle takes 1–2 policy actions and files a report (lying 20% of the time),
 * posted by the app account with a clear staff crest so a human never mistakes
 * it for a player.
 */
async function runNpcTurn(postId: string, cycle: number): Promise<void> {
  const players = await getAllPlayers(postId);
  const state = await getState(postId);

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
    try {
      const comment = await reddit.submitComment({
        id: postId as `t3_${string}`,
        text: reportComment({
          username: npc.username,
          claimedRoom,
          cycle,
          isNpc: true,
        }),
        runAs: 'APP', // staff testimony is the manor speaking, never a real account
      });
      await addReport(postId, { userId: npc.userId, claimedRoom, commentId: comment.id });
    } catch (error) {
      // A failed comment must not block resolution; the night still resolves.
      console.error(`[manor:${postId}] npc report failed for ${npc.userId}:`, error);
    }
  }
}

/** DAWN: resolve the night that just ended. */
async function resolveDawn(postId: string): Promise<void> {
  const state = await getState(postId);
  if (!(await acquireLock(postId, 'dawn', state.cycle))) return; // double-fire: no-op

  await runNpcTurn(postId, state.cycle);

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
    phaseEndsAt: ended ? Date.now() : Date.now() + cycleMs,
  });

  try {
    await reddit.submitComment({ id: postId as `t3_${string}`, text: narration, runAs: 'APP' });
  } catch (error) {
    console.error(`[manor:${postId}] dawn comment failed:`, error);
  }

  if (ended) {
    await publishEnding(postId, result.players, result.nextState.winner as Role);
  } else {
    await scheduler.runJob({
      name: CYCLE_TICK_JOB,
      data: { postId },
      runAt: new Date(Date.now() + cycleMs),
    });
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

/** The reveal: full Ledger of Lies as a comment, plus the spectate snapshot. */
async function publishEnding(postId: string, players: Player[], winner: Role): Promise<void> {
  const ledger = await getReports(postId);
  const usernames: Record<string, string> = {};
  const roles: Record<string, Role> = {};
  for (const p of players) {
    usernames[p.userId] = p.username;
    roles[p.userId] = p.role;
  }

  try {
    await reddit.submitComment({
      id: postId as `t3_${string}`,
      text: ledgerOfLies(ledger, usernames),
      runAs: 'APP',
    });
  } catch (error) {
    console.error(`[manor:${postId}] ledger comment failed:`, error);
  }

  await saveLastMatch({ endedAt: Date.now(), winner, roles, usernames, ledger });
  console.log(`[manor:${postId}] game ended; winner=${winner}; ledger rows=${ledger.length}`);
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
    const body = await c.req.json<{ data?: { postId?: string } }>().catch(() => ({}) as never);
    const postId = body?.data?.postId ?? context.postId;
    if (!postId) throw new Error('cycle-tick without a postId');

    const state = await getState(postId);
    console.log(`[manor:${postId}] tick phase=${state.phase} cycle=${state.cycle}`);

    if (state.phase === 'NIGHT') await resolveDawn(postId);
    else if (state.phase === 'DAY') await fallDusk(postId);
    // LOBBY: nothing to advance; ENDED: the clock has stopped.

    return c.json({ status: 'ok' }, 200);
  } catch (error) {
    console.error('cycle-tick failed:', error);
    return c.json({ status: 'error' }, 500);
  }
});
