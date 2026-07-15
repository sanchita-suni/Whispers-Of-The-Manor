/**
 * The adversarial suite. The single most important test in the project is the
 * first one: /api/state must NEVER leak another player's role or true room
 * while the game is live. The rest walk the abuse paths one by one.
 */

import { describe, expect, it } from 'vitest';

import { npcChooseActions, resolveNight, validateAction } from '../../shared/engine';
import type { Action, GameState, Player, Report, Vote } from '../../shared/types';
import { buildRedactedState, type RedactionInput } from './redact';

const player = (id: string, over: Partial<Player> = {}): Player => ({
  userId: id.startsWith('npc_') ? id : `t2_${id}`,
  username: id,
  role: 'HOUSEHOLD',
  alive: true,
  apRemaining: 2,
  hasStruck: false,
  joinedAtCycle: 1,
  ...over,
});

const liveState = (over: Partial<GameState> = {}): GameState => ({
  postId: 't3_post',
  phase: 'NIGHT',
  cycle: 2,
  maxCycles: 6,
  phaseEndsAt: 9999,
  ...over,
});

const act = (id: string, over: Partial<Action> = {}): Action => ({
  userId: `t2_${id}`,
  type: 'SEARCH',
  trueRoom: 'KITCHEN',
  cycle: 2,
  ...over,
});

const rpt = (id: string, over: Partial<Report> = {}): Report => ({
  userId: `t2_${id}`,
  claimedRoom: 'LIBRARY',
  trueRoom: 'KITCHEN',
  commentId: 'c1',
  cycle: 1,
  filedAt: 1,
  ...over,
});

const input = (over: Partial<RedactionInput> = {}): RedactionInput => ({
  state: liveState(),
  players: [
    player('me', { role: 'HOUSEHOLD' }),
    player('sab', { role: 'SABOTEUR' }),
    player('heir', { role: 'HEIRESS' }),
    player('npc_cook'),
  ],
  votes: [],
  narrations: ['Dawn, Cycle 1. Nothing stirred.'],
  viewerId: 't2_me',
  viewerClues: ['The Saboteur did not enter the Gardens during Cycle 1.'],
  viewerActions: [act('me')],
  viewerHasReported: false,
  ledger: [rpt('sab'), rpt('heir', { claimedRoom: 'PARLOR', trueRoom: 'PARLOR' })],
  ...over,
});

describe('redaction — the no-leak guarantee', () => {
  it('NEVER leaks another player\'s role or true room while the game is live', () => {
    const view = buildRedactedState(input());
    const serialized = JSON.stringify(view);

    // No public player entry carries a role at all.
    for (const p of view.players) {
      expect(Object.keys(p).sort()).toEqual(['alive', 'isNpc', 'userId', 'username']);
    }
    // The words that would identify the villain or the victim never appear
    // outside the viewer's own card (viewer is HOUSEHOLD here).
    expect(view.me?.role).toBe('HOUSEHOLD');
    expect(serialized).not.toContain('SABOTEUR');
    expect(serialized).not.toContain('HEIRESS');
    // The ledger (which holds trueRooms) is absent pre-ENDED.
    expect(view.reveal).toBeUndefined();
    expect(serialized).not.toContain('"trueRoom"');
    // Voter identities are not exposed, only the tally.
    expect(serialized).not.toContain('voterId');
  });

  it('shows the viewer their own role and rooms — and only their own', () => {
    const view = buildRedactedState(
      input({
        viewerId: 't2_sab',
        viewerActions: [act('sab', { trueRoom: 'GARDENS' }), act('me', { trueRoom: 'PARLOR' })],
        viewerClues: [],
      })
    );
    expect(view.me?.role).toBe('SABOTEUR');
    // Even if the caller passes a polluted action list, foreign rooms drop out.
    expect(view.me?.roomsVisitedThisCycle).toEqual(['GARDENS']);
  });

  it('reveals roles and the full ledger ONLY once the game has ENDED', () => {
    const ended = buildRedactedState(
      input({ state: liveState({ phase: 'ENDED', winner: 'HOUSEHOLD' }) })
    );
    expect(ended.reveal).toBeDefined();
    expect(ended.reveal?.roles['t2_sab']).toBe('SABOTEUR');
    expect(ended.reveal?.ledger).toHaveLength(2);
  });

  it('a spectator (never joined) gets no `me` at all', () => {
    const view = buildRedactedState(input({ viewerId: null, viewerClues: [], viewerActions: [] }));
    expect(view.me).toBeUndefined();
    expect(view.players.length).toBeGreaterThan(0); // public info still renders
  });

  it('labels NPCs so staff never reads as a disguised human', () => {
    const view = buildRedactedState(input());
    expect(view.players.find((p) => p.userId === 'npc_cook')?.isNpc).toBe(true);
    expect(view.players.find((p) => p.userId === 't2_me')?.isNpc).toBe(false);
  });
});

