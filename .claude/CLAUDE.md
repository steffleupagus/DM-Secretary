# DM Secretary: notes for Claude Code sessions

A Discord bot (discord.js 14, Node 22, CommonJS, Mongoose) for an RP server. It processes duels, scenes and tables
into exp/RPP awards that DMs approve.

## Current effort: shared approval & reward pipeline

- **Plan:** `plan_approvalPipeline.md` (merged v2.17, 2026-12-12). It is the authoritative plan. The other
  `plan_*.md` files cover unrelated work.
- **Branch:** `_dev_approvalUtils`. The reverted commits `8bf032e`, `d8c63ba`, `80ba3b2` / `29217b5` were an
  earlier attempt at `utilities/awards/`. Read them for ideas (`git show <sha>`), but don't revive them wholesale.
- **Order (§14.2):** duels, then scenes, then tables, each live before the next starts. Work towards one merge point at a
  time, and don't build a later one's stages early. Stages are named after their merge point, in build order (D1a, D1b, …);
  plan §18 maps the old names (3a, 2h-1, …) found in commits.
- **Status:** stages 0a-2b are done: tests pass on Replit and the DEV run of 2b passed. Current merge point: **D1, duels in
  shadow**: D1a, D1b and D1c are built and tested. Next: the merge to `main` (§14.2), once approve → undo → approve has passed in DEV with the flag `on`. Copy (old 2k) is on hold: don't build it until the owner says so.
- **Merging:** each stage (`1a`, `D1a`, …) is one PR into `_dev_approvalUtils`. `main` gets code only at the §14.2 merge
  points, when the live bot is about to use it, with the test tools removed first. Follow the size rules in §14.1 (one
  concern, ≤ ~400 changed lines, ≤ ~6 non-test files, deletions in their own PR) and the dependencies in §14.3.
- **Decisions:** §16 was settled with the owner on 2026-12-10 to 12 (29 and 30, no duel mult override, no trace or Calcs steps in the JSON, are the latest); follow them,
  don't reopen them. Still open: §16.11 (table gold/loot values) and §16.19 (loot rounding); both block only stage T2b.
- **Embeds only (§16.22):** no components v2 in any stage. The final stage, Ze, only writes and reviews a separate v2
  plan; do not carry it out.
- **Key decisions:** the daily cap is a per-type **mult** budget that scales exp, gold and loot together, and the
  overflow mult is paid as RPP (1000 × mult). The cap day is the day the session is **closed** (not approved), and
  the reset is the host's local midnight. `rewardLedger` keeps one record per character holding the last 7 close
  days; older days are pruned at the reset. In scenes and tables, NPC and Level 20 entries stay pending (uncharged,
  unpaid) until a choice: NPC → assign or take RPP; Level 20 → keep, assign or take RPP. Duel L20s earn normally.
  Undecided entries on approved awards auto-convert to RPP at close day + 7 and are then locked (no ping;
  the deadline shows on the XP log post); pending entries are `LEDGER.PENDING` (-1) ledger contributions.
  Reassignment (scene/table only, targets level 3–20) moves the whole award, recalculated at the recipient's level;
  after approval it applies immediately with no DM confirmation; a player gets one choice per entry, and staff can
  reset that. Duel preset buttons are gone (`edit:outcome` +
  `override` instead), and rejected awards can be reopened. There is no legacy reader: DMs clear old pending messages before each cutover.
- **Reward kinds:** duel = xp + gold + RPP; table = xp + gold + loot points + RPP; scene = xp + RPP (plan §8.4).
  The bot pays only RPP (unb-api). Players record gold and loot themselves with `!coins` / `!loot`, but the ledger
  still records them. Duel gold maths is in the REPLIT false start (`_calculateGold`, `goldPerLevel`). No
  table gold/loot formula exists anywhere yet.
- **Tooling:** this Windows machine has no `node` or `python` on PATH (the bot runs on Replit), so `npm test` /
  `npm run smoke` can't run locally. Edit files directly and ask the owner to run the checks on Replit.
- **Stage discipline:** one stage per PR. No unrelated file edits in a stage (that was failure F10). Keep
  `utilities/awards/*` files under ~400 lines.

