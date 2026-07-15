import { describe, expect, it } from 'vitest';

import { AP_PER_CYCLE } from './constants';
import type { Action, GameState, Player, Vote } from './types';
import {
  assignRoles,
  checkWin,
  generateClue,
  resolveNight,
  resolveWatch,
  validateAction,
} from './engine';

// --- fixtures ---------------------------------------------------------------

const human = (id: string, over: Partial<Player> = {}): Player => ({
  userId: `t2_${id}`,
  username: id,
  role: 'HOUSEHOLD',
  alive: true,
  apRemaining: AP_PER_CYCLE,
  hasStruck: false,
  joinedAtCycle: 0,
  ...over,
});

const nightState = (over: Partial<GameState> = {}): GameState => ({
  postId: 't3_post',
  phase: 'NIGHT',
  cycle: 1,
  maxCycles: 6,
  phaseEndsAt: 0,
  ...over,
});

const act = (id: string, over: Partial<Action> = {}): Action => ({
  userId: `t2_${id}`,
  type: 'SEARCH',
  trueRoom: 'LIBRARY',
  cycle: 1,
  ...over,
});

const vote = (voter: string, target: string): Vote => ({
  voterId: `t2_${voter}`,
  targetId: `t2_${target}`,
  cycle: 1,
});

const roleCounts = (players: Player[]) => ({
  HEIRESS: players.filter((p) => p.role === 'HEIRESS').length,
  SABOTEUR: players.filter((p) => p.role === 'SABOTEUR').length,
  HOUSEHOLD: players.filter((p) => p.role === 'HOUSEHOLD').length,
});

// A frozen "shuffle" so role deals are deterministic in tests.
const identityRng = () => 0;

// --- assignRoles ------------------------------------------------------------

describe('assignRoles', () => {
  it('seats exactly one Heiress and one Saboteur, padding five humans to a table of six', () => {
    const dealt = assignRoles(['a', 'b', 'c', 'd', 'e'].map((id) => human(id)), identityRng);
    expect(dealt).toHaveLength(6); // five humans + one NPC to reach TARGET_TABLE
    expect(roleCounts(dealt)).toEqual({ HEIRESS: 1, SABOTEUR: 1, HOUSEHOLD: 4 });
    expect(dealt.every((p) => p.alive && p.apRemaining === AP_PER_CYCLE && !p.hasStruck)).toBe(true);
  });

  it('gives both special roles to humans when two exist', () => {
    const dealt = assignRoles([human('a'), human('b')], identityRng);
    expect(dealt.length).toBeGreaterThanOrEqual(4);
    const specials = dealt.filter((p) => p.role !== 'HOUSEHOLD');
    expect(specials).toHaveLength(2);
    expect(specials.every((p) => !p.userId.startsWith('npc_'))).toBe(true);
  });

  it('solo play: the lone human is always the Heiress; an NPC is the Saboteur', () => {
    const dealt = assignRoles([human('a')], identityRng);
    const heiress = dealt.find((p) => p.role === 'HEIRESS');
    const saboteur = dealt.find((p) => p.role === 'SABOTEUR');
    expect(heiress?.userId).toBe('t2_a');
    expect(saboteur?.userId).toMatch(/^npc_/);
    expect(roleCounts(dealt)).toEqual({ HEIRESS: 1, SABOTEUR: 1, HOUSEHOLD: dealt.length - 2 });
  });

  it('refuses a table with no humans at all', () => {
    expect(() => assignRoles([], identityRng)).toThrow(/at least 1 human/);
  });

  it('keeps the invariant regardless of the shuffle', () => {
    for (const seed of [0, 0.25, 0.5, 0.75, 0.99]) {
      const dealt = assignRoles(['a', 'b', 'c', 'd'].map((id) => human(id)), () => seed);
      expect(roleCounts(dealt)).toEqual({
        HEIRESS: 1,
        SABOTEUR: 1,
        HOUSEHOLD: dealt.length - 2,
      });
    }
  });
});

// --- validateAction ---------------------------------------------------------

describe('validateAction', () => {
  it('allows a living player with AP to act at night', () => {
    const result = validateAction(human('a'), act('a'), nightState());
    expect(result.ok).toBe(true);
  });

  it('rejects a player who has exhausted their AP', () => {
    const result = validateAction(human('a', { apRemaining: 0 }), act('a'), nightState());
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/No action points/) });
  });

  it('rejects the dead', () => {
    const result = validateAction(human('a', { alive: false }), act('a'), nightState());
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/dead/) });
  });

  it('forbids a non-saboteur from striking', () => {
    const result = validateAction(
      human('a', { role: 'HOUSEHOLD' }),
      act('a', { type: 'STRIKE' }),
      nightState()
    );
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/Only the Saboteur/) });
  });

  it('lets a saboteur who has not struck strike, but not one who has', () => {
    const strike = act('a', { type: 'STRIKE' });
    expect(validateAction(human('a', { role: 'SABOTEUR' }), strike, nightState()).ok).toBe(true);
    expect(
      validateAction(human('a', { role: 'SABOTEUR', hasStruck: true }), strike, nightState())
    ).toEqual({ ok: false, reason: expect.stringMatching(/only once per game/) });
  });
});

// --- resolveWatch -----------------------------------------------------------

describe('resolveWatch', () => {
  it('returns a count and never identities', () => {
    const actions = [
      act('a', { trueRoom: 'KITCHEN' }),
      act('b', { trueRoom: 'KITCHEN' }),
      act('c', { trueRoom: 'GARDENS' }),
    ];
    expect(resolveWatch('KITCHEN', actions)).toBe(2);
    expect(resolveWatch('PARLOR', actions)).toBe(0);
  });
});