describe('abuse paths', () => {
  it('a dead player cannot act', () => {
    const corpse = player('me', { alive: false });
    expect(validateAction(corpse, act('me'), liveState()).ok).toBe(false);
  });

  it('an exhausted player cannot act', () => {
    const spent = player('me', { apRemaining: 0 });
    expect(validateAction(spent, act('me'), liveState()).ok).toBe(false);
  });

  it('a replayed action for a stale cycle is refused', () => {
    const replay = act('me', { cycle: 1 }); // state is on cycle 2
    expect(validateAction(player('me'), replay, liveState()).ok).toBe(false);
  });

  it('a non-saboteur STRIKE is refused, and a second STRIKE is refused', () => {
    expect(
      validateAction(player('me'), act('me', { type: 'STRIKE' }), liveState()).ok
    ).toBe(false);
    const spentSaboteur = player('sab', { role: 'SABOTEUR', hasStruck: true });
    expect(
      validateAction(spentSaboteur, act('sab', { type: 'STRIKE' }), liveState()).ok
    ).toBe(false);
  });

  it('acting by day is refused — intent alone never moves the game', () => {
    expect(validateAction(player('me'), act('me'), liveState({ phase: 'DAY' })).ok).toBe(false);
  });

  it('one voter, one tally row: re-votes overwrite rather than stack', () => {
    // The votes hash is keyed by voterId, so this is structural; here we just
    // pin the tally maths the redacted view exposes.
    const votes: Vote[] = [
      { voterId: 't2_a', targetId: 't2_x', cycle: 2 },
      { voterId: 't2_b', targetId: 't2_x', cycle: 2 },
    ];
    const view = buildRedactedState(input({ votes }));
    expect(view.voteTally['t2_x']).toBe(2);
    expect(Object.values(view.voteTally).reduce((a, b) => a + b, 0)).toBe(2);
  });

  it('double-resolving a night cannot double-kill: resolveNight is pure', () => {
    const players = [
      player('sab', { role: 'SABOTEUR' }),
      player('heir', { role: 'HEIRESS' }),
      player('a'),
      player('b'),
    ];
    const actions = [
      act('sab', { type: 'STRIKE', trueRoom: 'GARDENS' }),
      act('heir', { trueRoom: 'GARDENS' }),
    ];
    const first = resolveNight(liveState(), actions, [], players);
    const second = resolveNight(liveState(), actions, [], players);
    // Same inputs, same outputs, no accumulation: the redis-side (kind, cycle)
    // lock guards the side effects; the engine itself cannot compound damage.
    expect(second).toEqual(first);
    expect(first.players.filter((p) => !p.alive)).toHaveLength(1);
  });

  it('an NPC obeys the same action budget as a human', () => {
    const npc = player('npc_cook');
    const actions = npcChooseActions(npc, 2, () => 0.99);
    expect(actions.length).toBeLessThanOrEqual(2);
    for (const a of actions) {
      expect(validateAction(npc, a, liveState()).ok).toBe(true);
    }
  });
});
