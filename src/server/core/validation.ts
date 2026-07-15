/**
 * Pure, dependency-free validation and parsing helpers.
 *
 * Deliberately free of any Redis / Devvit import so they are unit-testable
 * without a runtime. `state.ts` is a thin Redis binding over these: every value
 * read out of Redis is funnelled through a `parseX` here, so a corrupt or
 * partially-written key fails loudly at the boundary instead of silently
 * producing a nonsense game.
 */

import { ACTION_TYPES, PHASES, ROLES, ROOMS } from '../../shared/constants';
import type {
  Action,
  ActionType,
  GameState,
  Phase,
  Player,
  Report,
  Role,
  Room,
  Vote,
} from '../../shared/types';

/** Thrown whenever persisted state or a client intent fails an invariant. */
export class StateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StateError';
  }
}

function fail(message: string): never {
  throw new StateError(message);
}

// ---------------------------------------------------------------------------
// Primitive guards
// ---------------------------------------------------------------------------

export const isRole = (v: unknown): v is Role => ROLES.includes(v as Role);
export const isRoom = (v: unknown): v is Room => ROOMS.includes(v as Room);
export const isActionType = (v: unknown): v is ActionType => ACTION_TYPES.includes(v as ActionType);
export const isPhase = (v: unknown): v is Phase => PHASES.includes(v as Phase);

/** Cycles are zero-based, finite, never negative. */
export const isCycle = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0;

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function asRecord(raw: unknown, what: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    fail(`${what}: expected an object, got ${raw === null ? 'null' : typeof raw}`);
  }
  return raw as Record<string, unknown>;
}

/** JSON.parse that reports *which* key was corrupt rather than throwing SyntaxError. */
export function parseJson(raw: string, what: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return fail(`${what}: stored value is not valid JSON`);
  }
}

// ---------------------------------------------------------------------------
// Entity parsers — the only sanctioned way to turn stored JSON into a domain type
// ---------------------------------------------------------------------------

export function parsePlayer(raw: unknown): Player {
  const o = asRecord(raw, 'Player');
  if (!isNonEmptyString(o.userId)) fail('Player.userId must be a non-empty string');
  if (!isNonEmptyString(o.username)) fail(`Player.username missing for ${o.userId}`);
  if (!isRole(o.role)) fail(`Player.role invalid for ${o.userId}: ${String(o.role)}`);
  if (typeof o.alive !== 'boolean') fail(`Player.alive must be a boolean for ${o.userId}`);
  if (typeof o.apRemaining !== 'number' || !Number.isInteger(o.apRemaining) || o.apRemaining < 0) {
    fail(`Player.apRemaining must be a non-negative integer for ${o.userId}`);
  }
  if (typeof o.hasStruck !== 'boolean') fail(`Player.hasStruck must be a boolean for ${o.userId}`);
  if (o.hasStruck && o.role !== 'SABOTEUR') {
    fail(`Player.hasStruck is true for ${o.userId}, who is ${o.role}, not SABOTEUR`);
  }
  if (!isCycle(o.joinedAtCycle)) fail(`Player.joinedAtCycle invalid for ${o.userId}`);
  return {
    userId: o.userId,
    username: o.username,
    role: o.role,
    alive: o.alive,
    apRemaining: o.apRemaining,
    hasStruck: o.hasStruck,
    joinedAtCycle: o.joinedAtCycle,
  };
}

export function parseAction(raw: unknown): Action {
  const o = asRecord(raw, 'Action');
  if (!isNonEmptyString(o.userId)) fail('Action.userId must be a non-empty string');
  if (!isActionType(o.type)) fail(`Action.type invalid for ${o.userId}: ${String(o.type)}`);
  if (!isRoom(o.trueRoom)) fail(`Action.trueRoom invalid for ${o.userId}: ${String(o.trueRoom)}`);
  if (!isCycle(o.cycle)) fail(`Action.cycle invalid for ${o.userId}`);
  return { userId: o.userId, type: o.type, trueRoom: o.trueRoom, cycle: o.cycle };
}

