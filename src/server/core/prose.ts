/**
 * All the words. Pure string builders — no Redis, no Devvit — so the voice of
 * the manor is testable and consistent. Dawn narration, the opening seed
 * comments, NPC report comments, and the final Ledger of Lies table.
 */

import { isNpcId } from '../../shared/constants';
import { isLie } from './validation';
import type { Player, Report, Role, Room } from '../../shared/types';

const roomName = (room: Room): string => room.charAt(0) + room.slice(1).toLowerCase();

const WEATHER = [
  'Rain lashed the east windows through the night.',
  'Fog pressed against the glass like a held breath.',
  'The wind worried the shutters until the small hours.',
  'Thunder rolled somewhere beyond the orchard.',
  'A hard frost silvered the lawns before midnight.',
  'The candles guttered in draughts no door could explain.',
];

/** Deterministic pick so a re-render of the same dawn reads the same. */
const weatherFor = (cycle: number): string => WEATHER[cycle % WEATHER.length]!;

/** The dawn comment: what the whole subreddit reads when a cycle resolves. */
export function dawnNarration(options: {
  cycle: number;
  eliminated?: Player;
  eliminatedRoom?: Room;
  banished?: Player;
  winner?: Role;
}): string {
  const { cycle, eliminated, eliminatedRoom, banished, winner } = options;
  const lines: string[] = [`**Dawn, Cycle ${cycle}.** ${weatherFor(cycle)}`];

  if (eliminated) {
    lines.push(
      eliminatedRoom
        ? `At first light, ${eliminated.username} was found in the ${roomName(eliminatedRoom)} — quite beyond the help of any physician.`
        : `At first light, ${eliminated.username} was found cold, though no one could say quite where the night had taken them.`
    );
  } else {
    lines.push('The household woke unharmed, though nobody would call it rest.');
  }

  if (banished) {
    lines.push(
      `By the household's vote, ${banished.username} was turned out of the manor, their trunk left at the gate.`
    );
  } else {
    lines.push('The vote splintered into whispers, and no one was turned out.');
  }

  if (winner === 'SABOTEUR') {
    lines.push(
      '*The solicitor closed his ledger. With the Heiress gone, the estate passes into shadow. The Saboteur has won the manor.*'
    );
  } else if (winner === 'HOUSEHOLD') {
    lines.push(
      '*The truth stood in the morning light, and the household stood with it. The manor is safe.*'
    );
  } else {
    lines.push('*The manor keeps its counsel. Study the testimony below — someone is lying.*');
  }

  return lines.join('\n\n');
}

/** The three comments that seed a fresh post so the thread is never empty. */
export function seedComments(): string[] {
  return [
    // 1. The coroner's report — establishes the premise.
    `**From the Coroner's Report.** Lord Halloway was found at the foot of the great stair, and it is the opinion of this office that he did not fall unaided. The household is confined to the manor until the matter is settled. Someone within these walls arranged it; the estate now hangs on the survival of the Heiress.`,
    // 2. The solicitor's note — explains the stakes and the vote.
    `**A note from Pettifer & Vane, Solicitors.** Should the Heiress survive six cycles, the estate passes to her and the matter is closed. The household may, by vote at each dawn, turn one resident out of the manor. Choose carefully: testimony below is given freely, and freely falsified. The manor's own record — kept by no living hand — will be published when this is over.`,
    // 3. One staff testimony — models what a report looks like.
    `**Mrs. Ashgrove, the housekeeper, states:** "I kept to the Kitchen the whole of the first evening, whatever anyone tells you. I heard footsteps by the Parlor that had no business being so quiet. That is all I will say."`,
  ];
}

