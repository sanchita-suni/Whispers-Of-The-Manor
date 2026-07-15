# Whispers of the Manor

A social-deduction game that lives inside a Reddit post. Someone in the house
killed Lord Halloway and means to finish the Heiress; the household must find
the Saboteur before they do. The twist: **your public testimony is a Reddit
comment, and you may lie in it** — but the manor keeps a ledger, and when the
game ends, every lie is published.

## How to play (five lines)

1. **Join the household** on the game post. You are dealt a secret role: Heiress, Saboteur, or Household.
2. **Each night**, spend two candles: SEARCH a room for a clue, WATCH a room to count its visitors, or — Saboteur only, once per game — STRIKE.
3. **Testify** in the comments about where you were. Truthfully or not: the household reads your claim, only the manor knows the truth.
4. **Each dawn**, the night resolves and the household votes to banish one resident. Ties spare everyone.
5. Household wins by banishing the Saboteur or keeping the Heiress alive six cycles; the Saboteur wins by striking her down. At the end, the **Ledger of Lies** stamps every claim TRUTH or LIE.

Playing alone? The manor staff (clearly crested ⚜️ NPCs) fill the table, act
each night, testify — and sometimes lie.

## Architecture

Devvit Web app: Phaser client in a webview, serverless Hono endpoints, Redis
for all state. **The client is never trusted** — it sends intent
(`/api/action`, `/api/report`, `/api/vote`); the server's engine rules on it.

```
src/
  shared/        types, constants, api contract, and engine.ts —
                 the PURE rules engine (role deal, action validation,
                 clue generation, night resolution, win check). No I/O.
  server/
    core/        state.ts (Redis repository), redact.ts (per-viewer view),
                 validation.ts (parsers + structural invariants),
                 prose.ts (narration/comments), config.ts (mod settings)
    routes/      game.ts (/api/*), scheduler.ts (cycle-tick), menu, triggers
  client/        Phaser scenes: Boot (title card), Manor (the floor plan),
                 End (the reveal). Procedural art only; polls /api/state.
```

The loop: the game opens on **NIGHT** (act + testify). A scheduler tick at
each deadline flips DAY (deliberate + vote) and NIGHT, and each dawn resolves
the previous night: strike → vote tally → win check. Every dawn posts a
narration comment; the ending posts the full Ledger of Lies as a markdown
table. Idempotency locks (`hSetNX` per phase+cycle) make double-fired ticks
harmless, and any `/api/state` read that notices a missed deadline re-arms the
scheduler chain.

Testimony comments are posted **as the player** (`runAs: 'USER'`, declared via
`permissions.reddit.asUser: ["SUBMIT_COMMENT"]`); narration, staff testimony,
and the Ledger are posted by the app account.

## Redis schema (all keys per-post: one post = one match)

| Key | Shape | Purpose |
|---|---|---|
| `manor:{postId}:state` | JSON string | GameState; frozen at ENDED |
| `manor:{postId}:players` | hash `userId → Player` | roster; rows mutate, never vanish |
| `manor:{postId}:actions:{cycle}` | hash `userId:slot → Action` | ≤2 slots/player/cycle, structural AP cap |
| `manor:{postId}:reports` | hash `cycle:userId → Report` | **the Ledger of Lies**; field = 1 report/player/cycle rate limit |
| `manor:{postId}:votes:{cycle}` | hash `voterId → targetId` | re-vote overwrites; double-vote impossible |
| `manor:{postId}:clues` | hash `userId:cycle:slot → text` | private clue trails |
| `manor:{postId}:locks` | hash `kind:cycle → timestamp` | scheduler idempotency + audit |
| `manor:{postId}:narration` | hash `cycle → prose` | public dawn stories |
| `manor:lastFinishedMatch` | JSON string | install-scoped snapshot for "Spectate the last match" |

Every value read back is re-validated; a corrupt key throws a named
`StateError` at the boundary instead of corrupting a live game.

## Install & run

```bash
npm install
npm run login      # authenticate the Devvit CLI
npm run dev        # devvit playtest — live-reloads into your test subreddit
npm run deploy     # type-check + lint + devvit upload
npm run launch     # deploy + publish for review
```

Then, in a subreddit where the app is installed: **subreddit menu → "Open the
Manor"** creates a game post (three seeded comments included, so the thread is
never empty). The first join deals roles and starts Night 1.

**Mod setting** (Install Settings → Whispers of the Manor): `Cycle length
(minutes)` — presets worth knowing: `15` for a demo pace, `1440` for a 24-hour
community campaign. Unset uses the app default (15).

## Tests

```bash
npm test           # engine, validation, redaction, and the adversarial suite
```

The suite that matters most: `redact.test.ts` asserts — by serializing the
whole `/api/state` payload — that another player's role or true room cannot
appear in it while the game is live.
