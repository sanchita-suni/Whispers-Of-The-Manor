# Whispers of the Manor
Devvit Web app (Reddit) + Phaser 3. TypeScript. Social deduction game.

## Architecture
- `src/client/` — Phaser game, imports from `@devvit/web/client`
- `src/server/` — serverless endpoints, imports from `@devvit/web/server` (Redis, Reddit API, Scheduler)
- `src/shared/` — types shared by both. ALL game types live here.

## Rules
- NEVER trust the client for game state. Client sends intent; server decides.
- All state in Redis, keyed by postId. One post = one match.
- Verify every Devvit API against the Devvit MCP docs before using it. Do not guess signatures.
- No new dependencies without asking. Phaser + Devvit only.
- Cycle length is a constant CYCLE_MS, default 15 min. Never hardcode 15 anywhere else.

## Non-negotiables
- The lie mechanic: server stores true room; player's public comment states claimed room. Both persisted.
- Game must be legible to a solo player who has never seen it (seeded NPC testimony).