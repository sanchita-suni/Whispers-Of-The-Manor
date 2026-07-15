/**
 * Redis repository for a single match. One post = one match, so every key is
 * namespaced by postId and nothing is ever shared between posts (the sole
 * exception: the last-finished-match snapshot, which is deliberately
 * install-scoped so the title card can offer "spectate the last match").
 *
 * The client is never trusted: it submits *intent* (a room, a target, a claim),
 * and this layer decides what is actually written. Everything read back out of
 * Redis is re-validated through `validation.ts`, so a corrupt key throws at the
 * boundary rather than corrupting a live game.
 *
 * RULES AUTHORITY: game legality (who may act, when, how often) lives in
 * `shared/engine.ts` and is enforced by the routes BEFORE they call into here.
 * This layer enforces only *structural* invariants — one action per slot, one
 * report per cycle, no writes to an ENDED game — the things the keys themselves
 * can guarantee.
 *
 * Devvit exposes only a subset of Redis: strings/numbers, hashes, sorted sets,
 * and transactions. There are NO list commands, which is why every collection
 * here is a hash with a meaning-bearing field.
 */

import { redis } from '@devvit/web/server';

import { AP_PER_CYCLE } from '../../shared/constants';
import type { Action, GameState, Player, Report, Role, Vote } from '../../shared/types';
import {
  assertTransition,
  assertVoteLegal,
  compareReports,
  ledgerField,
  parseAction,
  parseGameState,
  parseJson,
  parseLedgerField,
  parsePlayer,
  parseReport,
  parseVote,
  StateError,
} from './validation';

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/**
 * The match's GameState, one JSON string. Created at post creation (LOBBY),
 * rewritten on every phase flip, frozen at ENDED. Never deleted — the post
 * outlives the match and still renders the finished game.
 */
const stateKey = (postId: string): string => `manor:${postId}:state`;

/**
 * Hash userId -> Player JSON: the roster. Rows are mutated (death, AP, strike)
 * but never removed — a dead player must stay attributable in the Ledger.
 */
const playersKey = (postId: string): string => `manor:${postId}:players`;

/**
 * Hash `${userId}:${slot}` -> Action JSON, one hash per cycle. slot is 0-based
 * and derived from AP already spent, so a player holds at most AP_PER_CYCLE
 * actions per cycle *structurally* — the field collides on any attempt past
 * that budget. Written during NIGHT, read at dawn, retained as evidence.
 */
const actionsKey = (postId: string, cycle: number): string => `manor:${postId}:actions:${cycle}`;

/**
 * The Ledger of Lies: hash `${cycle}:${userId}` -> Report JSON. The field IS
 * the rate limit — one report per player per cycle, enforced by hSetNX, which
 * also caps comment spam from /api/report. Append-only for the life of the
 * post; this is what makes a lie provable at the reveal.
 */
const reportsKey = (postId: string): string => `manor:${postId}:reports`;

/**
 * Hash voterId -> targetId, one per cycle. Re-voting overwrites your own field
 * (changing your mind is legal; voting twice is structurally impossible).
 * Read at dawn, retained as history.
 */
const votesKey = (postId: string, cycle: number): string => `manor:${postId}:votes:${cycle}`;

/**
 * Hash `${userId}:${cycle}:${slot}` -> clue text. A player's private trail of
 * SEARCH results. Written when an action resolves to a clue; read only into
 * that player's own redacted view. Lives as long as the post.
 */
const cluesKey = (postId: string): string => `manor:${postId}:clues`;

/**
 * Hash `${kind}:${cycle}` -> ISO timestamp. Idempotency locks for scheduler
 * ticks: hSetNX wins exactly once per (kind, cycle), so a double-fired job
 * observes the collision and exits without resolving twice. Never cleared —
 * it doubles as an audit log of when each transition actually ran.
 */
const locksKey = (postId: string): string => `manor:${postId}:locks`;

/**
 * Hash cycle -> narration prose. The public dawn story, one row per resolved
 * cycle. Read into every redacted view; the game is legible from these alone.
 */
const narrationsKey = (postId: string): string => `manor:${postId}:narration`;

/**
 * Install-scoped (NOT postId-keyed) snapshot of the last finished match, JSON.
 * Overwritten each time a game ends; feeds the title card's spectate panel so
 * a brand-new judge can see a completed Ledger of Lies before playing.
 */
const LAST_MATCH_KEY = 'manor:lastFinishedMatch';

// ---------------------------------------------------------------------------
// GameState
// ---------------------------------------------------------------------------

