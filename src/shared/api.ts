/**
 * The client/server API contract.
 *
 * SECURITY SHAPE: `RedactedState` is the ONLY thing GET /api/state may return,
 * and it is defined so a leak is a type error, not a code-review catch:
 * `RedactedPlayer` has no `role` and no room fields at all. Roles appear only
 * in `reveal`, which the server populates exclusively when phase === 'ENDED'.
 */

import type { Phase, Report, Role, Room } from './types';

/** A player as everyone else is allowed to see them. NO role, NO rooms. */
export interface RedactedPlayer {
  userId: string;
  username: string;
  alive: boolean;
  /** True for manor staff (NPCs). The client labels these with a crest. */
  isNpc: boolean;
}

/** What the calling player may know about themselves. */
export interface PrivateSelf {
  userId: string;
  username: string;
  role: Role;
  alive: boolean;
  apRemaining: number;
  hasStruck: boolean;
  /** Clue fragments earned by this player's SEARCHes, oldest first. */
  clues: string[];
  /** Rooms this player has committed to this cycle (their own truth only). */
  roomsVisitedThisCycle: Room[];
  hasReportedThisCycle: boolean;
  /** The target this player voted for this cycle, if any. */
  votedFor?: string;
}

/** Populated ONLY when the game has ENDED. The reveal. */
export interface Reveal {
  winner: Role;
  roles: Record<string, Role>;
  /** The full Ledger of Lies, trueRooms included. */
  ledger: Report[];
}

export interface RedactedState {
  postId: string;
  phase: Phase;
  cycle: number;
  maxCycles: number;
  phaseEndsAt: number;
  players: RedactedPlayer[];
  /** Public tally: targetId -> vote count this cycle. Voters stay secret. */
  voteTally: Record<string, number>;
  /** Dawn narrations so far, oldest first. Public prose. */
  narrations: string[];
  /** The caller's own private view; absent when they have not joined. */
  me?: PrivateSelf;
  /** Present ONLY when phase === 'ENDED'. */
  reveal?: Reveal;
}

// --- requests ----------------------------------------------------------------

export interface ActionRequest {
  type: 'SEARCH' | 'WATCH' | 'STRIKE';
  room: Room;
}

export interface ActionResponse {
  /** Clue text for a SEARCH; WATCH returns the count phrased as a clue line. */
  result: string;
  apRemaining: number;
}

export interface ReportRequest {
  claimedRoom: Room;
  /** Free-text flourish appended to the public comment. */
  message?: string;
}

export interface ReportResponse {
  commentId: string;
}

export interface VoteRequest {
  targetId: string;
}

export interface JoinResponse {
  state: RedactedState;
}

export interface ErrorResponse {
  status: 'error';
  message: string;
}

/** Ledger snapshot for the title-card "Spectate the last match" panel. */
export interface SpectateResponse {
  /** Null when no match has finished in this subreddit yet. */
  lastMatch: {
    endedAt: number;
    winner: Role;
    roles: Record<string, Role>;
    usernames: Record<string, string>;
    ledger: Report[];
  } | null;
}
