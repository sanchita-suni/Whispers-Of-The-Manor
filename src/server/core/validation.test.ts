import { describe, expect, it } from 'vitest';

import type { Player, Report, Vote } from '../../shared/types';
import {
  assertTransition,
  assertVoteLegal,
  canTransition,
  compareReports,
  isLie,
  ledgerField,
  parseGameState,
  parseLedgerField,
  parsePlayer,
  parseReport,
  pluralityTarget,
  StateError,
  tallyVotes,
} from './validation';

const player = (over: Partial<Player> = {}): Player => ({
  userId: 't2_alice',
  username: 'alice',
  role: 'HOUSEHOLD',
  alive: true,
  apRemaining: 1,
  hasStruck: false,
  joinedAtCycle: 0,
  ...over,
});

const report = (over: Partial<Report> = {}): Report => ({
  userId: 't2_alice',
  claimedRoom: 'LIBRARY',
  trueRoom: 'LIBRARY',
  commentId: 'c1',
  cycle: 0,
  filedAt: 1000,
  ...over,
});

const vote = (voterId: string, targetId: string): Vote => ({ voterId, targetId, cycle: 0 });

describe('parsePlayer', () => {
  it('accepts a well-formed player', () => {
    expect(parsePlayer(player())).toEqual(player());
  });

  it('rejects an unknown role', () => {
    expect(() => parsePlayer(player({ role: 'GHOST' as Player['role'] }))).toThrow(StateError);
  });

  it('rejects negative AP', () => {
    expect(() => parsePlayer(player({ apRemaining: -1 }))).toThrow(StateError);
  });

  it('rejects a non-boolean hasStruck', () => {
    expect(() => parsePlayer({ ...player(), hasStruck: 'yes' })).toThrow(/hasStruck/);
  });

  it('rejects a non-saboteur that has struck', () => {
    expect(() => parsePlayer(player({ role: 'HOUSEHOLD', hasStruck: true }))).toThrow(
      /not SABOTEUR/
    );
  });

  it('rejects non-object input', () => {
    expect(() => parsePlayer(null)).toThrow(/expected an object/);
  });
});

describe('parseGameState', () => {
  const base = {
    postId: 't3_post',
    phase: 'DAY' as const,
    cycle: 1,
    maxCycles: 6,
    phaseEndsAt: 123,
  };

  it('accepts a live game with no winner', () => {
    expect(parseGameState(base)).toEqual(base);
  });

  it('requires a winner once ENDED', () => {
    expect(() => parseGameState({ ...base, phase: 'ENDED' })).toThrow(/ENDED but has no winner/);
  });

  it('rejects a winner while still live', () => {
    expect(() => parseGameState({ ...base, winner: 'HEIRESS' })).toThrow(/not ENDED/);
  });

  it('rejects cycle past maxCycles', () => {
    expect(() => parseGameState({ ...base, cycle: 7 })).toThrow(/exceeds maxCycles/);
  });
});

describe('parseReport', () => {
  it('round-trips a valid report', () => {
    expect(parseReport(report())).toEqual(report());
  });

  it('requires filedAt', () => {
    const { filedAt: _drop, ...withoutFiledAt } = report();
    void _drop;
    expect(() => parseReport(withoutFiledAt)).toThrow(/filedAt/);
  });
});

describe('ledger field codec', () => {
  it('round-trips cycle and userId', () => {
    expect(parseLedgerField(ledgerField(3, 't2_bob'))).toEqual({ cycle: 3, userId: 't2_bob' });
  });

  it('keeps userIds that themselves are unremarkable', () => {
    expect(ledgerField(0, 't2_abc')).toBe('0:t2_abc');
  });

  it('rejects a userId containing the separator', () => {
    expect(() => ledgerField(0, 't2:evil')).toThrow(/may not contain/);
  });

  it('rejects a malformed field on read', () => {
    expect(() => parseLedgerField('notanumber:x')).toThrow(StateError);
    expect(() => parseLedgerField('nocolon')).toThrow(StateError);
  });
});

describe('phase transitions', () => {
  it('permits the legal moves', () => {
    expect(canTransition('LOBBY', 'NIGHT')).toBe(true); // game start
    expect(canTransition('LOBBY', 'DAY')).toBe(true);
    expect(canTransition('DAY', 'NIGHT')).toBe(true);
    expect(canTransition('NIGHT', 'DAY')).toBe(true);
    expect(canTransition('DAY', 'ENDED')).toBe(true);
  });

  it('treats a self-transition as legal', () => {
    expect(canTransition('DAY', 'DAY')).toBe(true);
  });

  it('forbids leaving ENDED and regressing to LOBBY', () => {
    expect(canTransition('ENDED', 'DAY')).toBe(false);
    expect(canTransition('DAY', 'LOBBY')).toBe(false);
    expect(() => assertTransition('ENDED', 'LOBBY')).toThrow(StateError);
  });
});

// Action legality is engine.validateAction's job and is tested in
// src/shared/engine.test.ts — no duplicate authority here.

describe('assertVoteLegal', () => {
  const alice = player({ userId: 't2_alice' });
  const bob = player({ userId: 't2_bob' });

  it('allows a living player to vote for another', () => {
    expect(() => assertVoteLegal(alice, bob, 'DAY')).not.toThrow();
  });

  it('forbids self-votes, dead participants, and non-DAY voting', () => {
    expect(() => assertVoteLegal(alice, alice, 'DAY')).toThrow(/cannot vote for themselves/);
    expect(() => assertVoteLegal(alice, bob, 'NIGHT')).toThrow(/only be cast during DAY/);
    expect(() => assertVoteLegal(player({ alive: false }), bob, 'DAY')).toThrow(/dead/);
  });
});

describe('isLie', () => {
  it('is true only when the claim diverges from the truth', () => {
    expect(isLie(report({ claimedRoom: 'KITCHEN', trueRoom: 'LIBRARY' }))).toBe(true);
    expect(isLie(report({ claimedRoom: 'LIBRARY', trueRoom: 'LIBRARY' }))).toBe(false);
  });
});

describe('vote resolution', () => {
  it('tallies per target', () => {
    const counts = tallyVotes([vote('a', 'x'), vote('b', 'x'), vote('c', 'y')]);
    expect(counts.get('x')).toBe(2);
    expect(counts.get('y')).toBe(1);
  });

  it('returns the sole plurality leader', () => {
    expect(pluralityTarget([vote('a', 'x'), vote('b', 'x'), vote('c', 'y')])).toBe('x');
  });

  it('spares the accused on a tie or an empty vote', () => {
    expect(pluralityTarget([vote('a', 'x'), vote('b', 'y')])).toBeNull();
    expect(pluralityTarget([])).toBeNull();
  });
});

describe('compareReports', () => {
  it('orders by cycle, then filing time, then userId', () => {
    const rows: Report[] = [
      report({ userId: 't2_c', cycle: 1, filedAt: 50 }),
      report({ userId: 't2_a', cycle: 0, filedAt: 99 }),
      report({ userId: 't2_b', cycle: 0, filedAt: 10 }),
      report({ userId: 't2_a', cycle: 0, filedAt: 99 }),
    ];
    const order = [...rows].sort(compareReports).map((r) => `${r.cycle}:${r.userId}@${r.filedAt}`);
    expect(order).toEqual(['0:t2_b@10', '0:t2_a@99', '0:t2_a@99', '1:t2_c@50']);
  });
});