export function parseReport(raw: unknown): Report {
  const o = asRecord(raw, 'Report');
  if (!isNonEmptyString(o.userId)) fail('Report.userId must be a non-empty string');
  if (!isRoom(o.claimedRoom)) fail(`Report.claimedRoom invalid for ${o.userId}`);
  if (!isRoom(o.trueRoom)) fail(`Report.trueRoom invalid for ${o.userId}`);
  // Empty commentId is allowed: NPC testimony is batched into a shared dawn
  // comment, so those rows carry no individual comment to cite. Player reports
  // always carry a real id.
  if (typeof o.commentId !== 'string') fail(`Report.commentId must be a string for ${o.userId}`);
  if (!isCycle(o.cycle)) fail(`Report.cycle invalid for ${o.userId}`);
  if (typeof o.filedAt !== 'number' || !Number.isFinite(o.filedAt) || o.filedAt < 0) {
    fail(`Report.filedAt must be an epoch-ms number for ${o.userId}`);
  }
  return {
    userId: o.userId,
    claimedRoom: o.claimedRoom,
    trueRoom: o.trueRoom,
    commentId: o.commentId,
    cycle: o.cycle,
    filedAt: o.filedAt,
  };
}

// ---------------------------------------------------------------------------
// Ledger field codec
// ---------------------------------------------------------------------------

/**
 * The Ledger is a hash whose field is `${cycle}:${userId}`, which makes
 * "one report per player per cycle" a property of the key rather than a rule
 * the application has to remember to enforce. These two functions are the only
 * place that encoding is known.
 */
export function ledgerField(cycle: number, userId: string): string {
  if (!isCycle(cycle)) fail(`ledger field cycle invalid: ${String(cycle)}`);
  if (!isNonEmptyString(userId)) fail('ledger field userId must be a non-empty string');
  // A userId containing ':' would make the field ambiguous to parse back.
  if (userId.includes(':')) fail(`ledger field userId may not contain ':': ${userId}`);
  return `${cycle}:${userId}`;
}

export function parseLedgerField(field: string): { cycle: number; userId: string } {
  const separator = field.indexOf(':');
  if (separator <= 0) fail(`malformed ledger field: ${field}`);
  const cycle = Number(field.slice(0, separator));
  const userId = field.slice(separator + 1);
  if (!isCycle(cycle)) fail(`malformed ledger field, bad cycle: ${field}`);
  if (!isNonEmptyString(userId)) fail(`malformed ledger field, bad userId: ${field}`);
  return { cycle, userId };
}

/**
 * Ledger order: by cycle, then by when the claim was filed. userId is the final
 * tiebreak so two claims filed in the same millisecond still sort deterministically.
 */
export function compareReports(a: Report, b: Report): number {
  return a.cycle - b.cycle || a.filedAt - b.filedAt || a.userId.localeCompare(b.userId);
}

export function parseGameState(raw: unknown): GameState {
  const o = asRecord(raw, 'GameState');
  if (!isNonEmptyString(o.postId)) fail('GameState.postId must be a non-empty string');
  if (!isPhase(o.phase)) fail(`GameState.phase invalid: ${String(o.phase)}`);
  if (!isCycle(o.cycle)) fail('GameState.cycle must be a non-negative integer');
  if (!isCycle(o.maxCycles) || o.maxCycles < 1) fail('GameState.maxCycles must be >= 1');
  const maxAllowedCycle = o.phase === 'ENDED' ? o.maxCycles + 1 : o.maxCycles;
  if (o.cycle > maxAllowedCycle) fail(`GameState.cycle ${o.cycle} exceeds maxCycles ${o.maxCycles}`);
  if (typeof o.phaseEndsAt !== 'number' || !Number.isFinite(o.phaseEndsAt)) {
    fail('GameState.phaseEndsAt must be an epoch-ms number');
  }
  if (o.winner !== undefined && !isRole(o.winner)) {
    fail(`GameState.winner invalid: ${String(o.winner)}`);
  }
  if (o.phase === 'ENDED' && o.winner === undefined) fail('GameState is ENDED but has no winner');
  if (o.phase !== 'ENDED' && o.winner !== undefined) {
    fail(`GameState has a winner but phase is ${o.phase}, not ENDED`);
  }
  // Built field-by-field because `exactOptionalPropertyTypes` forbids `winner: undefined`.
  const state: GameState = {
    postId: o.postId,
    phase: o.phase,
    cycle: o.cycle,
    maxCycles: o.maxCycles,
    phaseEndsAt: o.phaseEndsAt,
  };
  if (o.winner !== undefined) state.winner = o.winner;
  return state;
}

