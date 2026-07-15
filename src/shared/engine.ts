/**
 * The rules engine: PURE functions only. No Redis, no Devvit, no I/O, no clock
 * reads beyond values passed in. Everything here is deterministic given its
 * arguments (randomness is injected as an `rng` parameter), so the whole engine
 * is unit-testable in isolation — which is the point of keeping it in `shared`.
 *
 * The server (`src/server/core`) is the only caller that persists anything; this
 * file decides *what should happen*, never *where it is stored*.
 */

import {
  AP_PER_CYCLE,
  isNpcId,
  NPC_LIE_PROBABILITY,
  NPC_ROSTER,
  ROOMS,
  TARGET_TABLE,
} from './constants';
import type { Action, ActionType, GameState, Player, Role, Room, Vote } from './types';

// ---------------------------------------------------------------------------
// Engine tuning
// ---------------------------------------------------------------------------

// AP_PER_CYCLE is imported from constants — one authority for that number.

/** Every action costs one point; AP_PER_CYCLE / this = actions allowed per cycle. */
export const AP_PER_ACTION = 1;

/** Minimum bodies at the table. Short rosters are padded with NPC household. */
export const MIN_TABLE = 4;

// ---------------------------------------------------------------------------
// Role assignment
// ---------------------------------------------------------------------------

/**
 * Seats a match: exactly one HEIRESS, one SABOTEUR, everyone else HOUSEHOLD.
 *
 * Role priority (this resolves the earlier "≥2 humans" forward note — solo play
 * is now first-class):
 *   - A human always gets HEIRESS when at least one human exists.
 *   - SABOTEUR goes to a second human when one exists; with a lone human at the
 *     table, an NPC is dealt SABOTEUR instead. The client labels NPCs with a
 *     crest, so an NPC villain never reads as deception of the player.
 *
 * Rosters below TARGET_TABLE are padded from NPC_ROSTER (bounded by its size);
 * the result must still reach MIN_TABLE.
 *
 * `rng` is injected so tests can make the deal deterministic; it defaults to
 * Math.random for real play.
 */
export function assignRoles(players: readonly Player[], rng: () => number = Math.random): Player[] {
  const humans = players.filter((p) => !isNpcId(p.userId));

  if (humans.length < 1) {
    throw new Error('assignRoles: need at least 1 human player');
  }

  const padding = NPC_ROSTER.slice(0, Math.max(0, TARGET_TABLE - humans.length));

  if (humans.length + padding.length < MIN_TABLE) {
    throw new Error(`assignRoles: cannot reach a table of ${MIN_TABLE} even with NPCs`);
  }

  const humanOrder = shuffle(
    humans.map((h) => h.userId),
    rng
  );
  const heiressId = humanOrder[0]!;
  const saboteurId =
    humanOrder.length >= 2
      ? humanOrder[1]!
      : shuffle(
          padding.map((npc) => npc.userId),
          rng
        )[0]!;

  const roleFor = (userId: string): Role =>
    userId === heiressId ? 'HEIRESS' : userId === saboteurId ? 'SABOTEUR' : 'HOUSEHOLD';

  const dealtHumans: Player[] = humans.map((p) => ({
    ...p,
    role: roleFor(p.userId),
    alive: true,
    apRemaining: AP_PER_CYCLE,
    hasStruck: false,
  }));

  const dealtNpcs: Player[] = padding.map((npc) => ({
    userId: npc.userId,
    username: npc.username,
    role: roleFor(npc.userId),
    alive: true,
    apRemaining: AP_PER_CYCLE,
    hasStruck: false,
    joinedAtCycle: 0,
  }));

  return [...dealtHumans, ...dealtNpcs];
}

// ---------------------------------------------------------------------------
// NPC policy
// ---------------------------------------------------------------------------

/**
 * An NPC's night: one or two plausible actions (they never STRIKE unless the
 * NPC is the saboteur and hasn't struck — then a small chance per night).
 * Weighted toward SEARCH, which keeps the clue economy flowing for the humans.
 */