/** The public comment posted (as the player) when they file a report. */
export function reportComment(options: {
  username: string;
  claimedRoom: Room;
  cycle: number;
  message?: string;
  isNpc: boolean;
}): string {
  const { username, claimedRoom, cycle, message, isNpc } = options;
  const crest = isNpc ? '⚜️ ' : '';
  const attribution = isNpc ? `${crest}*${username}, of the household staff, states:*` : `**${username} states:**`;
  const claim = `"I spent Cycle ${cycle} in the ${roomName(claimedRoom)}."`;
  const flourish = message?.trim() ? ` "${message.trim()}"` : '';
  return `${attribution} ${claim}${flourish}`;
}

/**
 * Characterful NPC testimony for the dawn comment. Each staff member has a
 * voice — an alibi in their own words, and sometimes a suspicion cast at
 * another resident (including the human player). This is what makes a solo
 * game's thread read like a room full of suspects rather than a form: the
 * staff hedge, deflect, and point fingers, and the Ledger later shows which of
 * them lied. The claim itself still comes from `claimedRoom`, so a lying NPC
 * lies here in full voice.
 */
const NPC_VOICE: Record<
  string,
  { alibi: (room: string) => string; accuse: (who: string) => string }
> = {
  npc_ashgrove: {
    alibi: (r) => `I kept to the ${r}, at my duties, as any respectable house demands.`,
    accuse: (w) => `And I shall say it plainly: ${w} has the look of one with something to bury.`,
  },
  npc_bartholomew: {
    alibi: (r) => `I attended the ${r} the whole night through, and I keep my own counsel.`,
    accuse: (w) => `Though were I pressed, I would not care to vouch for ${w}.`,
  },
  npc_cook: {
    alibi: (r) => `The ${r}, where else? A cook cooks. Ask someone who wasn't where they ought.`,
    accuse: (w) => `But ${w} came through smelling of the cold outdoors. Make of that what you will.`,
  },
  npc_gardener: {
    alibi: (r) => `The ${r}. Quiet enough, for once.`,
    accuse: (w) => `I'd keep an eye on ${w}, mind. The hedges hear everything.`,
  },
};

const DEFAULT_VOICE = {
  alibi: (r: string) => `I was in the ${r}, and nowhere else.`,
  accuse: (w: string) => `Ask ${w} where they truly were.`,
};

export function npcTestimony(options: {
  userId: string;
  username: string;
  claimedRoom: Room;
  suspects: readonly string[];
  rng?: () => number;
}): string {
  const { userId, username, claimedRoom, suspects } = options;
  const rng = options.rng ?? Math.random;
  const voice = NPC_VOICE[userId] ?? DEFAULT_VOICE;

  let line = voice.alibi(roomName(claimedRoom));
  if (suspects.length > 0 && rng() < 0.55) {
    const who = suspects[Math.floor(rng() * suspects.length)]!;
    line += ` ${voice.accuse(who)}`;
  }
  return `⚜️ **${username}:** "${line}"`;
}

/**
 * The reveal: every Report ever filed, rendered as a markdown table with each
 * row stamped TRUTH or LIE. Posted as the final comment when the game ends.
 */
export function ledgerOfLies(
  reports: readonly Report[],
  usernames: Readonly<Record<string, string>>
): string {
  const header = [
    '## The Ledger of Lies',
    '',
    'The manor kept its own record. Every claim, and where each claimant truly went:',
    '',
    '| Cycle | Player | Claimed | Actually | Verdict |',
    '|------:|--------|---------|----------|---------|',
  ];
  const rows = reports.map((r) => {
    const name = (usernames[r.userId] ?? r.userId) + (isNpcId(r.userId) ? ' ⚜️' : '');
    const verdict = isLie(r) ? '**LIE**' : 'TRUTH';
    return `| ${r.cycle} | ${name} | ${roomName(r.claimedRoom)} | ${roomName(r.trueRoom)} | ${verdict} |`;
  });
  const footer =
    reports.length === 0
      ? ['', '*No testimony was ever filed. The manor finds that suspicious in itself.*']
      : [];
  return [...header, ...rows, ...footer].join('\n');
}