/** Votes are stored as a bare `voterId -> targetId` hash, so the row is rebuilt on read. */
export function parseVote(voterId: string, targetId: unknown, cycle: number): Vote {
  if (!isNonEmptyString(voterId)) fail('Vote.voterId must be a non-empty string');
  if (!isNonEmptyString(targetId)) fail(`Vote.targetId missing for voter ${voterId}`);
  if (!isCycle(cycle)) fail(`Vote.cycle invalid for voter ${voterId}`);
  return { voterId, targetId, cycle };
}

// ---------------------------------------------------------------------------
// Domain rules — what the repository enforces before it writes
// ---------------------------------------------------------------------------

/**
 * Legal phase transitions. Anything else is a bug, not a state we recover from.
 * LOBBY -> NIGHT is the game start: play opens on an acting window so a fresh
 * judge can do something immediately instead of waiting out a vote they have no
 * information for. The loop thereafter is NIGHT -> (dawn) -> DAY -> (dusk) -> NIGHT.
 */
const PHASE_TRANSITIONS: Readonly<Record<Phase, readonly Phase[]>> = {
  LOBBY: ['NIGHT', 'DAY', 'ENDED'],
  DAY: ['NIGHT', 'ENDED'],
  NIGHT: ['DAY', 'ENDED'],
  ENDED: [],
};

export function canTransition(from: Phase, to: Phase): boolean {
  return from === to || PHASE_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: Phase, to: Phase): void {
  if (!canTransition(from, to)) fail(`Illegal phase transition ${from} -> ${to}`);
}

// Action legality lives in shared/engine.ts (validateAction) — the single rules
// authority. This module keeps only parsing, structure, and vote legality.

export function assertVoteLegal(voter: Player, target: Player, phase: Phase): void {
  if (phase !== 'DAY') fail(`Votes may only be cast during DAY, not ${phase}`);
  if (!voter.alive) fail(`${voter.userId} is dead and cannot vote`);
  if (!target.alive) fail(`${target.userId} is dead and cannot be voted for`);
  if (voter.userId === target.userId) fail(`${voter.userId} cannot vote for themselves`);
}

/** A Report is a lie exactly when the public claim diverges from the ground truth. */
export const isLie = (report: Report): boolean => report.claimedRoom !== report.trueRoom;

/** Tally of targetId -> vote count. */
export function tallyVotes(votes: readonly Vote[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const vote of votes) {
    counts.set(vote.targetId, (counts.get(vote.targetId) ?? 0) + 1);
  }
  return counts;
}

/**
 * Sole plurality leader, or null when nobody voted or the lead is tied.
 * Ties are deliberately not broken here — an ambiguous accusation spares the accused.
 */
export function pluralityTarget(votes: readonly Vote[]): string | null {
  const counts = tallyVotes(votes);
  let leader: string | null = null;
  let top = 0;
  let tied = false;
  for (const [targetId, count] of counts) {
    if (count > top) {
      leader = targetId;
      top = count;
      tied = false;
    } else if (count === top) {
      tied = true;
    }
  }
  return tied ? null : leader;
}