export function npcChooseActions(npc: Player, cycle: number, rng: () => number): Action[] {
  const actions: Action[] = [];
  const roomA = ROOMS[Math.floor(rng() * ROOMS.length)]!;
  const typeA: ActionType = rng() < 0.6 ? 'SEARCH' : 'WATCH';
  actions.push({ userId: npc.userId, type: typeA, trueRoom: roomA, cycle });

  if (npc.role === 'SABOTEUR' && !npc.hasStruck && rng() < 0.25) {
    // The NPC saboteur spends its second point hunting.
    const roomB = ROOMS[Math.floor(rng() * ROOMS.length)]!;
    actions.push({ userId: npc.userId, type: 'STRIKE', trueRoom: roomB, cycle });
  } else if (rng() < 0.5) {
    const roomB = ROOMS[Math.floor(rng() * ROOMS.length)]!;
    actions.push({ userId: npc.userId, type: rng() < 0.6 ? 'SEARCH' : 'WATCH', trueRoom: roomB, cycle });
  }
  return actions;
}

/**
 * The room an NPC *claims* in its report. Lies with NPC_LIE_PROBABILITY, naming
 * a uniformly-random different room — so the Ledger of Lies has texture even in
 * a solo game, and the judge learns that testimony can be false.
 */
export function npcClaimRoom(trueRoom: Room, rng: () => number): Room {
  if (rng() >= NPC_LIE_PROBABILITY) return trueRoom;
  const others = ROOMS.filter((r) => r !== trueRoom);
  return others[Math.floor(rng() * others.length)]!;
}

// ---------------------------------------------------------------------------
// Action validation
// ---------------------------------------------------------------------------

export type ValidationResult = { ok: true } | { ok: false; reason: string };

const deny = (reason: string): ValidationResult => ({ ok: false, reason });

/**
 * Decides whether a player may commit an action right now. Pure: it reports a
 * verdict and never mutates. AP is *not* spent here — the caller debits it only
 * after a successful, persisted write.
 *
 * "Strike once per game" reads `player.hasStruck`, the single source of truth
 * the night resolver sets when a strike is spent. No separately-computed history
 * is threaded in, so validation cannot disagree with resolution.
 */
export function validateAction(player: Player, action: Action, state: GameState): ValidationResult {
  if (state.phase !== 'NIGHT') return deny('Actions may only be taken at night.');
  if (!player.alive) return deny('The dead take no actions.');
  if (action.cycle !== state.cycle) return deny('That action belongs to a different cycle.');
  if (player.apRemaining < AP_PER_ACTION) return deny('No action points remain this cycle.');

  if (action.type === 'STRIKE') {
    if (player.role !== 'SABOTEUR') return deny('Only the Saboteur may strike.');
    if (player.hasStruck) return deny('The Saboteur may strike only once per game.');
  }

  return { ok: true };
}

/** Refills a player's AP for a new cycle. The dead get nothing. */
export function refillAp(player: Player): Player {
  return { ...player, apRemaining: player.alive ? AP_PER_CYCLE : 0 };
}

// ---------------------------------------------------------------------------
// Clues (from a SEARCH)
// ---------------------------------------------------------------------------

/**
 * Turns a SEARCH into a single testimony fragment: a statement that is TRUE
 * given what actually happened this cycle, but INSUFFICIENT to convict — every
 * template is a negative or partial fact, and none ever names the Saboteur's
 * identity or pins down their room. The whole social game lives in the gap
 * between these true fragments and a confident accusation.
 *
 * Selection is deterministic (seeded by the searcher + cycle) so the same search
 * always yields the same fragment; there is always at least one candidate,
 * because a saboteur is in at most one room and therefore *did not enter* the
 * other three.
 */
