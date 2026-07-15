/**
 * Builds the per-caller view of the game. PURE — no Redis, no Devvit — so the
 * no-leak guarantees are unit-testable assertions, not hopes.
 *
 * THE RULE: another player's `role` and `trueRoom` never leave the server while
 * the game is live. They appear exactly once, in `reveal`, and `reveal` is
 * populated only when phase === 'ENDED'. The lie mechanic is worthless the
 * moment this function slips.
 */

import type {
  PrivateSelf,
  RedactedPlayer,
  RedactedState,
  Reveal,
} from '../../shared/api';
import { isNpcId } from '../../shared/constants';
import type { Action, GameState, Player, Report, Role, Vote } from '../../shared/types';
import { tallyVotes } from './validation';

export interface RedactionInput {
  state: GameState;
  players: readonly Player[];
  /** This cycle's votes (public only as a tally). */
  votes: readonly Vote[];
  /** Dawn narrations so far, oldest first. */
  narrations: readonly string[];
  /** The caller, or null when they have not joined. */
  viewerId: string | null;
  /** The viewer's own clue trail (already filtered to them by the caller). */
  viewerClues: readonly string[];
  /** The viewer's own actions this cycle (already filtered to them). */
  viewerActions: readonly Action[];
  /** Whether the viewer has filed this cycle's report. */
  viewerHasReported: boolean;
  /** Full ledger — only ever surfaced inside `reveal` when the game has ENDED. */
  ledger: readonly Report[];
}

export function buildRedactedState(input: RedactionInput): RedactedState {
  const { state, players, votes, viewerId } = input;

  const publicPlayers: RedactedPlayer[] = players.map((p) => ({
    userId: p.userId,
    username: p.username,
    alive: p.alive,
    isNpc: isNpcId(p.userId),
  }));

  const voteTally: Record<string, number> = {};
  for (const [targetId, count] of tallyVotes(votes)) {
    voteTally[targetId] = count;
  }

  const redacted: RedactedState = {
    postId: state.postId,
    phase: state.phase,
    cycle: state.cycle,
    maxCycles: state.maxCycles,
    phaseEndsAt: state.phaseEndsAt,
    players: publicPlayers,
    voteTally,
    narrations: [...input.narrations],
  };

  const viewer = viewerId ? players.find((p) => p.userId === viewerId) : undefined;
  if (viewer) {
    const self: PrivateSelf = {
      userId: viewer.userId,
      username: viewer.username,
      role: viewer.role,
      alive: viewer.alive,
      apRemaining: viewer.apRemaining,
      hasStruck: viewer.hasStruck,
      clues: [...input.viewerClues],
      roomsVisitedThisCycle: input.viewerActions
        .filter((a) => a.userId === viewer.userId) // belt and braces: never echo others' rooms
        .map((a) => a.trueRoom),
      hasReportedThisCycle: input.viewerHasReported,
    };
    const ownVote = votes.find((v) => v.voterId === viewer.userId);
    if (ownVote) self.votedFor = ownVote.targetId;
    redacted.me = self;
  }

  if (state.phase === 'ENDED' && state.winner) {
    const roles: Record<string, Role> = {};
    for (const p of players) roles[p.userId] = p.role;
    const reveal: Reveal = {
      winner: state.winner,
      roles,
      ledger: [...input.ledger],
    };
    redacted.reveal = reveal;
  }

  return redacted;
}