// --- generateClue -----------------------------------------------------------

describe('generateClue', () => {
  it('produces a true, non-identifying fragment for the cycle', () => {
    const players = [
      human('sab', { role: 'SABOTEUR' }),
      human('heir', { role: 'HEIRESS' }),
      human('seeker'),
    ];
    const actions = [
      act('sab', { trueRoom: 'KITCHEN', type: 'WATCH' }),
      act('heir', { trueRoom: 'PARLOR' }),
      act('seeker', { trueRoom: 'LIBRARY' }),
    ];
    const clue = generateClue(act('seeker'), actions, players, 1);
    expect(clue).toContain('Cycle 1');
    // Never pins the saboteur to their real room, and never names a userId.
    expect(clue).not.toContain('Saboteur did not enter the Kitchen');
    expect(clue).not.toMatch(/t2_/);
  });
});

// --- resolveNight: tie votes ------------------------------------------------

describe('resolveNight', () => {
  it('banishes no one when the vote ties', () => {
    const players = [
      human('sab', { role: 'SABOTEUR' }),
      human('heir', { role: 'HEIRESS' }),
      human('x'),
      human('y'),
    ];
    const votes = [vote('x', 'sab'), vote('y', 'heir')]; // 1–1 tie
    const result = resolveNight(nightState(), [], votes, players);
    expect(result.banished).toBeUndefined();
    expect(result.nextState.phase).toBe('DAY');
    expect(result.nextState.winner).toBeUndefined();
    expect(result.narration).toMatch(/no one was banished/);
  });

  it('banishes the sole plurality target', () => {
    const players = [human('sab', { role: 'SABOTEUR' }), human('heir', { role: 'HEIRESS' }), human('x'), human('y')];
    const votes = [vote('x', 'y'), vote('heir', 'y'), vote('sab', 'x')]; // y has 2, x has 1
    const result = resolveNight(nightState(), [], votes, players);
    expect(result.banished?.userId).toBe('t2_y');
  });
});

// --- win conditions ---------------------------------------------------------

describe('checkWin', () => {
  const base = [human('sab', { role: 'SABOTEUR' }), human('heir', { role: 'HEIRESS' }), human('x')];

  it('HOUSEHOLD wins when the Saboteur is banished', () => {
    const players = base.map((p) => (p.role === 'SABOTEUR' ? { ...p, alive: false } : p));
    expect(checkWin(nightState({ cycle: 2 }), players)).toBe('HOUSEHOLD');
  });

  it('SABOTEUR wins when the Heiress is eliminated', () => {
    const players = base.map((p) => (p.role === 'HEIRESS' ? { ...p, alive: false } : p));
    expect(checkWin(nightState({ cycle: 2 }), players)).toBe('SABOTEUR');
  });

  it('HOUSEHOLD wins by survival once cycle passes maxCycles', () => {
    expect(checkWin(nightState({ cycle: 7, maxCycles: 6 }), base)).toBe('HOUSEHOLD');
  });

  it('no winner while the game is still live', () => {
    expect(checkWin(nightState({ cycle: 2, maxCycles: 6 }), base)).toBeUndefined();
  });
});

describe('resolveNight drives the win conditions', () => {
  it('SABOTEUR wins when the strike finds the Heiress in the same room', () => {
    const players = [human('sab', { role: 'SABOTEUR' }), human('heir', { role: 'HEIRESS' }), human('x'), human('y')];
    const actions = [
      act('sab', { type: 'STRIKE', trueRoom: 'GARDENS' }),
      act('heir', { trueRoom: 'GARDENS' }),
    ];
    const result = resolveNight(nightState(), actions, [], players);
    expect(result.eliminated?.userId).toBe('t2_heir');
    expect(result.nextState.winner).toBe('SABOTEUR');
    expect(result.nextState.phase).toBe('ENDED');
    expect(result.players.find((p) => p.role === 'SABOTEUR')?.hasStruck).toBe(true);
  });

  it('wastes the strike but still consumes it when the Heiress is elsewhere', () => {
    const players = [human('sab', { role: 'SABOTEUR' }), human('heir', { role: 'HEIRESS' }), human('x'), human('y')];
    const actions = [
      act('sab', { type: 'STRIKE', trueRoom: 'GARDENS' }),
      act('heir', { trueRoom: 'LIBRARY' }), // not where the saboteur struck
    ];
    const result = resolveNight(nightState(), actions, [], players);
    expect(result.eliminated).toBeUndefined();
    expect(result.players.find((p) => p.role === 'HEIRESS')?.alive).toBe(true);
    expect(result.players.find((p) => p.role === 'SABOTEUR')?.hasStruck).toBe(true);
    expect(result.nextState.winner).toBeUndefined();
  });

  it('HOUSEHOLD wins when the vote banishes the Saboteur', () => {
    const players = [human('sab', { role: 'SABOTEUR' }), human('heir', { role: 'HEIRESS' }), human('x'), human('y')];
    const votes = [vote('heir', 'sab'), vote('x', 'sab'), vote('y', 'sab')];
    const result = resolveNight(nightState(), [], votes, players);
    expect(result.banished?.userId).toBe('t2_sab');
    expect(result.nextState.winner).toBe('HOUSEHOLD');
    expect(result.nextState.phase).toBe('ENDED');
  });

  it('HOUSEHOLD wins by survival on the final cycle', () => {
    const players = [human('sab', { role: 'SABOTEUR' }), human('heir', { role: 'HEIRESS' }), human('x'), human('y')];
    const result = resolveNight(nightState({ cycle: 6, maxCycles: 6 }), [], [], players);
    expect(result.nextState.winner).toBe('HOUSEHOLD');
    expect(result.nextState.phase).toBe('ENDED');
  });
});
