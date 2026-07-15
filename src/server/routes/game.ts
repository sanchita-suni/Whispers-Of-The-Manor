/**
 * The player-facing API. Every endpoint is server-authoritative: the client
 * sends intent, the engine rules on it, Redis records it. Nothing in a request
 * body is ever trusted as game state.
 */

import { context, reddit, scheduler } from '@devvit/web/server';
import { Hono } from 'hono';

import type {
  ActionRequest,
  ActionResponse,
  ErrorResponse,
  JoinResponse,
  RedactedState,
  ReportRequest,
  ReportResponse,
  SpectateResponse,
  VoteRequest,
} from '../../shared/api';
import { MAX_CYCLES, MAX_PLAYERS } from '../../shared/constants';
import {
  assignRoles,
  generateClue,
  resolveWatch,
  validateAction,
} from '../../shared/engine';
import { isActionType, isRoom, StateError } from '../core/validation';
import type { Action, Player } from '../../shared/types';
import { getCycleMs } from '../core/config';
import { reportComment } from '../core/prose';
import { buildRedactedState } from '../core/redact';
import {
  acquireLock,
  addClue,
  addPlayer,
  addReport,
  castVote,
  getActions,
  getAllPlayers,
  getCluesForUser,
  getLastMatch,
  getNarrations,
  getReports,
  getState,
  getUserActions,
  getVotes,
  recordAction,
  setState,
  tryGetPlayer,
  updatePlayers,
} from '../core/state';

export const game = new Hono();

/** The scheduler task name; must match the key in devvit.json `scheduler.tasks`. */
export const CYCLE_TICK_JOB = 'cycle-tick';
const RESTART_REARM_GRACE_MS = 30_000;

function requireAuth(): { postId: string; userId: string; username: string } {
  const { postId, userId, username } = context;
  if (!postId) throw new StateError('no postId in request context');
  if (!userId || !username) throw new StateError('you must be logged in to enter the manor');
  return { postId, userId, username };
}

function errorStatus(error: unknown): 400 | 401 | 409 {
  const message = error instanceof Error ? error.message : '';
  if (/logged in/.test(message)) return 401;
  if (/already/.test(message)) return 409;
  return 400;
}

function toError(error: unknown): ErrorResponse {
  return {
    status: 'error',
    message: error instanceof Error ? error.message : 'the manor declines to answer',
  };
}

/** Assembles the caller's redacted view. The ONLY reader the client has. */
async function viewFor(postId: string, viewerId: string | null): Promise<RedactedState> {
  const state = await getState(postId);
  const [players, votes, narrations] = await Promise.all([
    getAllPlayers(postId),
    getVotes(postId, state.cycle),
    getNarrations(postId),
  ]);
  const viewer = viewerId ? players.find((p) => p.userId === viewerId) : undefined;
  const [viewerClues, viewerActions, reportsThisCycle] = viewer
    ? await Promise.all([
        getCluesForUser(postId, viewer.userId),
        getUserActions(postId, viewer.userId, state.cycle),
        getReports(postId, state.cycle),
      ])
    : [[], [], []];
  // The ledger crosses into the payload only via `reveal`, which
  // buildRedactedState populates exclusively when phase === 'ENDED'.
  const ledger = state.phase === 'ENDED' ? await getReports(postId) : [];

  return buildRedactedState({
    state,
    players,
    votes,
    narrations,
    viewerId,
    viewerClues,
    viewerActions,
    viewerHasReported: viewer
      ? reportsThisCycle.some((r) => r.userId === viewer.userId)
      : false,
    ledger,
  });
}

/**
 * Self-healing: scheduler chains can drop a link (a failed tick schedules no
 * successor). Any state read that notices the deadline is long past re-arms the
 * chain; the dawn/dusk locks make the extra tick harmless.
 */