export function generateClue(
  action: Action,
  allActionsThisCycle: readonly Action[],
  players: readonly Player[],
  cycle: number
): string {
  const saboteur = players.find((p) => p.role === 'SABOTEUR');
  const sabActions = saboteur
    ? allActionsThisCycle.filter((a) => a.userId === saboteur.userId)
    : [];
  // A player may act twice per night, so the saboteur can touch up to two rooms.
  const sabRooms = new Set(sabActions.map((a) => a.trueRoom));

  // Occupancy counts DISTINCT players, not actions — a player who searched the
  // same room twice is still one figure in it.
  const occupancy = new Map<Room, Set<string>>(ROOMS.map((r) => [r, new Set()]));
  for (const a of allActionsThisCycle) {
    occupancy.get(a.trueRoom)?.add(a.userId);
  }
  const inRoom = (room: Room): number => occupancy.get(room)?.size ?? 0;
  const struckRooms = new Set(
    allActionsThisCycle.filter((a) => a.type === 'STRIKE').map((a) => a.trueRoom)
  );

  // Each clue is TRUE and phrased as PHYSICAL EVIDENCE you find — dust, prints,
  // a cold hearth — never a spoon-fed verdict. None names the Saboteur's
  // identity or the room they were truly in; you narrow them by combining what
  // several searches rule out. (That cross-referencing is the whole puzzle, and
  // the Case Journal is where a player assembles it.)
  const candidates: string[] = [];

  // Rooms the saboteur provably did not enter — at least two always qualify.
  for (const room of ROOMS) {
    if (!sabRooms.has(room)) {
      candidates.push(
        `A fine dust lies unbroken across the ${title(room)} threshold — the Saboteur never set foot there in Cycle ${cycle}.`
      );
    }
  }
  // The saboteur did no searching.
  if (sabActions.length > 0 && sabActions.every((a) => a.type !== 'SEARCH')) {
    candidates.push(
      `Drawers and shelves sit undisturbed by any careful hand: the Saboteur searched nothing in Cycle ${cycle}.`
    );
  }
  // The saboteur kept no watch.
  if (sabActions.length > 0 && sabActions.every((a) => a.type !== 'WATCH')) {
    candidates.push(
      `No patient shadow kept vigil tonight — the Saboteur set no watch in Cycle ${cycle}; they were about other business.`
    );
  }
  // A room stood empty.
  for (const room of ROOMS) {
    if (inRoom(room) === 0) {
      candidates.push(`The ${title(room)} lamp guttered out untended — not a soul entered it in Cycle ${cycle}.`);
    }
  }
  // A room saw no violence.
  for (const room of ROOMS) {
    if (!struckRooms.has(room)) {
      candidates.push(`Not a thing is overturned in the ${title(room)} — no blow was struck there in Cycle ${cycle}.`);
    }
  }
  // A room held exactly one figure.
  for (const room of ROOMS) {
    if (inRoom(room) === 1) {
      candidates.push(`A single set of prints crosses the ${title(room)} floor — just one visitor passed through in Cycle ${cycle}.`);
    }
  }
  // A room held a small crowd.
  for (const room of ROOMS) {
    if (inRoom(room) >= 2) {
      candidates.push(`The ${title(room)} rug is scuffed by many feet — more than one gathered there in Cycle ${cycle}.`);
    }
  }
  // The saboteur was not idle.
  if (sabActions.length > 0) {
    candidates.push(`Whatever face the Saboteur wears, they did not sit still in Cycle ${cycle} — they moved with purpose.`);
  }

  const index = hashString(`${action.userId}:${cycle}`) % candidates.length;
  return candidates[index] ?? candidates[0]!;
}

// ---------------------------------------------------------------------------
// Watch
// ---------------------------------------------------------------------------

/**
 * The payoff of a WATCH: how many DISTINCT players passed through the room this
 * cycle, and NOTHING about who. Returning identities here would collapse the
 * deduction game, so the type is a bare number by design. Deduped by userId —
 * two actions in one room by the same player is still one figure.
 */
export function resolveWatch(room: Room, actions: readonly Action[]): number {
  return new Set(actions.filter((a) => a.trueRoom === room).map((a) => a.userId)).size;
}

// ---------------------------------------------------------------------------
// Night resolution
// ---------------------------------------------------------------------------

export interface NightResult {
  /** Struck down by the saboteur, if the strike found the Heiress. */
  eliminated?: Player;
  /** Voted out by the household, if the tally produced a sole target. */
  banished?: Player;
  /**
   * The full resolved roster: deaths applied and the saboteur's `hasStruck`
   * consumed. This is the authoritative post-night board — the caller persists
   * it wholesale rather than re-deriving deaths from `eliminated`/`banished`.
   */
  players: Player[];
  narration: string;
  nextState: GameState;
}

/**
 * Resolves one full cycle. Order is fixed and matters:
 *   1. the strike lands (may eliminate),
 *   2. the day's votes are tallied (a tie banishes no one),
 *   3. the win condition is checked against the resulting board.
 *
 * Targeting: a STRIKE has no victim field. The saboteur strikes a ROOM (the
 * `trueRoom` of their strike action), and it kills the HEIRESS if — and only if
 * — she was co-located there this cycle; otherwise it finds no one. This keeps
 * the saboteur non-omniscient: they must guess the Heiress's room and spend
 * their move going there, leaving a trace the clues can expose. A strike into
 * the wrong room is wasted but still CONSUMED — `hasStruck` flips to true either
 * way. One high-stakes guess per game.
 */