## Reference material (read-only)

- `C:\Users\jfree\Desktop\False Starts\` holds four failed attempts at the duel approval refactor. The newest is
  `[[[REPLIT]]] DM-Secretary-DEV` (≈ `DM-Secretary-DEV (Duel Refactor - Committed)`). Useful files there:
  `utilities/funcsDuel.js` (teams, outcome, pool and gold maths, edit/undo), `utilities/constants.js` (warning
  catalog), `utilities/funcsScene.updated.js`, `data/test/*` fixtures.
- **Never read or copy anything in any `content/` folder** (False Starts or here). It is off-limits.
- Diff these folders against this repo with `diff -rqw --strip-trailing-cr`, because line endings differ (CRLF).

## Running and checking

- `npm run smoke`: loads every module and checks every literal `config.x.y` key exists. It runs before `npm start`.
  Add new config keys to **both** `config/_config.json` and `config/dev_config.json`.
- `npm test`: `node --test` (tests live in `test/golden/` and `test/awards/`). Keep pure logic Discord-free so it can be tested.
- Config is chosen by `process.env.mod` (`""` → `_config.json`, `"dev"` → `dev_config.json`). `config.DEV`
  switches debug channels and the `dev`-suffixed command names (`scenedev`, …), with aliases `scene` / `duel`.
- Don't run the bot or deploy commands unless asked. Both talk to the live Discord server.

## Code map (award-related)

- Commands: `handlers/commands/cmd_EndDuel.js` (`/duel`), `cmd_EndScene.js` (`/scene`), `cmd_Table.js`,
  `menuConclude.js` (context menu), `menuEndSceneAuto.js`.
- Logic: `utilities/funcsDuel.js`, `funcsScene.js`, `funcsTable.js`, `roleplayUtils.js` (broken: undefined
  names), `expUtils.js` (caps, RP multiplier, `updateDailyExp`), `messageUtils.js` (`getRoleplayData`,
  `getAllRoleplayData`), `channelUtils.js` (duel pairs; `getPairedRPChannel` doesn't exist yet, and the plan stubs
  it), `promptUtils.js`, `mutexUtils.js`, `EmbedPaginator.js`.
- Events: `handlers/events/threadUpdate.js` (archive → auto-close), `interactionCreate.js` (routing).
- DB: `database/dailyExpSchema.js` (current cap store), `tableSchema.js`, `chanMetaSchema.js`, `levelSchema.js`.
- RPP is paid through `unb-api` (`unbClient.editUserBalance(guild, user, {cash})`).

## Conventions and gotchas

- **Structured constants:** group them (`CAP.DUEL.EXP`, `SHARE.VICTOR`, `RPP.PER_MULT`), not flat `SNAKE_CASE`.
- **Interaction routing:** the customId prefix before the first `.` must be a command name (`scene.approve` →
  `scene` command's `button()`). Commands need `data.name` to load. The plan keeps this and adds
  `:<channelId>-<messageId>` pointers for buttons that aren't on the DM approval message.
- The code style is tabs, `///` doc comments and Allman braces in older files. Match the surrounding file.
- **Comments are required and must stay current.** The owner reads the code through its comments. In new and
  changed code (`utilities/awards/*` and its tests above all):
  - Every function, constant group and exported object gets a `///` doc comment saying what it does and why.
  - Every non-obvious block gets a `//` line saying what it does, and why when the reason isn't plain (DST,
    retries, idempotency, `??` vs `||`, sentinels like `LEDGER.PENDING`).
  - Every test step (setup, action, each group of assertions) gets a `//` line saying what it checks and why.
  - When code changes, update or remove the comments it makes wrong, in the same edit. A stale comment counts as
    a bug. This includes stage references (e.g. "replaced in 1b") once that stage has landed.
  - Explain intent and reasoning. Don't restate the code (`// add 1`), and don't narrate the change history.
- `Mutex.unlock(ch, err)` *throws* `err`. New code should lock/unlock only in `try/finally`.
- Avoid side effects in render functions. The current scene code applies caps and pays RPP while building
  embeds, which is a known bug the plan fixes.
- Timestamps: current code mixes ms and luxon seconds. New code uses ms only, with one day-boundary helper.