async function rearmIfOverdue(postId: string): Promise<void> {
  const state = await getState(postId);
  if (state.phase === 'LOBBY') return;
  if (Date.now() > state.phaseEndsAt + RESTART_REARM_GRACE_MS) {
    await scheduler.runJob({
      name: CYCLE_TICK_JOB,
      data: state.phase === 'ENDED' ? { postId, restart: true } : { postId },
      runAt: new Date(),
    });
  }
}

// --- endpoints ---------------------------------------------------------------

game.post('/join', async (c) => {
  try {
    const { postId, userId, username } = requireAuth();
    const state = await getState(postId);
    if (state.phase === 'ENDED') throw new StateError('this game has already ended');

    const players = await getAllPlayers(postId);
    if (players.some((p) => p.userId === userId)) {
      throw new StateError(`${username} has already joined this game`);
    }
    if (players.filter((p) => !p.userId.startsWith('npc_')).length >= MAX_PLAYERS) {
      throw new StateError('the manor is full — every room is taken');
    }

    await addPlayer(postId, {
      userId,
      username,
      role: 'HOUSEHOLD', // placeholder in LOBBY; real deal happens at start. Late joiners keep it.
      alive: true,
      apRemaining: 0, // no acting until the game starts or the next night opens
      hasStruck: false,
      joinedAtCycle: state.phase === 'LOBBY' ? 1 : state.cycle,
    });

    // First join starts the game: deal roles (padding with NPCs), open NIGHT 1.
    if (state.phase === 'LOBBY' && (await acquireLock(postId, 'start', 0))) {
      const roster = await getAllPlayers(postId);
      const dealt = assignRoles(roster.filter((p) => !p.userId.startsWith('npc_')));
      await updatePlayers(postId, dealt);
      const cycleMs = await getCycleMs();
      const phaseEndsAt = Date.now() + cycleMs;
      await setState({
        postId,
        phase: 'NIGHT',
        cycle: 1,
        maxCycles: MAX_CYCLES,
        phaseEndsAt,
      });
      await scheduler.runJob({
        name: CYCLE_TICK_JOB,
        data: { postId },
        runAt: new Date(phaseEndsAt),
      });
      console.log(`[manor:${postId}] game started by ${username}; night 1 ends ${phaseEndsAt}`);
    } else if (state.phase === 'NIGHT') {
      // A mid-night joiner may act right away: hand them this night's AP.
      const me = await tryGetPlayer(postId, userId);
      if (me) await updatePlayers(postId, [{ ...me, apRemaining: 2 }]);
    }

    await rearmIfOverdue(postId);
    return c.json<JoinResponse>({ state: await viewFor(postId, userId) }, 200);
  } catch (error) {
    console.error('join failed:', error);
    return c.json<ErrorResponse>(toError(error), errorStatus(error));
  }
});

game.get('/state', async (c) => {
  try {
    const { postId, userId } = context;
    if (!postId) throw new StateError('no postId in request context');
    await rearmIfOverdue(postId);
    return c.json<RedactedState>(await viewFor(postId, userId ?? null), 200);
  } catch (error) {
    console.error('state read failed:', error);
    return c.json<ErrorResponse>(toError(error), errorStatus(error));
  }
});

game.get('/spectate', async (c) => {
  try {
    return c.json<SpectateResponse>({ lastMatch: await getLastMatch() }, 200);
  } catch (error) {
    return c.json<ErrorResponse>(toError(error), errorStatus(error));
  }
});