export function resolveNight(
  state: GameState,
  actions: readonly Action[],
  votes: readonly Vote[],
  players: readonly Player[]
): NightResult {
  const board = players.map((p) => ({ ...p }));
  const byId = new Map(board.map((p) => [p.userId, p]));

  // 1. Strike — consumes the saboteur's one strike, hit or miss.
  let eliminated: Player | undefined;
  const saboteur = board.find((p) => p.role === 'SABOTEUR');
  if (saboteur?.alive) {
    const strike = actions.find((a) => a.userId === saboteur.userId && a.type === 'STRIKE');
    if (strike) {
      saboteur.hasStruck = true;
      const heiress = board.find((p) => p.role === 'HEIRESS' && p.alive);
      const heiressInRoom =
        heiress &&
        actions.some((a) => a.userId === heiress.userId && a.trueRoom === strike.trueRoom);
      if (heiress && heiressInRoom) {
        heiress.alive = false;
        eliminated = heiress;
      }
    }
  }

  // 2. Vote.
  let banished: Player | undefined;
  const targetId = pluralityTarget(votes);
  if (targetId) {
    const target = byId.get(targetId);
    if (target?.alive) {
      target.alive = false;
      banished = target;
    }
  }

  // 3. Win check against the resolved board and the advanced cycle.
  const nextCycle = state.cycle + 1;
  const winner = checkWin({ ...state, cycle: nextCycle }, board);

  const nextState: GameState = {
    postId: state.postId,
    phase: winner ? 'ENDED' : 'DAY',
    cycle: nextCycle,
    maxCycles: state.maxCycles,
    // Wall-clock deadline is the caller's job — the engine has no clock, and
    // nobody should later "fix" this by inventing a time inside a pure function.
    phaseEndsAt: state.phaseEndsAt,
  };
  if (winner) nextState.winner = winner;

  const result: NightResult = {
    players: board,
    narration: narrate(eliminated, banished, winner, actions),
    nextState,
  };
  if (eliminated) result.eliminated = eliminated;
  if (banished) result.banished = banished;
  return result;
}

/**
 * Terminal-state check. Conditions are evaluated in the order the spec lists
 * them, which also fixes the precedence when two fire at once (a banished
 * saboteur is checked before a slain heiress).
 */
export function checkWin(state: GameState, players: readonly Player[]): Role | undefined {
  const saboteur = players.find((p) => p.role === 'SABOTEUR');
  const heiress = players.find((p) => p.role === 'HEIRESS');

  // A saboteur can only die by banishment (nobody else strikes), so a dead
  // saboteur means the household unmasked them.
  if (saboteur && !saboteur.alive) return 'HOUSEHOLD';
  if (heiress && !heiress.alive) return 'SABOTEUR';
  if (state.cycle > state.maxCycles && heiress?.alive) return 'HOUSEHOLD';
  return undefined;
}

// ---------------------------------------------------------------------------
// Internal pure helpers
// ---------------------------------------------------------------------------

/** Sole plurality target, or null on no votes / a tie. Kept local so the engine has no server deps. */
function pluralityTarget(votes: readonly Vote[]): string | null {
  const counts = new Map<string, number>();
  for (const vote of votes) counts.set(vote.targetId, (counts.get(vote.targetId) ?? 0) + 1);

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

function narrate(
  eliminated: Player | undefined,
  banished: Player | undefined,
  winner: Role | undefined,
  actions: readonly Action[]
): string {
  const lines: string[] = [];

  if (eliminated) {
    const room = actions.find((a) => a.userId === eliminated.userId)?.trueRoom;
    lines.push(
      room
        ? `Dawn broke to find ${eliminated.username} lifeless in the ${title(room)}.`
        : `Dawn broke to find ${eliminated.username} lifeless.`
    );
  } else {
    lines.push('The night passed without bloodshed.');
  }

  if (banished) {
    lines.push(`By the manor's vote, ${banished.username} was cast out.`);
  } else {
    lines.push('The vote splintered, and no one was banished.');
  }

  if (winner === 'HOUSEHOLD') lines.push('The household has prevailed.');
  else if (winner === 'SABOTEUR') lines.push('The Saboteur has won the manor.');

  return lines.join(' ');
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

/** Title-cases a room name: LIBRARY -> Library. */
function title(room: Room): string {
  return room.charAt(0) + room.slice(1).toLowerCase();
}

/** Deterministic 32-bit FNV-1a hash, used only to pick a clue template stably. */
function hashString(input: string): number {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
