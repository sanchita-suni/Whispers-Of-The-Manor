/**
 * Game tuning constants and fixed rosters.
 *
 * Values live here; types live in `types.ts`. Anything the client and server
 * must agree on numerically belongs in this file and nowhere else.
 */

import type { ActionType, Phase, Role, Room } from './types';

// ---------------------------------------------------------------------------
// Cycle timing
// ---------------------------------------------------------------------------

/**
 * Fallback cycle length: 15 minutes.
 *
 * This is NOT the source of truth at runtime. Mods set the real cycle length
 * per-subreddit via the `cycleMinutes` app setting (a 24h cycle is a legitimate
 * choice for a slow, comment-driven game); `getCycleMs()` in
 * `src/server/core/config.ts` reads that setting and only falls back to this
 * value when it is unset. This is the single place the number 15 appears —
 * deliberately not duplicated as a `defaultValue` in devvit.json.
 */
// DEMO NOTE: temporarily 1 minute so a full game records in a short video.
// Restore to `15 * 60 * 1000` for release (or just set the `cycleMinutes` mod
// setting per subreddit — that overrides this without a code change).
export const CYCLE_MS = 1 * 60 * 1000;

/** Name of the per-subreddit app setting declared in devvit.json. */
export const CYCLE_MINUTES_SETTING = 'cycleMinutes';

/** Guard rails for the mod-supplied value. Below a minute nobody can play. */
export const MIN_CYCLE_MS = 60 * 1000;
export const MAX_CYCLE_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Match shape
// ---------------------------------------------------------------------------

/**
 * Action points a living player receives at the start of each cycle, and the
 * single source of truth for that number — the engine imports this, it does not
 * redefine it.
 *
 * 2 is the floor for the mechanic, not a tuning whim: the day loop needs a
 * SEARCH plus a WATCH-or-second-SEARCH for the deduction to have any texture. At
 * 1 AP a player does exactly one thing and there is nothing to lie about
 * interestingly.
 */
export const AP_PER_CYCLE = 2;

/** A match runs at most this many cycles before the Heiress wins by survival. */
export const MAX_CYCLES = 6;

/** Seats at the table. Bounds the Ledger at MAX_PLAYERS × MAX_CYCLES rows. */
export const MAX_PLAYERS = 12;

/** Preferred table size: rosters below this are padded with NPC household. */
export const TARGET_TABLE = 6;

/** Chance an NPC files a false claimedRoom in its report. */
export const NPC_LIE_PROBABILITY = 0.2;

/** Client poll interval for GET /api/state. */
export const POLL_MS = 3000;

// ---------------------------------------------------------------------------
// Runtime-iterable views of the string unions in `types.ts`
// ---------------------------------------------------------------------------

export const ROLES: readonly Role[] = ['HEIRESS', 'SABOTEUR', 'HOUSEHOLD'] as const;
export const ROOMS: readonly Room[] = ['LIBRARY', 'PARLOR', 'KITCHEN', 'GARDENS'] as const;
export const ACTION_TYPES: readonly ActionType[] = ['SEARCH', 'WATCH', 'STRIKE'] as const;
export const PHASES: readonly Phase[] = ['LOBBY', 'DAY', 'NIGHT', 'ENDED'] as const;

// ---------------------------------------------------------------------------
// NPC roster
// ---------------------------------------------------------------------------

/**
 * The manor's staff. NPCs exist so a solo player who has never seen the game
 * still has testimony to weigh on cycle 1 — an empty Ledger teaches nothing.
 *
 * These ids are deliberately NOT Reddit t2_ ids. They can never collide with a
 * real userId, so a bug that treats an NPC as a player fails loudly instead of
 * silently impersonating somebody.
 */
export interface Npc {
  userId: string;
  username: string;
  /** Flavour shown alongside their testimony. */
  title: string;
}

export const NPC_ROSTER: readonly Npc[] = [
  { userId: 'npc_ashgrove', username: 'Mrs. Ashgrove', title: 'the housekeeper' },
  { userId: 'npc_bartholomew', username: 'Bartholomew', title: 'the butler' },
  { userId: 'npc_cook', username: 'Cook', title: 'the cook' },
  { userId: 'npc_gardener', username: 'the Gardener', title: 'the gardener' },
] as const;

export const NPC_IDS: readonly string[] = NPC_ROSTER.map((npc) => npc.userId);

export const isNpcId = (userId: string): boolean => userId.startsWith('npc_');