game.post('/action', async (c) => {
  try {
    const { postId, userId } = requireAuth();
    const body = await c.req.json<ActionRequest>();
    if (!isActionType(body.type) || !isRoom(body.room)) {
      throw new StateError('malformed action');
    }

    const state = await getState(postId);
    const player = await getPlayerOrThrow(postId, userId);
    const action: Action = {
      userId,
      type: body.type,
      trueRoom: body.room,
      cycle: state.cycle,
    };

    const verdict = validateAction(player, action, state);
    if (!verdict.ok) throw new StateError(verdict.reason);

    const debited = await recordAction(postId, action);
    const slot = await getUserActions(postId, userId, state.cycle).then((a) => a.length - 1);

    let result: string;
    if (body.type === 'SEARCH') {
      const all = await getActions(postId, state.cycle);
      const players = await getAllPlayers(postId);
      result = generateClue(action, all, players, state.cycle);
      await addClue(postId, userId, state.cycle, slot, result);
    } else if (body.type === 'WATCH') {
      const all = await getActions(postId, state.cycle);
      const count = resolveWatch(body.room, all);
      result = `You kept watch on the ${body.room.charAt(0) + body.room.slice(1).toLowerCase()}: ${count === 1 ? 'a single figure' : `${count} figures`} passed through so far this night.`;
      await addClue(postId, userId, state.cycle, slot, result);
    } else {
      result =
        'You slip through the dark. If the Heiress shares this room tonight, the matter ends at dawn. The strike cannot be taken back.';
    }

    return c.json<ActionResponse>({ result, apRemaining: debited.apRemaining }, 200);
  } catch (error) {
    console.error('action failed:', error);
    return c.json<ErrorResponse>(toError(error), errorStatus(error));
  }
});

game.post('/report', async (c) => {
  try {
    const { postId, userId, username } = requireAuth();
    const body = await c.req.json<ReportRequest>();
    if (!isRoom(body.claimedRoom)) throw new StateError('malformed claim');
    const message = typeof body.message === 'string' ? body.message.slice(0, 280) : undefined;

    const state = await getState(postId);
    if (state.phase !== 'NIGHT') {
      throw new StateError('testimony is filed at night, after you have moved');
    }
    // Pre-check before posting the comment so a replay does not spam the thread
    // (the hSetNX in addReport remains the authoritative gate underneath).
    const already = (await getReports(postId, state.cycle)).some((r) => r.userId === userId);
    if (already) throw new StateError('you have already testified this cycle');

    // Posted AS THE USER (runAs: 'USER'): the claim must sit in the thread in
    // the player's own voice for the lie to be theirs. Declared in devvit.json
    // via permissions.reddit.asUser: ['SUBMIT_COMMENT'] with scope 'user' —
    // verified against the shipped config schema and RedditClient.d.ts.
    const text = reportComment({
      username,
      claimedRoom: body.claimedRoom,
      cycle: state.cycle,
      isNpc: false,
      ...(message !== undefined ? { message } : {}),
    });
    const comment = await reddit.submitComment({ id: postId as `t3_${string}`, text, runAs: 'USER' });

    const report = await addReport(postId, {
      userId,
      claimedRoom: body.claimedRoom,
      commentId: comment.id,
    });
    console.log(
      `[manor:${postId}] report filed by ${userId} cycle=${report.cycle} claimed=${report.claimedRoom}`
    );
    return c.json<ReportResponse>({ commentId: comment.id }, 200);
  } catch (error) {
    console.error('report failed:', error);
    return c.json<ErrorResponse>(toError(error), errorStatus(error));
  }
});

game.post('/vote', async (c) => {
  try {
    const { postId, userId } = requireAuth();
    const body = await c.req.json<VoteRequest>();
    if (typeof body.targetId !== 'string' || body.targetId.length === 0) {
      throw new StateError('malformed vote');
    }
    const vote = await castVote(postId, userId, body.targetId);
    console.log(`[manor:${postId}] vote ${userId} -> ${vote.targetId} cycle=${vote.cycle}`);
    return c.json<RedactedState>(await viewFor(postId, userId), 200);
  } catch (error) {
    console.error('vote failed:', error);
    return c.json<ErrorResponse>(toError(error), errorStatus(error));
  }
});

async function getPlayerOrThrow(postId: string, userId: string): Promise<Player> {
  const player = await tryGetPlayer(postId, userId);
  if (!player) throw new StateError('you have not joined this game');
  return player;
}