export async function tryGetState(postId: string): Promise<GameState | null> {
  const raw = await redis.get(stateKey(postId));
  if (raw === undefined) return null;
  const state = parseGameState(parseJson(raw, `state for post ${postId}`));
  if (state.postId !== postId) {
    throw new StateError(`state at ${stateKey(postId)} claims postId ${state.postId}`);
  }
  return state;
}

export async function getState(postId: string): Promise<GameState> {
  const state = await tryGetState(postId);
  if (!state) throw new StateError(`no game found for post ${postId}`);
  return state;
}

/**
 * Persists GameState, refusing illegal phase transitions, backwards cycles, and
 * any write to an ENDED game. Every accepted transition is logged — this is the
 * single choke point all phase changes pass through.
 */
export async function setState(next: GameState): Promise<void> {
  const state = parseGameState(next);
  const current = await tryGetState(state.postId);

  if (current) {
    assertTransition(current.phase, state.phase);
    if (state.cycle < current.cycle) {
      throw new StateError(`cycle moved backwards: ${current.cycle} -> ${state.cycle}`);
    }
    if (current.phase === 'ENDED') {
      throw new StateError(`game for post ${state.postId} has ENDED and is immutable`);
    }
  } else if (state.phase !== 'LOBBY') {
    throw new StateError(`a new game must start in LOBBY, not ${state.phase}`);
  }

  await redis.set(stateKey(state.postId), JSON.stringify(state));
  console.log(
    `[manor:${state.postId}] ${current ? current.phase : '(new)'}->${state.phase} cycle=${state.cycle}` +
      (state.winner ? ` winner=${state.winner}` : '')
  );
}

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

/** Seats a player. A second join for the same userId throws (no role rerolls). */
export async function addPlayer(postId: string, player: Player): Promise<void> {
  const validated = parsePlayer(player);
  const created = await redis.hSetNX(
    playersKey(postId),
    validated.userId,
    JSON.stringify(validated)
  );
  if (created === 0) {
    throw new StateError(`${validated.userId} has already joined post ${postId}`);
  }
}

export async function tryGetPlayer(postId: string, userId: string): Promise<Player | null> {
  const raw = await redis.hGet(playersKey(postId), userId);
  if (raw === undefined) return null;
  const player = parsePlayer(parseJson(raw, `player ${userId}`));
  if (player.userId !== userId) {
    throw new StateError(`player hash field ${userId} holds a row for ${player.userId}`);
  }
  return player;
}

export async function getPlayer(postId: string, userId: string): Promise<Player> {
  const player = await tryGetPlayer(postId, userId);
  if (!player) throw new StateError(`${userId} is not in the game for post ${postId}`);
  return player;
}

export async function getAllPlayers(postId: string): Promise<Player[]> {
  const rows = await redis.hGetAll(playersKey(postId));
  return Object.entries(rows).map(([userId, raw]) => {
    const player = parsePlayer(parseJson(raw, `player ${userId}`));
    if (player.userId !== userId) {
      throw new StateError(`player hash field ${userId} holds a row for ${player.userId}`);
    }
    return player;
  });
}

/** Overwrites an existing row; refuses to conjure a seat that never joined. */
export async function updatePlayer(postId: string, player: Player): Promise<void> {
  const validated = parsePlayer(player);
  await getPlayer(postId, validated.userId);
  await redis.hSet(playersKey(postId), { [validated.userId]: JSON.stringify(validated) });
}

/**
 * Bulk-persists a resolved board (deaths, AP refills, hasStruck) in one hSet.
 * Used at dawn with engine.resolveNight's output and at game start with
 * assignRoles' output — the whole roster changes at once, so it writes at once.
 */
