/**
 * Shared game types. Imported by both `src/client` and `src/server`.
 * Nothing here may import from `@devvit/web/*` — these types cross the
 * client/server boundary and must stay transport-agnostic.
 *
 * Types live here; tuning values and rosters live in `constants.ts`.
 */

export type Role = 'HEIRESS' | 'SABOTEUR' | 'HOUSEHOLD';

export type Room = 'LIBRARY' | 'PARLOR' | 'KITCHEN' | 'GARDENS';

export type ActionType = 'SEARCH' | 'WATCH' | 'STRIKE';

export type Phase = 'LOBBY' | 'DAY' | 'NIGHT' | 'ENDED';

export interface Player {
  userId: string;
  username: string;
  role: Role;
  alive: boolean;
  /** Actions left this cycle. Refilled to AP_PER_CYCLE on each cycle advance. */
  apRemaining: number;
  /**
   * Whether the saboteur has spent their one strike this match. The single
   * source of truth for "strike once per game": set once in the engine's night
   * resolver when a STRIKE lands, and read by validation and the redacted state
   * view so they cannot disagree. Always false for non-saboteurs.
   */
  hasStruck: boolean;
  /** Cycle the player joined on. Late joiners have joinedAtCycle > 0. */
  joinedAtCycle: number;
}

/**
 * A committed action for one cycle. `trueRoom` is the server's ground truth
 * and is never revealed to other clients — it is the basis of the lie mechanic.
 */
export interface Action {
  userId: string;
  type: ActionType;
  trueRoom: Room;
  cycle: number;
}

/**
 * A Ledger row. `claimedRoom` is what the player asserted publicly in their
 * Reddit comment; `trueRoom` is where the server actually placed them. When the
 * two disagree the player lied — and the Ledger proves it later.
 *
 * `trueRoom` is copied from the player's stored Action by the server. It is
 * never accepted from the client.
 */
export interface Report {
  userId: string;
  claimedRoom: Room;
  trueRoom: Room;
  /** Reddit comment backing the claim, so the lie is publicly citable. */
  commentId: string;
  cycle: number;
  /** Epoch ms the claim was filed. Orders the Ledger within a cycle. */
  filedAt: number;
}

export interface Vote {
  voterId: string;
  targetId: string;
  cycle: number;
}

export interface GameState {
  postId: string;
  phase: Phase;
  cycle: number;
  maxCycles: number;
  /** Epoch ms at which the current phase expires. */
  phaseEndsAt: number;
  winner?: Role;
}