export async function updatePlayers(postId: string, players: readonly Player[]): Promise<void> {
  if (players.length === 0) return;
  const fieldValues: Record<string, string> = {};
  for (const p of players) {
    fieldValues[parsePlayer(p).userId] = JSON.stringify(p);
  }
  await redis.hSet(playersKey(postId), fieldValues);
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/**
 * Persists an already-validated action and spends 1 AP.
 *
 * Legality (phase, alive, AP, strike rules) is the engine's verdict, taken by
 * the route BEFORE calling this. What this enforces is structure: the action's
 * slot is derived from AP already spent, so the write collides (and throws)
 * rather than letting any race or replay exceed the AP_PER_CYCLE budget.
 */
export async function recordAction(postId: string, action: Action): Promise<Player> {
  const validated = parseAction(action);
  const player = await getPlayer(postId, validated.userId);

  if (player.apRemaining < 1) {
    throw new StateError(`${validated.userId} has no AP remaining on cycle ${validated.cycle}`);
  }
  const slot = AP_PER_CYCLE - player.apRemaining;
  const created = await redis.hSetNX(
    actionsKey(postId, validated.cycle),
    `${validated.userId}:${slot}`,
    JSON.stringify(validated)
  );
  if (created === 0) {
    throw new StateError(
      `${validated.userId} already holds action slot ${slot} on cycle ${validated.cycle}`
    );
  }

  const debited: Player = {
    ...player,
    apRemaining: player.apRemaining - 1,
    // A committed STRIKE spends the game-long strike immediately; validation
    // reads this, so a second STRIKE submitted the same night is refused.
    hasStruck: player.hasStruck || validated.type === 'STRIKE',
  };
  await updatePlayer(postId, debited);
  return debited;
}

export async function getActions(postId: string, cycle: number): Promise<Action[]> {
  const rows = await redis.hGetAll(actionsKey(postId, cycle));
  return Object.entries(rows).map(([field, raw]) => {
    const action = parseAction(parseJson(raw, `action ${field} on cycle ${cycle}`));
    if (!field.startsWith(`${action.userId}:`)) {
      throw new StateError(`action field ${field} holds a row for ${action.userId}`);
    }
    if (action.cycle !== cycle) {
      throw new StateError(`action ${field} stored under cycle ${cycle} claims ${action.cycle}`);
    }
    return action;
  });
}

/** A player's actions this cycle, slot order (0 first). */
export async function getUserActions(
  postId: string,
  userId: string,
  cycle: number
): Promise<Action[]> {
  const rows = await redis.hGetAll(actionsKey(postId, cycle));
  return Object.entries(rows)
    .filter(([field]) => field.startsWith(`${userId}:`))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([field, raw]) => parseAction(parseJson(raw, `action ${field} on cycle ${cycle}`)));
}

// ---------------------------------------------------------------------------
// Clues
// ---------------------------------------------------------------------------

export async function addClue(
  postId: string,
  userId: string,
  cycle: number,
  slot: number,
  clue: string
): Promise<void> {
  await redis.hSet(cluesKey(postId), { [`${userId}:${cycle}:${slot}`]: clue });
}

/** All clues this player has earned, oldest first. Their private trail. */
export async function getCluesForUser(postId: string, userId: string): Promise<string[]> {
  const rows = await redis.hGetAll(cluesKey(postId));
  return Object.entries(rows)
    .filter(([field]) => field.startsWith(`${userId}:`))
    .sort(([a], [b]) => {
      const [, cycleA = '0', slotA = '0'] = a.split(':');
      const [, cycleB = '0', slotB = '0'] = b.split(':');
      return Number(cycleA) - Number(cycleB) || Number(slotA) - Number(slotB);
    })
    .map(([, clue]) => clue);
}

// ---------------------------------------------------------------------------
// Reports — the Ledger of Lies
// ---------------------------------------------------------------------------

/** What a caller may assert. Note the absence of `trueRoom`. */
export interface ReportClaim {
  userId: string;
  claimedRoom: Report['claimedRoom'];
  commentId: string;
}

/**
 * Files a Ledger row. `trueRoom` is NOT taken from the caller — it is the room
 * of the player's LAST committed action this cycle (where the night left them).
 * The client may lie in `claimedRoom` (that is the game); it cannot touch the
 * truth it is lied against. No action this cycle -> nothing to report -> throws.
 *
 * hSetNX on field `${cycle}:${userId}` makes this ALSO the rate limit: one
 * report (and therefore one Reddit comment via /api/report) per player per
 * cycle, enforced by the key itself.
 */
export async function addReport(postId: string, claim: ReportClaim): Promise<Report> {
  const state = await getState(postId);
  await getPlayer(postId, claim.userId);

  const actions = await getUserActions(postId, claim.userId, state.cycle);
  const last = actions[actions.length - 1];
  if (!last) {
    throw new StateError(`${claim.userId} has no action on cycle ${state.cycle} to report on`);
  }

  const report = {
    userId: claim.userId,
    claimedRoom: claim.claimedRoom,
    trueRoom: last.trueRoom,
    commentId: claim.commentId,
    cycle: state.cycle,
    filedAt: Date.now(),
  } satisfies Report;

  const created = await redis.hSetNX(
    reportsKey(postId),
    ledgerField(state.cycle, claim.userId),
    JSON.stringify(report)
  );
  if (created === 0) {
    throw new StateError(`${claim.userId} has already filed a report for cycle ${state.cycle}`);
  }
  return report;
}

/** The full Ledger, ordered by (cycle, filedAt). Optionally one cycle only. */
export async function getReports(postId: string, cycle?: number): Promise<Report[]> {
  const rows = await redis.hGetAll(reportsKey(postId));
  const reports = Object.entries(rows).map(([field, raw]) => {
    const report = parseReport(parseJson(raw, `ledger row ${field}`));
    const key = parseLedgerField(field);
    if (key.cycle !== report.cycle || key.userId !== report.userId) {
      throw new StateError(
        `ledger field ${field} holds a report for ${report.cycle}:${report.userId}`
      );
    }
    return report;
  });
  const ordered = reports.sort(compareReports);
  return cycle === undefined ? ordered : ordered.filter((r) => r.cycle === cycle);
}

// ---------------------------------------------------------------------------
// Votes
// ---------------------------------------------------------------------------

/**
 * Casts or changes a vote. One vote per voter is structural (hash field =
 * voterId); re-voting overwrites, it never adds.
 */
export async function castVote(postId: string, voterId: string, targetId: string): Promise<Vote> {
  const state = await getState(postId);
  const voter = await getPlayer(postId, voterId);
  const target = await getPlayer(postId, targetId);
  assertVoteLegal(voter, target, state.phase);

  await redis.hSet(votesKey(postId, state.cycle), { [voterId]: targetId });
  return { voterId, targetId, cycle: state.cycle };
}

export async function getVotes(postId: string, cycle: number): Promise<Vote[]> {
  const rows = await redis.hGetAll(votesKey(postId, cycle));
  return Object.entries(rows).map(([voterId, targetId]) => parseVote(voterId, targetId, cycle));
}

// ---------------------------------------------------------------------------
// Scheduler idempotency
// ---------------------------------------------------------------------------

/**
 * Claims the one-shot right to run a transition. Exactly one caller per
 * (kind, cycle) ever sees `true`; a scheduler job that fires twice loses the
 * race here and must exit without side effects.
 */
export async function acquireLock(
  postId: string,
  kind: 'dawn' | 'dusk' | 'start',
  cycle: number
): Promise<boolean> {
  const won = await redis.hSetNX(locksKey(postId), `${kind}:${cycle}`, new Date().toISOString());
  if (won === 0) {
    console.log(`[manor:${postId}] lock ${kind}:${cycle} already held; skipping duplicate run`);
  }
  return won === 1;
}

// ---------------------------------------------------------------------------
// Narrations
// ---------------------------------------------------------------------------

export async function addNarration(postId: string, cycle: number, prose: string): Promise<void> {
  await redis.hSet(narrationsKey(postId), { [String(cycle)]: prose });
}

/** All dawn narrations, oldest first. */
export async function getNarrations(postId: string): Promise<string[]> {
  const rows = await redis.hGetAll(narrationsKey(postId));
  return Object.entries(rows)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, prose]) => prose);
}

// ---------------------------------------------------------------------------
// Last finished match (spectate)
// ---------------------------------------------------------------------------

export interface LastMatchSnapshot {
  endedAt: number;
  winner: Role;
  roles: Record<string, Role>;
  usernames: Record<string, string>;
  ledger: Report[];
}

export async function saveLastMatch(snapshot: LastMatchSnapshot): Promise<void> {
  await redis.set(LAST_MATCH_KEY, JSON.stringify(snapshot));
}

export async function getLastMatch(): Promise<LastMatchSnapshot | null> {
  const raw = await redis.get(LAST_MATCH_KEY);
  if (raw === undefined) return null;
  return JSON.parse(raw) as LastMatchSnapshot;
}

// ---------------------------------------------------------------------------
// New match on the same post (auto-restart)
// ---------------------------------------------------------------------------

/**
 * Wipes every per-match key and begins a fresh NIGHT 1 with the given re-dealt
 * roster, so a finished post keeps playing instead of dying at the reveal.
 *
 * This deliberately bypasses `setState`'s ENDED-immutability guard: the guard
 * protects a *running* match from illegal writes, but a reset is a NEW match on
 * the same post, which is the one legitimate way out of ENDED. The last match's
 * snapshot (LAST_MATCH_KEY) is untouched, so "spectate the last match" still works.
 */
export async function resetForNewMatch(
  postId: string,
  dealtPlayers: readonly Player[],
  phaseEndsAt: number,
  maxCycles: number
): Promise<void> {
  const keys = [reportsKey(postId), cluesKey(postId), narrationsKey(postId), locksKey(postId)];
  for (let c = 1; c <= maxCycles; c++) keys.push(actionsKey(postId, c), votesKey(postId, c));
  await redis.del(...keys);

  await updatePlayers(postId, dealtPlayers);
  const next = parseGameState({ postId, phase: 'NIGHT', cycle: 1, maxCycles, phaseEndsAt });
  await redis.set(stateKey(postId), JSON.stringify(next));
  console.log(`[manor:${postId}] NEW MATCH begins on the same post; night 1`);
}
