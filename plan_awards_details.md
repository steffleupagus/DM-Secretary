# Award details: how everything is meant to work

**Updated:** 2027-01-01 · **Goes with:** `plan_awards.md`

This is the reference for `plan_awards.md`. That file says **what is built next**. This one says **how each feature works**, in
full, so nothing agreed earlier is lost. You don't need to read it from start to finish: look up the piece you are working
on in [§14](#14-the-pieces-in-detail), which points to the sections it needs.

It carries over the old `plan_approvalPipeline.md` (v2.21). Section and decision numbers are unchanged, so "§8.3" or "decision 20"
means the same in both. Only the old stages and merges are replaced, by the pieces in `plan_awards.md`.

- **If the two disagree,** `plan_awards.md` decides the order, size and merging, and this file decides how a feature behaves.
- **File names** are those on the parts shelf (`_dev_approvalUtils`). Most aren't on `main` yet.
- **"Pipeline"** means the shared new award code. **"mult"** is a share of a character's own limit: 1 is the full limit.
- When a piece is built, or a decision changes, update this file in the same pull request.

## 1. Goal

One pipeline that any reward type plugs into: **trigger → gather → identify → validate → calculate → confirm → DM
approval → reward → log → undo**. Duel, Scene and Table each supply a small *type definition*. Everything else is
shared: running stages, locking, issues, rendering, persistence, daily caps, RPP payouts, approval buttons, paired
channels and the audit trail.

Success criteria
- Adding Table takes about 150–250 lines in `types/table.js`, plus wiring the trigger. Later types (quests and so
  on) work the same way.
- Every award can be inspected after the fact: what was calculated, what a DM changed, what was applied and paid,
  who did it, and how the session was closed.
- Approve and undo are idempotent and survive a bot restart. Double clicks never double-count a daily cap or
  double-pay RPP.
- **The DM approval message is the single source of truth.** Its `award.json` attachment holds the complete
  award and is replaced on every change. The embed is only a view built from that JSON. Nothing reads state back
  out of embed text or URLs.
- No file in `utilities/awards/` goes over ~400 lines.

## 2. Requirements (owner brief, 2026-12-10)

| # | Requirement | Covered in |
|---|---|---|
| R1 | Keep state in a JSON file attachment that is created, read, updated and deleted, not in JSON-encoded URLs | §6 |
| R2 | When a duel, scene or table thread is archived, make automatic decisions and post to the DMs for approval with an "auto-closed" warning. No player confirmation | §10 |
| R3 | **On hold since 2026-12-14 (§16.35).** For all three types, anything past the daily cap is paid as RPP: `1000 × mult`, where mult is the excess multiplier. The cap is a mult budget that limits exp, gold and loot together (§16.12) | §8.2 |
| R4 | Level 20 entries wait for the player's choice, like NPC entries: keep the exp, assign it to another of the player's characters (level 3–20), or take RPP (every reward kind is recalculated at the target's level; scenes and tables only) | §8.3 |
| R5 | Scene and Table get an issue list for DMs like the duel's. It includes "auto-closed by archive" and "closed manually by someone who was not involved" | §11 |
| R6 | Paired RP channels or threads come from `ChanUtils.getPairedRPChannel`. `/scene` or `/table` in one runs in all of them. The rewards are in one exp log post, as for any scene (123) | §12 |
| R7 | Rewards include **gold for duels** and **gold and loot points for tables** (as well as exp and RPP) | §8.4 |
| NF | Modular, debuggable, maintainable, reusable; Scene and Table need only small edits | §4, §15 |

---

## 3. Background

### 3.1 Current bot (`DM Secretary - Current`)

As it was before Duel 1. `main` has no smoke test (`scripts/smoke.js`), and `npm test` isn't set up there.

| Area | File | State |
|---|---|---|
| Duel | `utilities/funcsDuel.js` (997 lines) | Old 1v1 flow. State is JSON in a URL (`tinyurl.com/tjson?input=`) in a "Data" field. Buttons: Approve / Reject / 👑 / ⏸️ / 💀 / 🔀. Not auto-closed on archive. |
| Scene | `utilities/funcsScene.js` (1411 lines) | One data URL per character, with a "short encode" hack that truncates `daily`. **The cap is applied and NPC RPP is paid inside `generatePlayerXPField`, a render function.** `handleUndoExp` is commented out, so Undo never reverts the cap or the RPP. |
| Scene auto-close | `autoCloseScene` + `handlers/events/threadUpdate.js` | Production only. Skips owned channels. Re-archives after posting. |
| Table | `funcsTable.js` + `cmd_Table.js` | `awardTable` gathers RP and stops; there is no DM post. About 1000 lines of commented-out copy of the scene code. |
| RP identify | `utilities/roleplayUtils.js` | Half-extracted copy of the scene code. `SKIP`, `NPC`, `MIN_RP_THRESHOLD`, `MATCH_THRESHOLD`, `Debug`, `ERROR_CMD_CANCELED`, `constructLevelQuery` and `assignUnknownUser` are undefined, so **table awarding throws today**. |
| Exp math | `utilities/expUtils.js` | Caps, `calculateHybridRPMult`, `updateDailyExp`. |
| Cap store | `database/dailyExpSchema.js` | `{name,user,type,exp,cap,reset}`, a single cumulative number. Reset uses host-local `setHours(24)`. |
| Channels | `utilities/channelUtils.js` | Duel pairs come from config. So do paired RP channels, with `getPairedRPChannel` (Scene 11). |
| Routing | `handlers/events/interactionCreate.js` | A customId prefix before `.` is a command name. Commands need `data.name` (loader in `bot.js`). |
| Tests | `scripts/smoke.js`, `npm test` = `node --test` | Smoke test only. |

### 3.2 What the false starts tried

All four `False Starts/*` folders hold one design at different points: `Duel Refactor - Committed` ≈ `[[[REPLIT]]]`
(the latest), and `_dev_approval-backup` / `_back_approval` are older snapshots. The reverted `Stage 0–2` commits
on this branch (`8bf032e`, `d8c63ba`, `80ba3b2`) were a further attempt at `utilities/awards/`. The false starts:

1. Split `processDuel` into **named stages** (`STEP.*`), traced by `Log.TRACE` with DEV step buttons.
2. Used **one error harness**: `Error(msg, {cause:data})`, logged to `config.debug.duel`, with the UI restored by
   `_handleComponentError`.
3. Generalised duels to **teams and multi-party** fights (`_groupParticipants`, partial victory) and added **gold**.
4. Split each character's exp into `xpAmt` (calculated), `xpSet` (DM override), `xpMod` (applied) and `xpCum`
   (daily total).
5. Kept **warnings as keyed data** (`ERROR.NO_LEVEL` …) and rendered them as `⚠️ Warning:` fields on an orange
   embed.
6. Gave DMs **Approve / Reject / Comment / Calcs / Edit (teams, outcome, raw) / Undo**, and posted a diff to debug.
7. Extracted `approvalUtils.js` + `constants.js` so Scene could reuse them (`funcsScene.updated.js`).

### 3.3 Why they failed (avoid all of these)

| # | Failure | Evidence |
|---|---|---|
| F1 | **Too much changed in one pass.** The parser, teams, gold, outcome, approval UI, edit tools and debug harness were all rewritten together. | `funcsDuel.js` 997 → ~1990 lines |
| F2 | **Shared code was extracted after the fact,** so it never worked on its own. | `approvalUtils.js` uses undefined `STEP`, `CONTACT`, `users`, `fields`, `duelData`, `DUELTITLE`, `BR`, `DM_PING`, `DEBUGFILE`, `dmPingChannel`, `SCENE_EMBED_TITLE`; `_charToString` is empty |
| F3 | **No shared data model.** In Scene `xp` is a *multiplier*; in Duel `xpAmt` is an *amount*. | `generatePlayerXPField` vs `_calculateExp` |
| F4 | **Embed text used as the database:** tinyurl JSON split across fields and scraped back with regex. It hits the 1024-character field limit and breaks when wording changes. | `_getEncodedData`, `retrieveData`, `generateDMEmbed` |
| F5 | **Rewards can't be reversed.** The cap store keeps one cumulative number, so undo has to guess. Scene undo never reverts it. | `dailyExpSchema`, `handleUndo` |
| F6 | **Mixed time units.** Luxon seconds and JS ms both write the same `dailyExp` records. | `applyDailyExp` vs `updateDailyExp` |
| F7 | **Latent reference bugs.** | Exports undefined `editDuel`; `rejectDuel` uses undefined `duelData`; implicit globals `response`, `duelDiff`, `customId=`, `type`, `capExp`, `xpSet`, `user`; `-data?.xpMod ?? x` is `NaN` |
| F8 | **Two live pipelines.** `testmode` falls back to `OLD_processScene`, and `_closeSceneInternal` stops partway. | `funcsScene.updated.js:1446–1691` |
| F9 | **Debug code and side effects tangled into business logic.** The `DEBUG` const is file-local, TRACE edits the interaction, `Mutex.unlock(…, err)` throws, and caps and payouts happen during render. | throughout |
| F10 | **Unrelated files changed alongside the work** (configs, schemas, other commands), so nothing could merge on its own. | folder diffs |
| F11 | **Discord objects passed into pure maths,** so nothing could be unit tested. | `processCharData(interaction, …)` |

### 3.4 Worth keeping

- The stage list and TRACE, rebuilt inside the runner.
- `Error` + `cause` → one reporter that logs to `config.debug[type]` and restores the UI.
- The warning catalog shape (`name` / `value(data)` / verbose `msg`), orange embed, verbose for players and terse for DMs.
- `Prompt.collectComponents`, `UPDATED_confirmDialog`, `MsgUtils.getMessageFromURL` / `reactToMessageURL` (all already in current).
- The calc / override / applied split (formalised in §5).
- Scene's reject reason menu (Explain / None / Silent / Cancel), Duel's comment modal, Duel's diff-to-debug.
- `_shouldSkipAutoClose` (owned channels) and `_initSceneData`.
- The gold maths in `_calculateGold` (`goldPerLevel` table + pool split; see §8.4) and the team
  maths in `_calculateExp` (Duels 18-21).
- Fixtures: `data/duelData.json`, `data/sceneData.json`, and `data/test/*` from the false starts.

---

### 3.5 The false starts' duel posts, feature by feature

Every feature they tried for confirming and approving a duel, and where it is now. Read from `utilities/funcsDuel.js`,
`approvalUtils.js` and `constants.js` in all four folders. They hold the same design; the differences are only in how finished it is.

**While the duel is closed (players)**

| Feature | Now |
|---|---|
| Winner picked from a select menu, with level and HP left | Duel 3 |
| More than one winner in that menu | Duel 21 |
| "Default" button: accept whoever still has HP | Not needed: one character standing is never asked about. If more are standing, it can't pick one |
| "Draw" button | Dropped (§16.16). It made everyone a loser, at 25% each |
| "Abort" button (staff): end the duel with no award, and reset the channels | Duel 3, as a menu option for anyone who may answer |
| Team editor: move a character, Solo, Reset, Accept, Cancel | Duel 21 |
| Teams, team size ("2 v 1") and who defeated whom | Duel 19 |
| HP left for each character | Duel 4 |
| Warnings in full, with what to do | Duel 4 |
| 👍 from every player, 👎 from any one, yes after 30 seconds, a count on the buttons, staff can decide | Live today; kept |
| What to do if a level is wrong, after 👎 | Live today; kept |
| Refusals that list the characters and players found | Partly live today; the rest in Duel 4 |
| Progress text while the bot works | Duel 4 |
| Everything private when closed from the message menu, questions included | Duel 2 |
| `/duel auto` ("Auto-select all options") | Never finished. Duel 17 closes duels without asking, when the thread is archived |
| Summary with a link to the approval post; transcript; scene break; Start New Duel button | Live today; kept |

**On the approval post (DMs)**

| Feature | Now |
|---|---|
| One field per character with result, level and exp | Live today |
| HP left, number of rounds | Duel 14 |
| Gold | Duel 22 |
| Team, who defeated whom, "(2 v 1)" in the title | Duel 19 |
| Orange post with a field per warning | Duel 14 |
| Links to the roleplay, duel and transcript | Live today |
| Data links, one per character and one for the duel | Replaced by `award.json` (Duel 5) |
| Time shown in each reader's own time zone | Duel 14 |
| Approve, Reject | Live today |
| Approve greyed out when there is nothing to award | Duel 14 |
| Comment: add, change or empty one note | Duel 9 |
| Calcs: show or hide the maths on the post | Duel 15, as a private view instead |
| Edit → Outcome | Duel 10 |
| Edit → Teams | Duel 21 |
| Edit → Raw (Builder): change, add or delete a character's data | Changing: not in duels (decision 59), and not in scenes (decision 90), which get Change Player. A level is corrected in Duel 12. Adding and deleting: Duel 25. Deleting is Skip there, so it can be brought back |
| Edit → Reset Edit (Builder): drop the amounts set by hand | Duel 11 (Clear all), for any DM |
| Edit → Copy, Daily Exp Reset (DEV) | Copy is on hold (§16.28). The reset is in `/expcap` (Duel 6) |
| Edit only for the DM role | Not copied: today whoever can see the approval channel can use its buttons |
| A second confirmation after an edit | Not copied: the edit is saved at once, and can be changed again before approving |
| What an edit changed, posted to the debug channel | Inspect (Duel 15) |
| Buttons greyed out while a click is handled; the post put back after an error | Duel 5 (§9) |
| Who decided, when, and a link to the exp log | Live today; kept |
| Undo: gives back the cap, deletes the log post, removes the reaction | Duel 7 |
| Reaction on the initiative post | Live today; kept. If it fails, that is only logged. An archived thread is opened first |
| Exp log: notes, how to record the reward, links | A note is live today. More notes: Duel 9. The rest: Duel 22 |
| Exp log: pings only players who got something | Duel 22 |
| Exp log: when the daily cap resets | Duel 6 |

---

## 4. Target architecture

This is the shape the code grows towards, and the shape it has on the parts shelf. A piece adds only the files and fields it
needs. `main` may use simpler names or fewer files where that is enough.

```
utilities/awards/
  index.js          public surface: close(type, ctx), handleComponent(interaction), registerType(def)
  constants.js      structured constants (CAP, MULT, SHARE, RPP, ROUND, LEVEL, TIME, LIMIT, STAGE, TEXT, ISSUE)
  pipeline.js       stage runner: lock(s) → stages → trace → error harness → unlock (finally)
  errors.js         AwardError(code, {cause, cancel, userMessage}), wrap, describe
  report.js         report(ctx, err): one line to the user, full details + award.json to config.debug[type]
  record.js         Award/Participant factories, validate, clone, diff, getRewardBeforeCap(), migrate(schemaVersion)
  entry.js          reading one entry: placeFor (charged, pending or free), earnedMult, owed (pure; views, ledger and payouts use it)
  awardFile.js      award.json attachment CRUD + pointer helpers
  issues.js         add/group/render issue codes (catalog in constants ISSUE)
  time.js           getDayKey(ts) / getNextCapReset(ts) at midnight on the server clock (all timestamps ms, §16.7)
  rules/
    caps.js         unitCap(type, level), split(earnedMult, usedToday, dayMultCap) → {appliedMult, overflowMult, ratio, rpp}
    exp.js          expFromMult(type, level, mult), multFromExp(...)
    mult.js         hybrid(len, days, MULT.<TYPE>): per-type RP mult settings
    gold.js         duel gold (purse split) and table gp/lp from mult
    reassign.js     NPC / Level-20 reassignment maths (all kinds at the target's level)
  capTracker.js     apply / revert / preview / prune (per-character cap usage by close day)
  capRecordDB.js    Mongo reads and writes for the ledger (tests swap in an in-memory store)
  statusRecordDB.js Mongo reads and writes for rewardStatus, an action in progress (§7.1; tests swap in an in-memory store)
  payout.js         RPP via unb-api: pay / reverse, idempotent; only production pays, DEV logs
  resetJob.js       daily ledger clean-up at local midnight and at start-up (handlers/timers/awardReset.js)
  confirm.js        player confirmation stage (skipped when auto or no interaction)
  closingPrompts.js the only player prompts: asking through the interaction (Duel 2), (duel) winner (Duel 3); unknown user and character pick from Scene 1
  delivery.js       which channels messages go to and who they may ping: the live bot, DEV and dry runs
  render.js         participant field, issues, DM embed(s), player summary, log post(s); paginated
  dmMessage.js      the DM approval message as a whole: render's pages plus the buttons; closing and every action build it here
  format.js         how single things are written: links, times, names, headings, mults
  shadow.js         compares the old flow's result with the pipeline's while a type is in shadow (removed in Finish 1)
  layout.js         fitting text into embeds: clip, split lines into fields, paginate (pure)
  approval.js       DM actions: approve, reject, reopen, note, override, edit:<id>, assign (+ assignReset), calcs, undo, inspect, raw
  notes.js          the notes post, and the award's other messages: earlier pages, XP log posts (post, update, delete)
  approvalPrompts.js what the actions ask first: private menus and pop-ups (reject reason, note, override)
  edits.js          overrides: which amounts can change, typed amounts, recalculate (calculate + mult overrides on top)
  details.js        the two private views: Calcs breakdown and Inspect
  triggers.js       command / context menu / archive / table-close entry → sources (pairs) → close()
  participants/
    roleplay.js     shared identify for Scene/Table (fixed processRoleplayData + consolidateData)
  types/
    index.js        registry
    _echo.js        test type, only on the shelf
    duel/  index.js · parse.js (moved Avrae parser) · calc.js · (later) teams.js
    scene.js
    table.js
database/
  rewardLedgerSchema.js   one record per character (mult used per recent close day); old days pruned at the reset
  rewardStatusSchema.js   one record per approval post while an action runs on it (§7.1)
```

`cmd_EndDuel.js`, `cmd_EndScene.js`, `cmd_Table.js`, `menuConclude.js` and `threadUpdate.js` become thin. `execute`
calls `Awards.close('duel', ctx)`, and `button` / `select` send `<cmd>.<action>[:<pointer>]` to
`Awards.handleComponent`. Their own buttons (`duel.startDuel`) stay local. `interactionCreate` and the loader don't
change.

- **Buttons on the DM message** need no pointer, because `interaction.message` *is* the award.
- **Buttons on other messages** (xpLog posts, extra pages, per-player posts) carry a pointer to the DM message:
  `scene.assign:<channelId>-<messageId>` (~50 characters, under the 100-character limit). This replaces the
  "DM message id in the footer" trick.

Dependency direction (no cycles): `types/* → awards/{record,rules,render,constants,participants}` ·
`triggers → pipeline → errors, store, confirm, ledger (preview)` · `approval → store, ledger, payout, dmMessage, types registry` ·
`pipeline, approval → dmMessage → render → entry, format`. Views never require `capTracker.js` or `payout.js`.
Nothing in `awards/` requires a `funcs*.js` file. `loggerUtils` must not require `constants` or `promptUtils`.

### 4.1 Type definition interface

```js
// utilities/awards/types/<type>.js
module.exports = {
  type: 'scene',                         // ledger key + debug channel key
  command: 'scene',                      // command module that owns the buttons (customId prefix)
  display: { title, thumb, emoji },
  rewardKinds: ['xp', 'rpp'],            // duel: ['xp','gp','rpp'] · table: ['xp','gp','lp','rpp'] (§8.4)
  lockKeys: (ctx) => ctx.sources.map(s => s.channel.id),   // >1 for pairs

  // ── closing (each gets ctx; mutate ctx.award; throw AwardError to stop) ──
  resolveSource?(ctx, channel),   // called for the channel and each pair; a pair that throws becomes SOURCE.PAIR_MISSING.
                          // validate the channel; fatal if wrong place; owned-channel skip for auto
  sources?(ctx),          // default: [channel, ...await ChanUtils.getPairedRPChannel(channel)]
  gather(ctx),            // raw RP / initiative per source → ctx.raw
  identify(ctx),          // raw → participants; prompts via closingPrompts.js, or auto defaults (§10)
  validate(ctx),          // push issues (§11); throw only for fatal problems
  outcome?(ctx),          // duel: winners/teams; auto → detect or leave unresolved
  calculate(award),       // PURE: participant.mult + reward.<kind>.calc
  steps?(award),          // PURE: [{ label: value }] per participant, for the Calcs view; not saved (§16.30)
  calcSummary?(award),    // PURE: text above the Calcs steps (duel: the exp and gold pools)
  unitCap(level),         // per-level exp unit used for mult ↔ exp (§8)
  dayMultCap,             // daily cap in mult units: CAP.<TYPE>.DAY_MULT (§8.1)
  closeSource?(ctx),      // scene break / reset duel button / mark table awarded (per source)

  // ── approval side ──
  edits?: { [id]: { label, emoji, roles, run: async (ctx) => award } },  // duel outcome/teams, scene reassign
  reassignable?: (p) => boolean,          // scene/table: p.npc || p.level >= LEVEL.MAX; duel: () => false (§8.3)
  onApproved?(ctx), onReverted?(ctx),     // reactions etc. (RPP is handled by payout.js, not here)
  travelChannel?(award),                  // scene: id of the channel the Travel button leads to. Duels have no button (124)
  render?: { participantExtras(p, award), sourceLines(award), poolShare(p, award), extraComponents(ctx) },
};
```

`calculate` is **pure**: no Discord and no DB. Caps and overflow are applied by the ledger at approval time, so
the maths can be unit tested from fixtures.

### 4.2 Default closing stages

| Stage | Owner | Notes |
|---|---|---|
| `RESOLVE` | type | channel validation; record `closure` (§11.1) |
| `SOURCES` | pipeline/type | resolve paired channels (§12); missing pair → issue, not fatal |
| `LOCK` | pipeline | `Mutex.lock` every key, sorted to avoid deadlock; unlocked in `finally` |
| `GATHER` | type | per source |
| `IDENTIFY` | type | prompts, or auto defaults when `ctx.auto` |
| `VALIDATE` | type | issues; `ctx.force` (context menu / mod) downgrades fatals to warnings |
| `OUTCOME` | type (opt) | |
| `CALCULATE` | type | pure |
| `PREVIEW` | pipeline | `ledger.preview` → projected cap/overflow, shown to DMs as "projected" |
| `CONFIRM` | pipeline | `confirm.js`; skipped when `ctx.auto` or no interaction |
| `POST_DM` | pipeline | `status:'pending'`; DM embed + buttons, including Travel for scenes (not duels, 124) **with `award.json` in the same send**. The DM message id becomes the award id. Its text pings Helper and Staff (`<~&id>` instead of `<@&id>` in DEV and dry runs, so nobody is pinged). `ctx.dryRun` → ephemeral or debug channel |
| `POST_PLAYER` | pipeline | "pending review" summary in **every** source channel (who took part; no amounts, caps or pending choices) |
| `CLOSE` | type (opt) | per source; after an archive trigger, re-archive (and re-lock tables) |

- `POST_PLAYER` and `CLOSE` are **soft**: the award is already posted, so a failure there is reported to the debug
  channel and the run carries on.
- The runner also locks the DM message id from the moment it is posted until the final `store.write` (message
  ids). The DM actions lock the same id, so an early click can't be overwritten.

The runner records `{stage, ms, note}` in `ctx.trace`, for the dry run's reply and error reports. It isn't saved in the award (§16.30). Debugging is passed per run as
`options.debug = {step, stopAt, failAt}` (the options of `/awardecho`), not through config. There are **no `DEBUG` consts in
type files.**

---

## 5. Data model (`award.json`)

```js
{
  schemaVersion: 1,
  id: null,                 // = DM message id; set on the first write after POST_DM, never trusted over the real id
  type: 'duel'|'scene'|'table',
  status: 'pending'|'approved'|'rejected'|'void',   // an action in progress is in rewardStatus, not here (§7.1)
  loggedAt /* ms */, dayKey /* host-local day of loggedAt (session close) = the cap day */,
  closure: { mode: 'command'|'menu'|'archive'|'tableClose', by /* uid|null */ },   // as built (Duel 14 part 1): the time is loggedAt, and whether they took part is an issue
  sources: [ { channel, start /* msg id */, end /* msg id */,
               roleplay /* duel: RP channel id */, rpStart /* duel: msg id in it */, transcript /* msg id, if posted */, truncated } ],  // >1 = paired (§12)
  meta: { /* rounds, tableId… */ },      // who won is each participant's `win`; a duel's matchup ("2 v 1") is worked out from the teams
  participants: [{
    user, char, aliases: [/* "RP as" names */], level,
    npc: false,             // no level / chose NPC
    skipped: false,         // a DM left this entry out: kept on the post, but no maths, pay or cap charge (Duel 25)
    parts: [{ names: [name], rp }],  // scene/table: each RP name merged into this entry, with its own RP, so it can be un-merged. Missing for one name (Scene 7)
    team /* number */, win, hp: { cur, max },    // duel only. All views show HP; Team and Defeated lists only above 1v1
    rp: { posts, length, days, dates /* distinct days posted, for merging RP on assign (§8.3) */ },
    mult, multOverride,     // earned mult (normalised earning); a DM can override it, recalculating every kind
    // as built for scenes, Scene 5 marks an entry that waits for a choice from its approval on. One without the mark follows the old rules (decision 78)
    // missing = nothing to choose, null = waiting, an object = the one choice is made (80, 81)
    reassign: { char /* name|'rpp'|'keep' */, level, mult /* mult that moved (§8.3) */, xp, cap, at /* orders the NPCs of one character */, by,
                auto /* true = converted to RPP at the deadline; locked (§8.3) */ } | null,
    capWaiver: null,        // Staff let this entry past the daily cap: null | 'all' | extra mult (§8.2, Duel 24)
    cap: { prevMult, dayCap, appliedMult, waivedMult, overflowMult, ratio },   // written by ledger.apply (§8.2)
    reward: {
      xp:  { calc, override, applied },
      rpp: { calc /* NPC/L20-as-RPP */, overflow /* §8.2 */, override, paid },
      gp:  { calc, override, applied },   // duel, table (§8.4)
      lp:  { calc, override, applied },   // table (§8.4)
    },
  }],
  issues: [{ code, data }],          // text lives in constants ISSUE (§11)
  comments: [{ user, text, at, dm? /* only DMs see it */ }],   // the note, also a rejection's reason (decisions 47, 48)
  messages: { dm: {channel,id}, pages: [{channel,id}], notes: [{channel,id}], log: [{channel,id,user?}], player: [{channel,id}] },
  history: [{ at, user, action, diff }],
}
```

Rules
- **Effective amount** = `override ?? calc` (`record.getRewardBeforeCap(p, kind)`). Ledger and payout read only this.
- `cap`, `applied`, `rpp.overflow` and `rpp.paid` are written **only** by `ledger.apply` / `payout.pay`, and
  cleared by `revert` / `reverse`. `applied = roundToStep(effective × cap.ratio, roundStep(type, kind))` for xp, gp and lp alike (§8.2).
- **`award.json` is sparse:** a field that is null ("not set") is left out of the file. `record.sparse` drops it on save and
  `record.parse` puts it back on read, from one list (`NULLABLE`), so in memory every field exists and code can test
  `=== null`. A new field that starts as null must be added to the list. 0, false and empty lists are kept.
- **All timestamps are ms.** Day boundaries come only from `time.js`.
- **No URLs are stored**, only channel and message ids. `format.link(channelId, messageId?)` builds
  `https://discord.com/channels/<guild>/<channel>[/<message>]` when a view needs a link (the guild id comes from
  `config.GUILDID`). This keeps `award.json` small and means links never go stale in the data.
- **No guild id is stored** (here or in `rewardLedger`): the bot runs in one server. Code that needs the guild
  (unb-api payouts, fetching channels) gets it at runtime from the interaction or client.
- The embed is never parsed. It is regenerated from the JSON on every write.

## 6. Store: the attachment is the source of truth (R1)

```js
const FILE = 'award.json'
async function read(message) {               // READ
  const att = message.attachments.find(a => a.name === FILE)
  if (!att) throw new AwardError('STORE_NO_DATA', { cause: { url: message.url } })  // no legacy reader (§16.6)
  const res = await fetch(att.url)           // Node 22 global fetch
  if (!res.ok) throw new AwardError('STORE_READ', { cause: { status: res.status, url: message.url } })
  return record.parse(await res.json())      // migrate → put back the nulls → validate
}
async function write(message, award, view = {}) {   // UPDATE (CREATE is the same files[] on channel.send)
  award.id = message.id
  const file = new AttachmentBuilder(Buffer.from(JSON.stringify(record.sparse(award), null, 2)), { name: FILE })
  return message.edit({ ...view,   // from dmMessage.js
                        attachments: [], files: [file] })           // drop old file, attach new, one call
}
async function remove(message) { return message.edit({ attachments: [] }) }   // DELETE (void/test cleanup)
const pointer = { encode: (m) => `${m.channelId}-${m.id}`, resolve: async (client, p) => /* fetch message */ }
```

- **Only `store.write` edits the DM message.** The embed and the JSON always change together.
- **Always read from a freshly fetched message** (`interaction.message`, or `messages.fetch(id, {force:true})`).
  Attachment URLs are signed and expire. Never save or cache one.
- **Paginated DM embeds** (large or split scenes): the JSON goes on the message that has the buttons (the last
  page). Earlier pages are view-only and recorded in `messages.pages` so `write` can re-render them.
- The xpLog posts are views. They carry pointers back to the DM message, not their own copy of the data.
- Concurrency: a per-message mutex around read → modify → write (single bot process).
- Debugging: every `report()` embed in `config.debug[type]` attaches the current `award.json`, and links to the DM post if a button on it broke.
- **No copies (§16.10):** `award.json` lives only on the DM message, and an action that works posts nothing to debug.
  Only error reports attach the award, because the failed state may never be saved.

## 7. Ledger: cap usage by close day, one record per character (§16.8)

Daily caps need "how much has this character earned on day D", so a small cap record stays in Mongo, one per
character. **The cap day is the day the session was closed** (`award.dayKey`, from `loggedAt`), not the day a DM
approves it (§16.8). Because approval can come days later, the record keeps usage for the last
`TIME.LEDGER_DAYS` (30, decision 74) close days, and the daily reset prunes anything older. The award's `award.json` remains the
full, permanent record of what was earned and paid.

```js
// database/rewardLedgerSchema.js  (collection rewardLedger / rewardLedger_dev)
// as built, a waiting entry's contribution also has `waiting: true` (Scene 5)
{ user, char, rev,                                       // rev goes up on every write (stale writes are refused)
  days: {                                                // keyed by close dayKey, at most TIME.LEDGER_DAYS entries
    '2026-12-10': { awards: [{ awardId, pid, ledger, appliedMult, waivedMult, prevMult, rppPaid, at }] },
  } }                                                    // pid = source participant key (user:char) in that award
// unique: { user, char }    char: null = the player's "unassigned" record, which holds pending NPC entries
// a pending entry waiting for a choice (§8.3) is a contribution of 0 with a mark of its own (decision 77); never counted as usage
// waivedMult: earned past the cap by a Staff waiver (§8.2); never counted as usage either
```

- `apply(award, pids?)`: for each participant that is **charged** (below), load (or create) the target character's
  record and its `days[award.dayKey]` entry. The idempotency key is **(awardId, pid)**, not the award alone: if
  that contribution already exists, change nothing. Otherwise run `rules/caps.split` (§8.2) against
  that day's usage and push the contribution. `pids` limits the call to some participants (used by a
  post-approval assign, §8.3). If the contribution exists but doesn't match the entry's current choice, it
  refuses (`LEDGER_MISMATCH`): the caller forgot to revert first.
- **Usage is never stored.** `sumDayCapUsed(day, type)` adds up the contributions, so there is no running total to
  drift or to repair.
- **Simultaneous approvals.** Each award has its own lock, so two awards can write one character's record at once.
  A write succeeds only if `rev` is unchanged since the read; otherwise it re-reads and tries again
  (`LEDGER.MAX_SAVE_ATTEMPTS`, then `LEDGER_BUSY`).
- **Levelling up mid-day (§16.38):** usage is mult, so what is left is worth exp at the new level from the next award on.
- **Who is charged:** every participant with a character and a level, *except* pending entries: NPC and (scene/
  table) Level 20 entries with no choice yet (§8.3). A pending entry is charged when the choice is made, on the
  award's close day: **Keep** charges the Level 20 character itself, an assign charges the target's record. A later
  re-pick moves the charge: the current contribution is reverted and the new one is charged. "Take RPP" charges
  no cap.
- **Pending entries are recorded, not charged (§16.20, 77).** On approval, each undecided entry gets a waiting note: a
  contribution with `appliedMult` 0 and a mark that it waits (`waiting: true`), under the award's close day, in the record of the Level 20
  character, or under the NPC's own name, as for RPP since Scene 4. A choice removes the note last, once it is saved in the award file, so that a
  cut-off never leaves an undecided entry without one. Counting exp therefore skips waiting notes. Undo removes it with everything else.
  - This replaces `appliedMult: LEDGER.PENDING` (-1) and the record with `char: null`: a 0 can't upset the sums, and the schema needs a character.
- `revert(award, pids?)`: remove the matching contributions from that day, whichever of the player's characters
  they are on. Exact, with no guessing. It refuses (`LEDGER_PAID`) while `rppPaid` is set, because the marker would
  be lost: always `payout.reverse` first.
- `preview(award)`: the same maths, read-only, for the `PREVIEW` stage and the Calcs view.
- **Daily reset:** at `time.getNextCapReset()` (midnight on the server clock, §16.7) a job removes `days` entries older than
  `TIME.LEDGER_DAYS` and deletes records left empty (`ledger.prune`, which also returns the `overdue` pending
  entries of every expired day). `apply` also prunes on read, so a missed job does no harm.
  **As built in Scene 5, part 1 (§16.40):** `clearOldDays` in `capTracker.js`, also run at start-up. It keeps an old day while something was added to it
  in the last `LEDGER.DAYS_KEPT` days.
  - **Auto RPP first (§16.20).** Before removing a day, the job converts every pending contribution on it: it
    fetches the award by `awardId` from the DM approval channel (`config.chan.dmPing`; every approval message lives
    there) and runs the `assign` action as a **system** Take RPP (`reassign.auto = true`; it doesn't use the
    player's turn). Same lock, write-ahead and idempotent payout as any assign. Then the day is removed.
  - **Prune-on-read never drops a day that still holds a pending contribution.** Only the job converts and then
    prunes, so a missed job converts late but never loses an entry. If the bot was down at midnight, the job runs
    at start-up as well as at the next reset.
- **Older than the window:** approving or undoing an award whose close day has already been pruned finds no usage
  for that day. Approve then treats the day as unused, and undo has nothing to remove; both add `LEDGER.WINDOW`
  for the DM. RPP is still paid and taken back, as the file says how much (decision 73). Pending entries on such an award are past their
  deadline, so approval converts them to RPP immediately (`reassign.auto`).
- Undo is exact for the award being undone. Awards approved after it keep the split they got at the time.
- **Payouts** (`payout.js`): pays `effective(rpp.calc) + rpp.overflow` through unb-api. Immediately after each
  successful call it sets `rppPaid` on that participant's ledger contribution (Mongo). `rpp.paid` in `award.json` is
  written with the action's one file edit at the end (§7.1), not after each payment. Before paying it checks `rppPaid`,
  so a retry after a crash never pays twice. `reverse` pays the
  negative and clears both. Take-RPP payouts with no cap contribution get a zero-mult contribution so they have a
  `rppPaid` marker too. DEV is a dry run that logs instead of sending. One gap remains: a crash in the instant
  between the unb-api call and its marker, or a lost reply to a payment that did go through, can't be detected, and the
  retry would pay again.
- **Write-ahead (§7.1, §16.45):** approve, reject and undo first write a small `rewardStatus` record, before any side
  effect, and edit `award.json` only once, at the end. If an action finds a record (a crash mid-action), it resumes
  that action; every step is idempotent, so resuming is safe. Undo has none (Duel 7, decision 75), except a list of whose
  RPP was taken back (Scene 4).
- **Gold and loot** (`gp`, `lp`) are *logged* kinds: the bot does not pay them. Players record them with
  `!coins <#>` / `!loot <#>` (log footer). They need no ledger fields of their own: the shared mult cap (§8.2)
  scales them with exp.
- Cutover can happen at any time. The ledger starts empty, so on the switch-on day a character can use that type's cap a
  second time (§16.31). The pipeline never reads `dailyExp`. The reset stays at midnight on the server clock, as today (§16.7).

### 7.1 `rewardStatus`: an action in progress (§16.45)

An approve, reject or undo has several steps that change things outside the post: the cap, payouts, log posts and
reactions. What it has done so far is kept in a small Mongo record, one per approval post, rather than in
`award.json`, so the file is edited once per action instead of once per step.

```js
// database/rewardStatusSchema.js  (collection rewardStatus / rewardStatus_dev), as built in Duel 7 part 4
{
  awardId,                        // the DM approval post's id; unique, so a post never has two
  action,                         // what the first click asked for: its button's id after "duel." ('approve', 'decline', and
                                  // before Duel 10 part 3 the presets 'winOnly', 'lossOnly', 'draw', 'reverse'); 'undo' only for the list of RPP taken back (Scene 4)
  by, at /* ms */,                // who clicked first, and when
  log?: { channel, id },          // the exp log post, once sent, so a resume reuses it instead of sending another
  reason?,                        // the reason that post shows (null for none), saved with it, so the file says the same. A
                                  // rejection has it from the start, as the DM answered the reject menu
                                  // (Duel 8), and it becomes the note (decision 48)
  silent?,                        // a rejection that sends no exp log post (Duel 8)
}
// log and reason are missing until the post is sent. Added when a piece needs them: `type` (Scene 2)
```

- **Made first.** The first write of the action, before the cap, payouts or any post. The per-message mutex (§6) still
  stops two clicks at once; the record is what survives a restart.
- **Each step notes what the next click couldn't find again:** each log post once sent, with the reason it shows. The cap
  (`ledger.apply`, once per award and participant) and payouts (`rppPaid`) keep their own markers. The reason question asked
  in the channel isn't noted: a restart while it waits leaves it there, as before, and the next click asks again. Asking in the
  channel goes with Duels 8 and 10.
- **Why the log post has to be noted:** the record is deleted only after the post's last edit, which comes after the log post.
  A restart in between leaves the log post out and the file still waiting, and the record is the only place that knows the log
  post was sent.
- **One file edit, at the end.** `store.write` saves the result (status, decision, applied amounts, `rpp.paid`,
  `messages`) with the post's new text and buttons, as today. Then the bot's reactions, then the record is deleted.
  Until that edit the post doesn't change.
- **Resuming.** A click that finds a record carries that action on, whatever was clicked, and tells the DM if it was another.
  Steps already done are skipped: a log post already sent is reused with its reason.
- **The file wins.** If the file already shows the result (approved or rejected; pending again after an undo) and a record is
  still there, the bot stopped after the last edit. The click finishes what comes after it (the reactions), deletes the
  record, and is then handled as usual.
- **On an error the record stays,** so the next click carries on. It is deleted only when the action has finished, never in
  a `finally`.
- **A deleted approval post takes its record with it** (owner, 2026-12-19; built with Duel 10). `handlers/message/approvalPostMsg.js`
  deletes it through the bot's message hooks. If the post goes while a decision on it is still running, `decideDuel` deletes the record
  when that fails (`cleanDeletedStatus`). The cap records stay, so exp already given still counts. Not covered: posts deleted while the bot is
  offline, or many at once (Discord's bulk delete, which the hooks don't listen to). A record left that way does no harm.
- **No expiry.** Otherwise, a record nobody finishes stays, so a stuck post keeps what it needs and can still be finished; the fault
  was reported to debug when it happened. It is not a copy of the award (§16.10): it holds only the click and message ids,
  and only while an action runs.
- **Old files.** The `approving` status that Duels 5 to 7 wrote is gone: no post left in the DM channel has it (owner,
  2026-12-16). A file that still said it would fail the file check and be reported to debug.

## 8. Reward rules (pure, unit tested)

### 8.1 Caps and multipliers

Every award is measured in **mult** (multiples of the character's per-level unit cap). The daily cap is a mult
budget per type, and it limits exp, gold and loot together (§16.12).

| Type | `unitCap(level)` | Daily cap (`DAY_MULT`) | Earning |
|---|---|---|---|
| Duel | `CAP.DUEL.EXP` (`getDuelExpCap`) | `CAP.DUEL.DAY_MULT` = 1 | parity: `getDuelExp(loserLevel)` winner/loser; `mult = xp / unitCap` |
| Scene | `CAP.SCENE.EXP` (`getRPExpCap`) | `CAP.SCENE.DAY_MULT` = 3 | `mult = rules/mult.hybrid(len, days, MULT.SCENE)`; `xp = round10(unitCap × mult)` |
| Table | `CAP.TABLE.EXP` (`getTableExpCap`) | `CAP.TABLE.DAY_MULT` = 1 | `mult = rules/mult.hybrid(len, days, MULT.TABLE)`; `xp = round10(unitCap × mult)` |

- **Table has its own cap and mult settings (§16.1).** `CAP.TABLE.*` and `MULT.TABLE` start as copies of today's
  values, but they are separate constants, so tables can be retuned without touching scene code or scene numbers.
- `rules/mult.hybrid` is today's `calculateHybridRPMult` with its numbers moved into a parameter object
  (`MULT.SCENE`, `MULT.TABLE`).
- The tables move from `expUtils.js` into `CAP.*`, and `expUtils` keeps thin getters so existing callers keep working.

### 8.2 Daily cap and overflow → RPP (R3)

> **The RPP part is on hold (§16.35).** Wherever this file says that exp past the cap (overflow) becomes RPP, it applies only if the
> owner decides so with gold. Until then it is lost, as today. The cap itself, and scaling gold and loot by it, aren't affected. Neither
> is RPP for NPC and Level 20 awards (§8.3), which is a player's choice.

Inside `ledger.apply`, for each participant (`rules/caps.split`):

```
earned       = reassign.mult ?? effectiveMult(p)        // the mult that moved, else multOverride ?? mult
remaining    = max(0, DAY_MULT − sumDayCapUsed(day, type))
appliedMult  = min(earned, remaining)
waivedMult   = min(earned − appliedMult, capWaiver)     // 0 without a waiver; 'all' = no limit (Duel 24)
overflowMult = earned − appliedMult − waivedMult
ratio        = earned > 0 ? (appliedMult + waivedMult) / earned : 1
applied[k]   = roundToStep(getRewardBeforeCap(p, k) × ratio, roundStep(type, k))   // k = xp, gp, lp: one cap for all three kinds
rpp.overflow = roundToStep(RPP.PER_MULT × overflowMult, ROUND.RPP)   // RPP.PER_MULT = 1000
```

Rounding is per kind (`ROUND = { XP: 10, RPP: 10, GP: 1, LP: 1, DUEL: { XP: 1 } }`), matching today's
`mround(…, 10)` for scene and table exp. A type group overrides one kind for that type: **duel exp rounds to whole
exp, not 10**, so today's exact parity values (563, 187, …) are paid unchanged (§16.21). `rules/caps.roundStep(type,
kind)` picks the step. `LP` may change with §16.19.

- **Duels differ (decision 52):** exp set by hand counts against the cap instead of the earned mult, so `earned` is the override as a part
  of the duel limit. Ask the owner about gold (Duel 22), about scenes before exp can be set by hand there (Scene 7 part 6), and about tables before their DM edits.
- One formula for all three types and all three kinds. It matches the existing NPC rate (`1000 × mult`), and for
  scenes the excess mult is relative to `getRPExpCap` as before (§16.2).
- Example: a level 10 scene character (unit 1200) who has used 2.5 of their 3.0 today and earns 1.0 more gets 0.5
  applied (600 xp) and 0.5 overflow (500 RPP). A table character at a 50% ratio gets half their gold and loot too.
- Before approval, DMs see it as **projected** (from `ledger.preview`). After approval, players see it in the log
  as RPP next to the exp ("600 xp · 500 RPP"), with "Daily cap: used / cap" on the line below. It is reverted on undo
  (`payout.reverse`).
- DM overrides: `multOverride` changes the earning and recalculates every kind. **Duels don't have it** (§16.29): their
  amounts come from who won. A per-kind
  `override` replaces that kind's amount before the cap ratio. An `override` of rpp replaces only `rpp.calc`. It doesn't change
  how much of the day's cap the entry uses, or its overflow RPP: those follow the earned mult.
- **Cap waiver (§16.23, Duel 24).** Staff can let one entry of one award earn past the cap, fully or by a set amount
  of mult. Only the excess is waived: the part that fits uses up the day as usual, and `waivedMult` is stored apart from
  `appliedMult`, so `sumDayCapUsed` never counts it and the player's other sessions that day come out the same as without the
  waiver. Example: a level 10 scene worth 2 mult with 0.5 left gives 600 xp + 1500 RPP normally, 2400 xp and no RPP with
  `'all'`, and 1800 xp + 500 RPP with a waiver of 1.
- No issue on the approval post for it: `AWARD.CAPPED` was dropped (decision 95).

### 8.3 NPC and Level 20 reassignment (R4)

- `reassignable(p)` = `p.npc || p.level >= LEVEL.MAX (20)` for **Scene and Table only**. Duels set
  `reassignable: () => false` (§16.3); a Level 20 duelist keeps their award, and the daily cap still converts any
  overflow to RPP.
- **NPC and Level 20 entries both wait for a choice (§16.18)**, unless they earned no mult (nothing to choose). Their rewards are calculated as usual but are
  **pending**: nothing is applied, paid or charged to any cap (§7) until a choice is made. Approval doesn't wait
  for them; the choice can be made before or after approval.
  - **NPC** entries (issue `AWARD.PENDING_NPC`): **Assign** to a character or **Take RPP**.
  - **Level 20** entries (issue `AWARD.PENDING_L20`): **Keep** (take the exp, gold and loot on the Level 20
    character itself, charged to its own cap), **Assign** to another character, or **Take RPP**.
  - The choice is stored as `reassign.char`: a character name, `'rpp'`, or `'keep'` (Level 20 only), with the level in `reassign.level`.
- A **👥 Assign** button appears for reassignable entries on the xpLog post after approval (`<cmd>.assign:<pointer>`; the owning player or a DM), and not on the DM message (decision 76). For Level 20 entries its menu
  also offers **Keep**.
- Assign targets: any of the same player's characters that can earn, **levels 3–20** (the server starts at
  level 3; Level 20 characters can receive a reassigned award like anyone else).
  - **Target character:** the earned **mult** moves, and **every kind** the type awards is recalculated at the
    target's level (§16.13): `xp = expFromMult(type, target.level, mult)`, and for tables
    `gp = round(CAP.TABLE.GP[target.level] × mult)`, `lp = round(CAP.TABLE.LP[target.level] × mult)`. If the target
    already earned in this award, **merge the RP, not the mults** (today's `handleNPC` behaviour): combine both
    entries' RP with `consolidateData`, recompute the mult from the combined RP, and award only the difference
    over the target's own mult. Adding the two mults would overpay, because the hybrid curve isn't linear. The
    target's daily cap and overflow apply (§8.2). If the target is itself a pending Level 20 entry in the same
    award, receiving the merge settles that entry as **Keep**.
  - **Keep** (Level 20 only): the entry's own exp, gold and loot apply to the Level 20 character, charged to its
    own cap with the usual overflow → RPP (§8.2).
  - **Take RPP:** `rpp.calc = round10(RPP.PER_MULT × mult)`, charged to no cap.
  - **No choice** (default, or auto-close): NPC and Level 20 entries both stay pending.
- **Before approval** nothing can be chosen (decision 76). A DM can move an entry to another character with Edit.
- **After approval (§16.15):** an assign takes effect **immediately**, with no DM confirmation. Under the
  DM-message mutex: `payout.reverse(award, [pid])` → `ledger.revert(award, [pid])` (removes whatever the entry is currently charged to, if
  anything: the L20 character itself after Keep, or an earlier target) → `ledger.apply(award, [pid])` against the new target, **on the award's
  close day** → `payout.pay(award, [pid])` (Take RPP, overflow) → rewrite
  `award.json` and the log post. The change is recorded in `history` and shown on the DM message
  with issue `AWARD.PLAYER_ASSIGNED` (info), so staff can see it.
- **Players get one choice per entry.** Any choice (Assign, Take RPP, or Keep for Level 20) fills in
  `reassign`; after that the Assign
  button refuses that player for that entry ("Already reassigned; ask staff to reset it"). **Staff** (DM roles) are
  not limited: they can assign and re-assign at any time. Their choice is final for the player, as if the player had made it (decision 80). They can **Reset assign**
  (`assignReset`): it takes back what was given and sets `reassign` to null, so the player can choose again after a mistake (decision 81).
- Undoing the award reverts any assignment made after approval; the chosen target is kept in `award.json`, so
  re-approving applies it again.
- **Choice deadline → automatic RPP (§16.20).** A pending entry on an **approved** award can be decided until its
  close day leaves the ledger window: the host-local midnight that starts close day + `TIME.LEDGER_DAYS`
  (`time.choiceDeadline(dayKey)`). Unapproved awards never convert: they have no ledger contributions.
  - **At the deadline** the daily reset converts the entry to **Take RPP** (§7): `reassign = { char: 'rpp', level: 0, auto:
    true, by: null }`, RPP paid, `AWARD.AUTO_RPP` (info) added, `award.json`, the DM message and the log post
    re-rendered.
  - **Locked completely.** Once `reassign.auto` is set, `assign` and `assignReset` refuse the entry for everyone,
    staff included. `assign` also refuses any choice after the deadline even if the job hasn't run yet, so a late
    click can't race the conversion. The only thing that still touches it is **undo of the whole award**, which
    reverses the RPP with everything else; re-approving applies the kept RPP choice again.
  - **One ping, when the log post goes up** (§16.20), so the player knows there is a choice to make. No reminder before the deadline,
    and none at the conversion. The log post (with the Assign button) and any later player-facing view, but not the players' summary, show
    the deadline on each pending entry as Discord timestamps: "Choose by <t:…:f> (<t:…:R>); after that this
    becomes RPP" (`TEXT.INSTRUCT.CHOICE_DEADLINE`). After conversion they show "Converted to RPP automatically".
- Implemented as the `assign` action + `rules/reassign.js`. It replaces `funcsScene.handleNPC` and the
  `NPC_RPP_AMOUNT` logic.

### 8.4 Gold and loot (R7)

Gold and loot are calculated in the type's pure `calculate` and stored per participant as `reward.gp` / `reward.lp`.
They appear in the DM and log views and can be overridden per kind. The players' summary shows no amounts of any kind:
they can still change before approval. It doesn't show NPC / Level 20 choices either, and is never edited after it is
posted. The log footer (`TEXT.INSTRUCT.LOG_FOOTER`)
says "Record your rewards", then one line per kind someone in the post received: `Exp: !xp <#>`, `Gold: !coins <#>`,
`Loot: !loot <#>`. The daily mult cap scales them
with exp (§8.2); the overflow is paid once, as RPP.

| Type | Gold | Loot points |
|---|---|---|
| Duel | Ported from the false start's `_calculateGold`. Per-level cap `CAP.DUEL.GP` = `[0,0,0,4,8,16,24,32,40,48,56,72,88,104,120,136,152,184,216,248,280]`. The defeated side's gold caps form the purse. Each character gets `purse × SHARE[victor 0.75 / partial 0.5 / defeat 0.25] × (own cap ÷ own side's cap total)`, rounded and capped at their own cap. A 1v1 is the same maths with two sides of one | — |
| Table | `round(CAP.TABLE.GP[level] × mult)`, using the same RP mult as exp *(values to be supplied, §16.11)* | `round(CAP.TABLE.LP[level] × mult)` *(values and rounding to be supplied, §16.11)* |
| Scene | none | none |

- Duel gold depends on the outcome, so `edit:outcome` (set the winning side) recalculates gold as well as xp. The
  old preset buttons are not ported (§16.16): draws, one-sided awards and other adjustments are made with
  a per-kind `override` of the xp and the gold (duels have no mult override, §16.29).
- Tables: the table DM earns **the same way as players** (§16.14): from their own RP, as their `!vsheet`
  character, with the same exp, gold, loot and cap rules. `meta.role:'dm'` is kept only for display.
- Validation: issue `AWARD.NO_REWARD_TABLE` (warn) when a type lists `gp`/`lp` but its cap table has no value for a
  character's level, so a missing value is never silently paid as 0.

## 9. DM approval actions (generic)

Every action:
1. Locks on the DM message id.
2. Runs `store.read`, and looks for the post's `rewardStatus` record (found → resume that action, §7.1).
3. Acts on the in-memory award. While it runs, the lock refuses other clicks.
4. For approve, reject and undo: writes the `rewardStatus` record (write-ahead). The post doesn't change yet. Undo has
   none (Duel 7, decision 75).
5. Applies side effects in the order ledger → payout → posts, each idempotent. Posts sent are noted in the record.
6. Runs `store.write` with the final state, the action's only edit of the file. Then reactions, then deletes the record.
7. On error, runs `report()` and tells the DM privately. Without a record nothing was saved, so the message is
   unchanged. With one, the record keeps the progress so far, the post is unchanged, and clicking again resumes it.

**Pending-only edits:** `override`, `cap`, `edit:<id>` and `raw` work only while `status:'pending'`. To change
an approved award, Undo first. The one exception is `assign` of an NPC or Level 20 entry after approval (§8.3): a
player's one assign per entry, or a staff assign, which applies immediately.

| Action | Effect |
|---|---|
| `approve` | Disabled while any `block` issue exists. `ledger.apply` (mult cap → xp, gp, lp applied + overflow rpp) → `payout.pay` (RPP only) → one log post to xpLog, also with more than one source (123), whose text pings every player who got a reward or has an NPC or Level 20 entry waiting for a choice (`<~id>` in DEV; no ping on a rejection or a later edit) → Approval field with a link to the log post + Undo → react ✅ on each source start → `status:'approved'` |
| `reject` | Reason menu (Explain → modal, saved as the note / None / Silent / Cancel) → optional log post, linked from the DM message → `status:'rejected'`. The rejected message keeps a **Reopen** button |
| `reopen` | DM only, on a rejected award (§16.17). Re-`calculate` (existing overrides and edits are kept) → clear the result field (the reject reason stays, as the note, decision 48) → delete the reject log post, if any → `status:'pending'` with all buttons back. The RP isn't re-gathered (the scene break is already posted); the DM fixes the award with `override` / `edit` / `assign` and approves |
| `note` | One note per award (decision 47): a pop-up with the note as it is (max 850 characters) → the one `comments` entry, replaced, or removed when sent empty. A rejection's reason is this note too (decision 48). Shown as a field on the DM message and in the log embeds. Any DM can add, edit or remove it, in every status; posts already there are edited (Duel 9) |
| `override` | Pick a participant → modal for `mult` (not in duels, §16.29) or a single kind → `multOverride` / `reward[kind].override` (shown as "Manual override"; an empty amount removes it; "Clear all" removes every one, and "Reverse a change" puts back what an amount was before its latest override, Duel 11, §16.33). A reason is required, and is kept in the notes post, which only DMs see. An undecided NPC / Level 20 offers only `mult` |
| `cap` | **`config.role.Staff` only**, checked on the click; anyone else is refused privately. Pick a participant → Normal / Allow all / Allow some (modal: extra mult) → `capWaiver` (§8.2). A reason is required and goes in the notes post. Offered only for entries that are charged to a cap |
| `edit:<id>` | Type edits: duel `outcome` (pick the winning side; a note is required), duel `teams` (Duels 18-21), scene/table `reassign` (another of the player's characters, NPC or Skip; picking a character already in the award merges the entries, and a merged RP name can be moved out again; replaces `handleEdit`, §16.25), every type `skip` (leave an entry out, or bring it back; Duel 25), duel `level` (Level Correction, Duel 12) → re-`calculate`. The old 👑 💀 ⏸️ 🔀 preset buttons are not ported (§16.16) |
| `assign` | NPC/L20 reassignment for scenes and tables (§8.3). Only after approval (decision 76): applied immediately, from the log post; the owning player can do it once per entry, staff any number of times |
| `assignReset` | Staff only: takes back an entry's choice, so that it waits again and the player can choose (§8.3) |
| `calcs` | Ephemeral message with each character's steps: the type's own (`def.steps`, worked out on the click, §16.30), exp from mult (not duels), DM changes, daily cap in exp and overflow RPP (projected while pending); takes no lock |
| `undo` | `payout.reverse` → `ledger.revert` → delete log post(s) → remove reactions → `status:'pending'` → re-render |
| `inspect` | Ephemeral summary of history and closure; takes no lock. Approve and Undo show only who and when, not every value they changed. The full data is the `award.json` attachment |
| `raw` (Builder) | **Not in duels (decision 59);** nor in scenes (decision 90). Edit one participant's JSON in a modal (4000-character limit), then re-`calculate` and `record.validate` |

Every action appends `{at, user, action, diff}` to `history` (`record.diff`). Nothing is posted to
`config.debug[type]` unless something goes wrong; then `report()` posts the error, who clicked, a link to the DM message
and the award as it was at that moment (§16.10).

## 10. Archive auto-close (R2)

- `threadUpdate`: when a thread is archived and is a duel mechanics thread, an exp-eligible RP thread or a table RP
  thread, call `Awards.close(type, { channel, auto:true, closure:{mode:'archive', by:null} })`. Keep the "last
  message is from a user or Tupper" check, and the owned-channel skip (`_shouldSkipAutoClose`) for scenes.
  **Duels are new here.** The `config.PRODUCTION`-only gate stays (decision 110).
- With `ctx.auto` set, nobody is prompted. Every interactive step uses its default:

| Decision | Interactive | Auto default |
|---|---|---|
| Unknown proxy user | @ping prompt | skip + `PART.UNKNOWN_USER` |
| Character match < `LIMIT.MATCH.OK` (0.9) | select menu | by the table of Scene 8 (decision 98) + `PART.LOW_MATCH` |
| Duel outcome | winner prompt | auto-detect by HP. If unclear: every `win` stays null + `DUEL.OUTCOME_UNRESOLVED` (**block**: the DM sets it with `edit:outcome`) |
| Duel teams (Duels 18-21) | team editor | group by user + `DUEL.USER_GROUP` |
| Insufficient RP | blocks the command | warning only; the DM decides |
| Table character | `!vsheet` | vsheet character, else best match + `PART.NO_VSHEET` |
| Player confirmation | 👍/👎 | skipped + `CLOSE.AUTO` |

- Players get the "pending review" summary with an "auto-closed" footer. Sending a message unarchives the thread,
  so `CLOSE` re-archives it (and re-locks tables) afterwards.
- The DM embed shows the warning "Auto-closed (unconfirmed)" at the top (`CLOSE.AUTO`, Scene 9).

## 11. Issues (R5)

Issues are `{code, data}` on the award. `constants.ISSUE.<GROUP>.<NAME>` = `{ name, severity: 'info'|'warn'|'block',
audience: 'dm'|'all', render(data), help, perChar }`. General issues are grouped by code into fields: errors and warnings above the participants, info notes below them.
Issues about one character (`perChar`, data has `{user, char}`) are shown inside that character's field instead. The
embed turns orange when any warning exists, wherever it is shown. `block` disables Approve.

**As built (Duel 14 part 1):** `isWarning` (true or false) and `isPersonal` take the place of `severity` and `perChar`. There is no `block` yet, because every duel has a winner when it is closed; Duel 17 needs it. `audience` isn't there
either, because so far nothing shows the catalog to players. It comes with the first post that does. The texts are as short as possible, because embeds have limited room (owner, 2026-12-28): all warnings as a list at the top of the description, under a heading with the icon, and below them all notes as a list under a bold "ℹ️ Info" (owner, 2026-12-30). An entry in `ISSUE` with a `field` gets a field of that name below the characters instead, so far only `DUEL.LEFT_OUT` ("🚫 Omitted (No Level)", owner, 2026-12-30). The icon is only in the title, except for a line in a character's field. There is no `name` or `help`.

### 11.1 Closure attribution (every type)

`closure.by` is the invoking user (null for archive). `closure.involved` is true when `by` is among the
participants, or is the table DM for tables.

### 11.2 Catalog

| Code | Types | Sev | Meaning |
|---|---|---|---|
| CLOSE.AUTO | all | warn | Closed because the thread was archived; no player confirmation |
| CLOSE.UNINVOLVED | all | warn | Closed by `<@user>`, who did not take part. Not from the message menu, which has CLOSE.FORCED (decision 94) |
| CLOSE.FORCED | all | info | Closed by `<@user>` from a context-menu message range (RP checks relaxed) |
| SOURCE.PAIR_MISSING | scene/table | warn | A paired channel couldn't be resolved or read |
| SOURCE.SPLIT | scene/table | info | Combined from N paired channels |
| SOURCE.UNMARKED_END | duel | warn | The combat ended, but Avrae never marked its post. Only from the message menu |
| SOURCE.TRUNCATED | all | warn | Hit the message fetch limit. data: `{ parts }`, 'RP', 'duel' or both |
| SOURCE.ACTIVE_INIT | duel | warn | An initiative still pinned in the mechanics channel. Only from the message menu |
| PART.UNKNOWN_USER | scene/table | warn | Proxy with no identifiable player (skipped) |
| PART.NOT_IN_SERVER | scene/table | info | The player left the server, or their account was deleted (owner, 2026-12-30) |
| PART.NO_LEVEL | all | warn | Character not `!setup` (treated as NPC) |
| PART.NO_NPC_ROLE | scene/table | warn | An NPC whose player has none of the NPC or legacy roles (decision 98). |
| PART.LOW_MATCH | scene/table | info | Not a sure match, and nobody picked: posted as another name than the character, or made an NPC because of it (decision 98). data: `{ user, char, names }`, without names for an NPC, and with `isOnly: true` instead of names if the player has only one character (owner, 2026-12-30) |
| PART.SOLO | scene/table | warn | Only one player took part. From Scene 11 on, Approve is greyed out then (decision 116) |
| PART.MULTI_CHAR | table | warn | Player RP'd as more than one PC (only one earns) |
| PART.NO_VSHEET | table | warn | Player never ran `!vsheet` in the OOC thread |
| RP.INSUFFICIENT | all | warn | Below the minimum posts or length (blocks the command when interactive, warning on auto/force) |
| AWARD.PENDING_NPC | scene/table | info | NPC award awaiting assignment |
| AWARD.PENDING_L20 | scene/table | info | Level 20 award awaiting the player's choice: keep, assign or take RPP |
| AWARD.AUTO_RPP | scene/table | info | No choice was made by the deadline; the NPC / Level 20 entry was converted to RPP and is locked |
| AWARD.PLAYER_ASSIGNED | scene/table | info | A player reassigned an entry after approval (applied; staff can reset to allow another try) |
| AWARD.NO_REWARD_TABLE | duel/table | warn | No gold/loot value defined for a character's level |
| DUEL.* | duel | mixed | Ported from the false start: `USER_GROUP`, `MANUAL_GROUP`, `INVALID_OUTCOME` (built as `PICKED_WINNER`), `INVALID_CHARS` (built as `LEFT_OUT`) (the rest weren't needed) |
| DUEL.OUTCOME_UNRESOLVED | duel | block | No winner could be determined; the DM must set the outcome |
| CHAN.OWNED | scene | info | Personal channel (auto-close skipped; manual close allowed) |
| LEDGER.WINDOW | all | warn | Close day is older than `TIME.LEDGER_DAYS`: its cap usage was pruned, so the cap couldn't be checked or undone exactly; RPP is still paid and taken back (decision 73) |

## 12. Paired channels and split scenes (R6)

- **Contract:** `ChanUtils.getPairedRPChannel(channel) → Promise<Channel[]>`. It excludes `channel`, and returns `[]` when unpaired and for threads (decision 114).
- `SOURCES` stage: `[channel, ...pairs]`, deduplicated. Pairs that fail to resolve, or that the bot can't read, add
  `SOURCE.PAIR_MISSING` without failing the close. Each pair must pass the same `resolveSource` eligibility, so it must award scene exp too. The configs can't check that.
- **One award per session:** RP from every source is gathered and identified together. Characters are merged
  across sources (`consolidateData`), so each character gets one cap application and one DM approval.
- Locks cover every source id. A second `/scene` in the partner channel gets "already processing".
- `POST_PLAYER` and `CLOSE` run **per source**: summary + scene break in each channel. Only threads are archived, and they have no pair (114).
- **One exp log post (123):** also with more than one source, approving sends one combined post for all players.
- Tables: `sources` = the table's RP thread + any pairs. The OOC thread is used only for `!vsheet` lookup.

## 13. Constants (structured, per the project convention)

```js
// utilities/awards/constants.js
const CAP   = { DUEL:  { EXP: [/* by level */], GP: [/* goldPerLevel */], DAY_MULT: 1 },
                SCENE: { EXP: [...], DAY_MULT: 3 },
                TABLE: { EXP: [...], GP: [/* TBD §16.11 */], LP: [/* TBD §16.11 */], DAY_MULT: 1 } };
const MULT  = { SCENE: { /* today's calculateHybridRPMult numbers */ },
                TABLE: { /* own copy, tuned independently (§16.1) */ } };
const SHARE = { VICTOR: 0.75, PARTIAL: 0.5, DEFEAT: 0.25 };                 // duel gold + team xp (Duels 18-21)
const RPP   = { PER_MULT: 1000 };
const ROUND = { XP: 10, RPP: 10, GP: 1, LP: 1, DUEL: { XP: 1 } };             // per-kind rounding; DUEL overrides (§8.2)
const LEVEL = { MAX: 20, MIN_TARGET: 3, MAX_TARGET: 20, NPC: 0, SKIP: -1 };
const ASSIGN = { KEEP: 'keep', RPP: 'rpp' };                                   // special reassign.char values (§8.3)
const LEDGER = { PENDING: -1, MAX_SAVE_ATTEMPTS: 5 };                         // pending appliedMult; tries to save (§7)
const RP    = { MIN: { CHARS: 750, POSTS: 3, SCENE_CHARS: 100 } };
const LIMIT = { FIELD: 1024, EMBED: 6000, CUSTOM_ID: 100, MATCH: { OK: 0.9, MIN: 0.15 }, NOTE: 850 };   // NOTE: reject reasons and notes (Duel 8)
const TIME  = { ZONE: 'local', LEDGER_DAYS: 30, PROMPT: 30_000 };           // reset at midnight on the server clock (§16.7)
const STAGE = { RESOLVE: 'Verifying channels…', SOURCES: 'Finding paired channels…', /* … */ };
const TEXT  = { ERROR: {…}, INSTRUCT: { CONFIRM, REFRESH, PENDING: (url) => …, AUTO_CLOSED, LOG_FOOTER: {…},
                                        CHOICE_DEADLINE: (ms) => … } };
const ISSUE = { CLOSE: { AUTO: {…}, UNINVOLVED: {…} }, PART: {…}, AWARD: {…}, DUEL: {…}, … };
```

DEV overrides (for example `RP.MIN.CHARS = 0`) come from config, not from ternaries spread through the code.

## 14. The pieces in detail

Each piece adds to what `plan_awards.md` says about it. *Files* are where the code is on the shelf. *Done when* is what has to work
before it merges. A piece that turns out larger than about 300 lines is split again.

### 14.1 Shadow mode

- **Shadow compares pre-cap amounts.** In shadow the old flow writes `dailyExp` and `rewardLedger` stays empty, so
  capped amounts can't match. The diff compares `calc` (before caps) and leaves out amounts after the cap.
- **Shadow only watches.** It asks nobody anything, posts only to the debug channel and writes nothing to the database. It takes
  the winner the old flow settled on, and compares what is calculated at closing, before any DM changes. Duel gold has no
  old amount to compare with, so it is shown for information.
- **No cap usage is carried over.** When a type switches to `on`, what `dailyExp` counted that day is ignored (§16.31).

### 14.2 The way back

How to return a type to its old flow after Duel 5 or Scene 2, for as long as the old code is still there (until Duel 13 or Scene 10).

- **Switch:** set the flag to `off` and restart. New sessions use the old flow from then on.
- **Awards already posted by the pipeline keep working.** A click is sent by what is on the message, not by the flag: with
  an `award.json` it goes to the pipeline, without one to the old handler. Both use the same `duel.` and `scene.` prefixes.
- **Cap usage isn't copied, in either direction** (§16.31). On a day the flag is switched, the worst case is that a character can
  use that type's daily cap a second time. Switching just after the daily reset avoids it.
- **Rehearse it in DEV before Duel 5 and Scene 2:** switch off with one award pending and one approved, close a new session on the
  old flow, then approve and undo the two awards.

### Duel 1 — Shadow mode

Live on `main`, in a smaller form than on the shelf.

### Duel 2 — Close duels through the interaction

Decision 36. Structure first, so that Duels 3 and 4 can build their questions on it.

**Today:** `cmd_EndDuel` passes `interaction.channel` and `interaction.user` to `processDuel`, which posts its questions with `channel.send`.
Nothing sent that way can be private. So when staff conclude a duel from the message menu, the reply is private but the winner question and
the confirmation are posted for everyone, and wait for the players.

- **The change:** `processDuel(interaction, message, onClosed)`. The channel, guild and user come from the interaction.
- **One helper,** `postQuestion` in a new `utilities/awards/closingPrompts.js`. It posts a question and returns it with the people who may answer. The
  question can then be changed and removed, also through the interaction.
  - **Public command:** a follow-up that pings the players. Not an edit of the "thinking…" reply, because edits don't ping.
  - **Private command:** the same, but private. Only the person who ran the command can see it, so only they answer, and nobody is pinged.
- **What changes for people:** concluding a duel from the message menu is private from start to finish. The staff member confirms it alone.
  `/duel` looks the same as today.
- **Still posted to the channels,** because they have to stay there: the transcript, the scene breaks, the summary in the RP channel, the Start New
  Duel button, the approval post and the exp log. The false starts sent the transcript and scene break privately too. Don't copy that: without
  the break the bot finds the same duel again.
  - **The reply is filled in first** ("Waiting for an answer…"), because Discord turns the first follow-up to an empty reply into that reply.
- **Who has approved.** After a player's 👍, the confirmation shows a 👍 beside them, and the button counts it ("Approve x 1").
  A Staff member or Moderator who isn't one of the players gets none. The answer that settles the question closes it, so it isn't marked.
- **Clicks need care.** `interactionCreate` sends every click on a command's own reply to that command. In `cmd_EndDuel`, `button` passes
  anything it doesn't know to `approveDuel`, and `select` answers "Handling…". `button` now ignores customIds that don't start with `duel.`, or
  a 👍 would be treated as an approval. `select` is deleted: `duel` has no menus of its own, and Duel 3's goes to the question.
- **DEV:** `/duel` is always private there, so two players could never test the questions. Make it public, as live; the message menu stays private.
  A `private` option (yes/no, empty means public) makes it private, so both ways can be tested with the command. Live `/duel` doesn't get it.
  With `private` it is a **test**, the same as "Close as Test" from the message menu (Duel 4): only the person who ran it sees the result and the
  transcript, and nothing is posted, so the same duel can be closed again. Approving is tried with a normal close in DEV.
  The approval post's role ping is broken on purpose in DEV (`<~&…>`).
- **Cancelling** (👎, Cancel, or no winner picked in time) answers with an embed, not as a failed command.
  The DEV role list also applies to clicks on the questions now, so a second tester needs one of its roles (Builder, Staff, Helper).
- **Time limit:** an interaction can be answered for 15 minutes. The questions take a minute at most.
- **The typed command is gone already:** `messageCreate` answers "no longer supported", so `run` in `cmd_EndDuel.js` is never called. Delete it
  here, because it would break with the new arguments.
- **Closing without an interaction** (archived threads, Duel 17) asks nothing, so it needs no helper.
- **Scenes** already pass the interaction. **Tables** get it in Table 2.

*Files:* `cmd_EndDuel.js`, `funcsDuel.js`, `closingPrompts.js`, tests. *Done when:* `/duel` gives the same posts as before; from the message menu nobody else
sees a question, and the duel still reaches the DMs; 👍 and 👎 never reach `approveDuel`; a cancelled duel can be closed again.

### Duel 3 — A menu to pick the winner

On the shelf: `closingPrompts.js` (`askWinner`). Decision 34.

- **Only the question changes.** `promptWinner` in `funcsDuel.js` keeps returning the same result, so the confirmation, approval and
  shadow mode don't notice. The menu and its collector go in `closingPrompts.js` (Duel 2), which Scene 1 adds to.
- **Options:** one per character, "Alder (5)" with "HP: <12/40>" below it, then Cancel and Abort Duel. The value is the character's position in the
  list, because a name can be too long or appear twice. `parseInitiative` now reads the full HP too (`maxHp`).
- **The question itself** shows a field for each character: name and level, the player, and the HP left.
- **Sent through the interaction** with the helper from Duel 2: public for `/duel`, private from the message menu. No dot in the customId, so
  `cmd_EndDuel` ignores the click and the collector handles it.
- **Who may answer:** for `/duel` as today, the players, whoever ran the command, Staff and Moderators. Others are told privately that it isn't theirs.
  From the message menu, only the person who ran it.
- **The message is removed afterwards,** however it ends. Cancel and running out of time answer with Duel 2's cancel embed.
- **Left for Duel 13:** deleting `promptWinnerInput` (no longer called) and, if nothing else uses them by then,
  `promptUserInputOption` and `promptUserReaction` in `promptUtils.js`.
- **Later:** who picked the winner is shown to DMs from Duel 14 (`DUEL.INVALID_OUTCOME`). More than one winner: Duel 21.

- **Abort Duel** is the last option in the menu, after Cancel, each with a line saying what it does. Cancel only stops the closing.
  - **Who:** anyone who may answer the question. The first answer counts, so one player can abort without the other.
  - **What it does:** posts the scene break in the mechanics channel, and the scene break with the Start New Duel button in the RP channel
    (`resetDuelButton`). The break stops the next `/duel` from finding the same duel again. The reply says who aborted it.
  - **What it leaves out:** the transcript, the confirmation, the approval post, exp and the shadow comparison (`onClosed` isn't called). A private test run in DEV posts no scene breaks either.
  - **Can't be undone** from the bot. Closing it properly afterwards takes the message menu on the duel's own messages.
  - **Only offered with the winner question.** If the HP already shows a winner, or the duel is refused earlier (initiative still active,
    too little RP), there is no Abort. From the message menu, too little RP isn't refused, so staff can reach it that way.

*Files:* `closingPrompts.js`, `funcsDuel.js`, tests. *Done when:* picking either character gives the same result as typing their number did;
Cancel and no answer close nothing and the duel can be run again; an outsider's choice isn't counted; numbers typed in the channel
are ignored and not deleted; after Abort, `/duel` finds no duel, a new one can be started and closed, and nothing was awarded or sent
to the DMs.

### Duel 4 — Player confirmation

On the shelf: `confirm.js`, `render.playerPages` and the `STAGE` texts (see "Finished on the shelf"). Uses the helpers from Duel 2.

Today's question names the winner, the loser and their levels. How it is answered doesn't change: 👍 from both players, 👎 from
either, yes after 30 seconds, and staff can decide for everyone.

- **Shows more:** HP left for each character, so a wrong HP is noticed here and not by a DM. It is passed along separately (`characters`),
  because the duel's data goes in the approval post's link, which has limited room.
- **The Duel Complete summary, the approval post and a test's result** show the HP left too.
- **Warnings for players.** A character left out because it has no level, with what to do below it: fine for companions, summons and
  monsters, otherwise run `!setup` and try again. That is the one
  players can fix. The closing code already knows who was left out (`listCombatants`), so this doesn't wait for the DMs' warnings (Duel 14); from then on
  `DUEL.INVALID_CHARS` has the audience `all`. Warnings only useful to DMs stay off.
- **No amounts,** as today: they can still change before approval.
- **After 👎:** today's text about refreshing a wrong level with `!xp`.
- **Wrong winner or HP:** the question and the reply after 👎 say to press 👎 and tell a DM on Duty (owner, 2026-12-14). Running the command again
  gives the same winner, so the DM closes the duel and swaps the result on the approval post: 🔀 today, the outcome edit from Duel 10.
- **Refusals say more:** which characters and players were found, and how much RP is missing. Long lists stop after 10 names, so that they always fit in a message.
- **Progress.** The command's "thinking…" reply says what the bot is doing (`STAGE` in `constants.js`, `showProgress` in `closingPrompts.js`): gathering, waiting for an answer, closing.
- **From the message menu** it asks only the staff member, privately (Duel 2). The shelf skips the question there; don't copy that.
- **Officially or as a test** (decision 37). From the message menu only, `askCloseType` in `closingPrompts.js` asks this after every other question and right
  before anything is posted. Abort asks it too, because it posts scene breaks.
  - **Test:** the transcript and what the duel would earn are shown privately. No scene breaks, summary, approval post or shadow comparison.
  - **No answer:** cancels. Unlike 👍 / 👎, it never defaults to yes.
  - **`private` in DEV** does the same, without asking.
- *Done when:* both players see the HP and anyone left out; a test posts nothing anywhere; 👍 👍, 👎 and no answer do what they do today; nothing is left in the channel.

### Duel 5 — The award file

On the shelf: 1a, 1b, 2a-1 and D1c (see "Finished on the shelf").

The data model is §5 and the file is §6. Approve and Reject follow the steps in §9.

- The file holds only the fields duels use so far. Later pieces add theirs.
- The switch to the new exp comes with this piece, so it needs clean shadow results and the way back tried in DEV (§14.2).
- A click goes to the new code if the post has an `award.json`, and to the old code if not, whatever the setting says (§14.2).
- A click reads the file again every time, and only one click on a post is handled at once (§6, §9).
- *Part 1, the file (built):* `awardFile.js` (`createJsonAttachment`, `hasAwardFile`, `readAwardForChange`, `saveAwardToPost`) and `checkAward` in `record.js`. An award now has a
  `version` (`schemaVersion` in §5) and a `status`: pending, approved or rejected.
  - Reading always gets the post again first, so no retry for expired links is needed.
  - An award is checked when it is read and before it is saved. Every mistake is listed at once.
  - Not copied from the shelf: pointers (for buttons on other posts), leaving nulls out of the file, upgrading old versions, and the post's id in the
    file. They come with the first piece that needs them.
- *Part 2, closing (built):* with `config.FEATURES.AWARDS.DUEL` on `on`, the approval post carries the file (`approval.js`, and `createDuelAward` in
  `shadow.js`). Both are set to `on`: DEV since 2026-12-14, and live since 2026-12-15.
  - The post is written as before, with its Data link. The file is only attached if its result is the same as the old code's, so the two can't disagree.
  - If the new code refuses the duel, breaks, gets another result, or the file can't be sent, the post goes out as today and the debug channel says why.
  - Shadow posts stop while the setting is `on`: the debug channel only hears of problems.
  - The file also has what the new code doesn't read itself: how much each player wrote, where the roleplay starts, and the transcript's id.
    HP is `hp` and `maxHp` (§5 has `hp: { cur, max }`).
  - **Send Approval** (first called Test with Approval; for scenes in DEV only, decision 37; for duels see decision 101): a third button on the message menu's last question. Like Close as Test, but the DMs get the
    approval post, marked as a test, to try approving. It is not offered on live, where a DM could approve a test and give real exp.
- *Part 3, the buttons (built):* a click on a post with `award.json` goes to `decideDuel` in `approval.js`; a post without one uses its Data
  link as before (`cmd_EndDuel.js`).
  - The old code still does the work (`approveDuel`, which now takes its data from outside): the daily cap in `dailyExp`, the reason typed in
    the channel, the exp log post and the reaction. Players and DMs see the same as before.
  - One click per post at a time, the file read fresh every time, and a decided post refuses the click. The DM is told privately.
  - The file gets the status (approved or rejected), `decision` (button, who, when, reason, exp log post) and `reward.xp.applied`.
  - **No resuming after a restart yet (decided 2026-12-14).** The file is saved as `approving` first (§9 calls it `applying`). A click that finds
    it so is refused, and the DM is told to check the exp log and tell a Builder, because `dailyExp` can't tell whether the duel was already
    counted. Resuming comes with the cap record (Duel 6).
  - The Data link stays on the post until Duel 13. Nothing reads it once a post has a file.
- *Done when:* every button gives the same result from a file as from a link; a post made before this piece still works; a restart between closing and
  approving changes nothing.

### Duel 6 — A cap record for each duel

On the shelf: 1c and 1d (see "Finished on the shelf").

The record is §7 and the cap maths is §8.1 and §8.2.

- **Built and merged into `main` (2026-12-15).** All tests pass on Replit with both configs, and DEV checks passed. Three parts,
  reviewed one at a time and merged together:
  1. *The record (built, tests pass on Replit):* `database/rewardLedgerSchema.js`, `capRecordDB.js`, `capTracker.js` and `time.js`. Nothing on the live bot uses it yet.
     - `countAwardAgainstCap` counts an award against each character's cap on its close day; counting it again gives back the first result. `getCharCapUsed`
       and `resetDayCap` are for `/expcap`. Old days are cleared when a record is saved.
     - Simpler than the shelf, because duels need less: one record per character and no `char: null` record, no pending entries, no
       `rppPaid` (comes with the first piece that pays RPP, Duel 23), no `revert` (Duel 7), no `preview` (Duel 15), no `prune` job (Scene 5).
       The cap split is in `capTracker.js` rather than `rules/caps.js`, and the number of days is `LEDGER.DAYS_KEPT` rather than `TIME.LEDGER_DAYS`.
     - Sums of mults are rounded to 9 places (`tidyFloat`), so that shares like 563 / 750 add up to exactly the cap. Rounding the mults in
       `award.json` themselves is still a tidy-up for later.
  2. *Approving (built, tests pass on Replit; two duels on one day checked in DEV):* approving a duel with a file counts it in the record instead of `dailyExp` (`countDuelAgainstCap` in `approval.js`, passed to
     `approveDuel`), carries on after a restart, and shows the reset in the exp log. Posts without a file still use `dailyExp`.
     - The first click saves its button and DM in `decision` before anything else. A later click on a duel left `approving` finishes it with
       that button, and tells the DM if they clicked another. One left `approving` by Duel 5 has no button saved, and is still refused.
     - A rejected duel uses none of the cap, so its exp log line shows "of `500` cap" rather than the day's total.
     - The exp log post shows the reset once, as a line in "Log Your Rewards" (owner, 2026-12-31; it was a "Daily Cap" field below it), and the DM Comment field only when there is a comment (old posts too).
       A duel approved after its day has ended still shows that day's reset, now in the past, with a line under it: "Approved after this
       reset, so it counts on the cap of the day it was closed (Dec 14)." (found in DEV after the merge, decided 2026-12-15). The day is
       plain text, so every time zone reads the same day.
     - For trying that in DEV: DEV's approval posts have a "⏪ Day Back (DEV)" button (`duel.backdate`, `backdateDuel` in `approval.js`).
       It moves a waiting duel's close time in its file back a day; each click goes back another. It refuses a duel a DM has clicked.
       The live bot doesn't show the button and ignores the click.
     - `award.json` keeps `loggedAt` as the real time. The old code's `logDate` is on the server clock (§16.7), so `shadow.js` and
       `approval.js` turn one into the other. Files made in DEV before this have the server-clock time. (Tests pass on Replit.)
     - If the bot stops after the exp log post went out, the post has no buttons left, and its file stays `approving`. The cap was counted
       once, so nothing is wrong but the file's status. Undo (Duel 7) will have to accept such a file.
  3. *`/expcap` (built, tests pass on Replit, checked in DEV):* `/expcap` and its Staff reset read the record for duels. `time.js` gets a fixed `TIME.OFFSET` of UTC−6 instead of
     `Utils.getDate`, so a change of host can't move the reset (§16.42).
     - Duels are read from the record while `FEATURES.AWARDS.DUEL` is `on`, and from `dailyExp` otherwise. A post without a file approved
       while it is `on` still goes to `dailyExp`, so `/expcap` doesn't show it (the known effect of §16.31).
     - The record's share of the day is shown as exp at the character's level now (§16.38), with the cap's reset. No table line yet
       (decided 2026-12-14): it comes with Table 2, when tables have exp to show.
     - Staff's reset forgives today's duel entries whatever the setting, and still deletes the old `dailyExp` records. It stays
       "reset all": there is no choice of one duel to forgive (§16.44).
     - Duels are shown as a total, not one by one. That stays so for scenes too (decision 68).
     - Staff and Moderators get a row of day buttons, "⏮️ Prev", "🔄 Today" and "⏭️ Next" (asked 2026-12-15, for testing and review),
       and a line "📅 Showing the day that began <t:…:F>". They step through the days the record keeps (`LEDGER.DAYS_KEPT`), read with
       `ledger.getCharCapUsed`. Each button's id carries the day it goes to (`expcap.prev.2`), so the view keeps nothing. Past days show
       only duels: scenes say "Not kept for past days" until Scene 3. There are no day buttons while the setting isn't `on`. Remove
       and Reset always go back to today, the only day a reset frees.
     - A line whose cap is reached gets a 🔒 beside its amount (asked 2026-12-15), for every type and on past days too.
     - `Utils.getDate` is only used now to turn the old code's times into real ones and back. The old cap still reads the host's clock.
     - Not changed: `/expcap` shows the old cap's reset 6 hours early on Replit (midnight UTC instead of UTC−6), as it did before. It goes
       when scenes move to the record (Scene 3).

- **`/expcap` on the ledger.** `/expcap` reads `dailyExp` directly, so once a type is
  moved to the new record it would no longer see that type's new awards.
  - **Reading.** Per type: if it uses the new record, show `sumDayCapUsed` from today's ledger day, otherwise show `dailyExp` as
    today. A contribution still counts on its close day, so yesterday's award approved
    today doesn't show up under today.
  - **Display.** Still exp, as players know it: `used × unitCap(type, level)` out of `DAY_MULT × unitCap(type, level)`,
    with the reset from `time.getNextCapReset()`. Tables get a row with Table 2, not before (decided 2026-12-14). NPC entries
    (`char: null`) aren't shown.
  - **Staff "Reset Daily Exp" button.** It must not delete contributions: undo needs them, and they hold the `rppPaid`
    marker that stops a double payment. A new `ledger.resetDayCap(user, char)` marks today's as `forgiven: true`, `sumDayCapUsed`
    skips those. The old `dailyExp` records are still deleted too.

  *Files:* `cmd_ExpCap.js`, `capTracker.js`, `capRecordDB.js` (if needed), `rewardLedgerSchema.js`, tests. *Done when:* a
  type on the old store shows the same numbers as today; one on the new record shows the ledger's; a reset gives back the full cap, and an award approved before it can still be
  undone with its RPP taken back exactly once.

- **Carry on after a restart (§9).** Duel 5 refuses a click on an award left `approving`. With the cap record, a click carries the approval
  on instead. An award left `approving` before this piece was counted in `dailyExp`, not the record, so it still needs checking by hand.
- **No nightly clean-up yet (§16.40).** Old days are cleared from a character's record whenever it is saved. A character who stops
  duelling keeps a few small old days until the job comes with Scene 5. Nothing reads them, because usage is looked up by day.
- **Reset time in the exp log.** Shown as a Discord countdown, from the day the duel was closed (`time.getNextCapReset(loggedAt)`). The shelf
  shows only the cap day there.

### Duel 7 — Undo

On the shelf: 2a-1 (see "Finished on the shelf").

Undo and the steps every action follows are in §9. Resuming after a restart is "Write-ahead" in §7.

- **Four parts,** reviewed one at a time and merged together, built on `duel_interaction` (the owner's choice, 2026-12-15; part 4
  added 2026-12-16):
  1. *Taking a duel out of the cap record (built, tests pass on Replit):* `refundAwardCap` in `capTracker.js`. It removes only that duel's own
     contributions, on the day it was closed; a second call removes nothing. A forgiven one is removed too. An emptied day is dropped.
     Nothing on the live bot uses it yet. Simpler than the shelf's `revert`: no `rppPaid` check (no RPP yet), no `LEDGER.WINDOW` issue.
  2. *The Undo button (built, tests pass on Replit):* approving a duel with a file puts an ↩️ Undo button on the post (`duel.undo`), and saves
     the approved file in the same edit (`saveDuelDecisionToPost` in `approval.js`, passed to `approveDuel` as `saveDecision`), so the post and its
     file can't disagree. That also closes the case Duel 6 left (file still `approving`, no buttons). Rejected duels get no button:
     Reopen is Duel 8. Posts without a file are edited as before.
     - The old `undoApproval` never touches a post with a file.
     - Still open, as before: if the bot stops between the exp log post and the post's edit, the next click posts the exp log again.
       Part 4 fixes it.
  3. *Undoing (built, tests pass on Replit; in DEV, undoing a character's only duel of the day put `/expcap` back to 0):* `undoDuel` in `approval.js`. The click frees the cap (`refundAwardCap`), deletes the exp log post and
     the bot's reaction on the initiative post, and in one last edit puts the approval post back as it was before approval, with its
     buttons and a `pending` file (no `decision`, no `reward.xp.applied`).
     - **No `undoing` mark (decided 2026-12-15).** Until the last edit the file still says approved and keeps its Undo button. Every
       step does nothing the second time, and a post that is already gone is fine, so a click after a restart starts again from the top
       and finishes it. Nothing reads the status in between: Approve and Day Back refuse an approved duel anyway. Scenes
       need no mark either (decision 75).
     - Only approved duels can be undone. Any DM who can approve can undo, without an "are you sure?" question.
     - The decision's field on the post is found by its link to the exp log post, the one place the post's text is read. The footer and
       buttons come from `funcsDuel.js` (`buildDuelApprovalFooter`, `getApprovalButtons`, and `getDuelDecisionLabel` for the reaction's emoji).
     - Posts without a file keep the old `duel.undo` code, which no post shows.
  4. *An approval's progress in Mongo (built 2026-12-16, tests pass on Replit, DEV checks passed, §7.1, §16.45):* `database/rewardStatusSchema.js` and
     `statusRecordDB.js`, used by `decideDuel`. Approving or rejecting a duel with a file writes a `rewardStatus` record first, in place
     of saving the file as `approving`, so the file is edited once, at the end.
     - The record keeps the first click's action (the button's id after `duel.`), who and when; and the exp log post once it is sent,
       with the reason it shows. `approveDuel` gets a `progress` argument to note and reuse them: on a resume, an exp log post already
       sent is used, with its reason, instead of sending another and asking again.
     - The reason question in the channel isn't noted (owner's choice, 2026-12-16): Duels 8 and 10 remove it. A restart while it
       waits leaves it in the channel, as today, and the next click asks again.
     - After the last edit: the reaction, then the record is deleted. A click that finds a record while the file is already decided
       adds the reaction if it is missing, deletes the record, and is then refused as decided.
     - Day Back refuses a duel that has a record, as it refuses one a DM has clicked today.
     - Undo still has no record of its own (part 3's decision, and decision 75). It does delete a record left over from
       approving, so that approving again after it starts afresh instead of carrying on with the old action, log post and reason.
     - One small gap stays: a restart in the instant between sending the exp log post and noting it in the record would still post
       it twice.
     - `approval.js` is 407 lines with this, a little over the ~400 guide.
     - The file's `decision.button` keeps its name: only the record says `action`.
     - The `approving` status is removed (`STATUS.APPROVING`, the `CUT_OFF` refusal and its handling), because no post in the DM
       channel has it any more (owner, 2026-12-16).
     - Posts without a file are unchanged.

- *Done when:* approve → undo → approve gives the same amounts and cap; a double click does nothing extra; a restart in the middle is
  finished by clicking again; undoing one duel leaves the day's other duels as they were. For part 4: approving edits the file once; a
  restart after the exp log post is finished by the next click without a second log post or ping; a leftover record on a decided post
  is cleared; the post's file never says `approving`.

### Duel 8 — Reject reasons and Reopen

On the shelf: 2a-1 (see "Finished on the shelf"). Both are in §9.

Built before Notes (owner's choice, 2026-12-16), so that a rejected duel gets its way back (Reopen) right after approved ones got Undo.
Built on `duel_interaction` again, once Duel 7 is merged into `main` and `main` is brought back into the branch (owner's choice, 2026-12-16).
Nothing in it needs notes. **Changed in Duel 9 (decision 48):** the reason is now the award's note, so it can be changed, and Reopen
keeps it. What this section says about a `reject: true` comment is how Duel 8 was first built.

- **Reject** asks for a reason: Explain, None, Silent (nothing in the exp log) or Cancel.
- **It replaces asking in the channel** (decision 39). Today a duel rejection posts "Please provide a reason for the decision:" in the DM channel
  and waits for someone to type a message. Scenes already ask with a menu and a pop-up (`handleReject` in `funcsScene.js`), and duels get the
  same, through the interaction, so only the DM who clicked sees it.
  - **Built once, for every type,** in `approvalPrompts.js` (§4): nothing in it is about duels. The texts name the type ("Why was this duel rejected?"),
    and the menu's choices come from one list in `constants.js`. `approvalPrompts.js` is first made here; Duel 9 adds the note pop-up to it.
  - **Scenes switch to it** in Scene 2, and their own copy in `funcsScene.js` is removed with the old scene code (Scene 10).
  - **The old preset buttons** (👑 ⏸️ 💀 🔀) also ask in the channel. They are replaced in Duel 10, where corrections ask for their reason
    with a pop-up (Override) or the notes post. Until Duels 8 and 10, duels keep asking in the channel.
- **Reopen** puts a rejected duel back to pending, with any corrections kept, and removes the rejection from the exp log.
- **Groundwork for Notes (owner's request, 2026-12-16).** An exception to "nothing for a later piece": where the reject reason and notes
  share a part, Duel 8 builds it in the shape Duel 9 needs, as long as nothing on the live bot shows or does anything new because of it.
  - **The reason is saved as a comment.** `comments: [{ user, text, at, reject: true }]` in `award.json` (§5), added to `record.js`,
    instead of `decision.reason`. A note is the same entry without `reject`, so Duel 9 only adds entries. Reopen removes the `reject` one.
    The presets' reasons (👑 ⏸️ 💀 🔀) stay in `decision.reason` until Duel 10 removes the presets.
  - **One text pop-up in `approvalPrompts.js`,** for any type and any use: title, label and length passed in. Explain uses it; Note will too.
    The length is `TEXT_LIMIT.NOTE` (850, §9) in `constants.js`, for both.
  - **A pop-up can be the first answer to a click.** Discord allows a pop-up only as the first answer, but `cmd_EndDuel.js` answers every
    approval click privately first. Duel 8 lets an action say it opens with a pop-up and skip that, in a way any button can use; Note
    will use it as is.
  - **Not built until Duel 9:** the Note button, the notes post (`notes.js`), the change and remove menu, the role checks, `history`,
    and showing notes in the exp log. (Duel 9 then chose one note instead, with no notes post, menu, role checks or history: decision 47.)
- **Four parts,** reviewed one at a time and merged together:
  1. *The questions (built, committed, tests pass on Replit):* `approvalPrompts.js` with `askRejectionReason` (the private menu: Explain, None, Silent, Cancel; Explain opens the pop-up)
     and `askText` (one text box; title, label, length and starting text passed in; the pop-up's own answer is left to the caller, so
     Note can reply privately). The texts and choices are `REJECT_PROMPT` in `constants.js`, with `TEXT_LIMIT.NOTE` and how long a DM has to
     answer (`ANSWER_TIME`: 4 minutes for the menu, 10 for the pop-up, under Discord's 15 for a click). Nothing on the live bot uses it yet.
  2. *Reject asks with them (built, committed, tests pass on Replit):* `decideDuel` asks before it locks the post (since 2026-12-21, `askDuelRejection`) and starts the `rewardStatus` record, so Cancel or no answer leaves
     nothing behind, and the record keeps the answer (`reason`, and `silent`, a new field), so a resume doesn't ask again. `approveDuel`
     uses a known reason (`progress.reason`, `undefined` while unknown) instead of asking in the channel. Silent sends no exp log post,
     and the post's decision field then has no link (`decision.log` is null); the ❌ on the initiative post stays. The reason is
     saved as one `comments` entry with `reject: true`, added to the file only then (older files have no `comments`), and checked
     by `checkAward`; `decision` keeps no reason for a rejection. The presets still ask in the channel. Posts without a file are
     unchanged. `silent` is kept as a field of its own (owner, 2026-12-16): before the exp log post is sent, None and Silent
     records would otherwise look the same.
  3. *Reopen (built, committed, tests pass on Replit):* a rejected duel's post gets a ↩️ Reopen button (`duel.reopen`, in the same edit as its file). The click
     deletes the rejection's exp log post (if any), takes the ❌ off the initiative post, removes the `reject` comment (and
     `comments` with it when nothing is left), and puts the post back as before, with its buttons and a `pending` file. Like Undo
     it has no record: each step does nothing the second time, and it deletes a record left over from rejecting. Nothing is worked
     out again, because no duel amount can be changed before Duel 10.
     - Undo and Reopen are one function (`reverseDecision` in `undo.js`); only Undo gives back the cap. The decision's field on the post
       is found by its link to the exp log post, or for a silent rejection by its name ("❌ Duel Rejected").
     - The message helpers both need (`fetchMessage`, `deleteMessage`, `removeReaction`, `sendClickReply`, and the BUSY and FAILED texts)
       moved to `posts.js`. `approval.js` is back to 321 lines.
  4. *A button can open with a pop-up (built, committed, tests pass on Replit):* `cmd_EndDuel.js` sends clicks on a post with a file through one list of actions
     (`duelButtonActions`: decide, undo, reopen, Day Back), where an action can say it opens with a pop-up (`popup`) and isn't answered
     privately first, or is DEV only (`dev`). Any button not in the list decides. No action says `popup` until Note (Duel 9), which
     adds itself to the list. Posts without a file keep the old Undo and decision code; a Reopen or Day Back click on one (never
     shown there) now does nothing.
- *Done when:* each reject choice works; reject → reopen → approve works; what happens to the reason is in Duel 9.

### Duel 9 — The note

A duel has one note, for DMs and players (owner, 2026-12-18, decision 47). Any DM who can click its buttons can add it or edit
it, whoever wrote it, and sending it empty removes it. It shows on the approval post and in the exp log post.

- **Why one note.** Several notes, each changed or removed only by its writer (or removed by a Builder or Moderator), needed a
  notes post, a menu, role checks, a history of old text and a limit on all notes together. The owner chose one note instead:
  decision 47 replaces decision 32 for notes, and decision 46.
- **Built on `duel_interaction`:** part 1 (several notes, adding only) was committed, then reworked to one note (tests pass on
  Replit, 2026-12-18), then a rejection's reason was made the note too (tests pass on Replit, 2026-12-18). A second part
  for changing and removing several notes was built and dropped before review; it is not on the branch.
- **How it works:**
  - The 📝 Note button (`NOTE.BUTTON` in `constants.js`, `duel.note`) is on every post with a file, in every status: next to
    Approve and Reject (`getApprovalButtons(true)`, also after Undo and Reopen) and next to Undo or Reopen. It is a `popup` action
    in `duelButtonActions`, so the pop-up is the click's first answer.
  - **The pop-up starts with the note as it is.** Discord allows a pop-up only within 3 seconds of the click, so the note is read
    from the file attached to the clicked post as the click brought it (`readAwardForDisplay` in `awardFile.js`: one download, no fetch of the
    post). If that fails, the DM is told privately to try again, and no pop-up is shown, because an empty box would look like a
    removal. The box may be sent empty (`askText`'s `required: false`); spaces alone count as empty.
  - **Saving,** under the lock, on the file read fresh: the note is the one comment, replaced by
    `{ user, text, at }` from whoever saved it, or removed when the box was empty. `checkAward` refuses a file with two. The
    approval post gets a "📝 Note" field after Data, with who saved it, the date and the text, in the same edit as the file; an exp
    log post that is already there is edited. A new exp log post gets the note when it is sent (`finishLogEmbed` in `approveDuel`'s
    progress), above "Log Your Rewards", or last on a rejection, which doesn't have that field (owner, 2026-12-21). Undo and Reopen keep it.
  - **Refused, with the typed text given back to copy:** another click is being handled; a decision was cut off part way (a
    `rewardStatus` record is there, and finishing it wouldn't show the note); or someone else saved the note while the pop-up was
    open (its time differs from the one shown), so it isn't overwritten unseen. Closing the pop-up changes nothing.
  - **A rejection's reason is the note (decision 48).** Explain's pop-up starts with the note as it is, and what is sent replaces
    it. It shows as the "📝 Note" field on the approval post and in the exp log post, not as a "DM Comment". None and Silent leave
    the note as it was. Reopen keeps it, so a DM who then approves edits or removes it first if it no longer fits. The
    `rewardStatus` record keeps the typed reason from the start, so a rejection cut off part way still saves it.
  - The presets' reasons (👑 ⏸️ 💀 🔀) are still asked in the channel and shown as "DM Comment", until Duel 10 removes the presets.
- **Also in this piece: the error report** (owner, 2026-12-19; built, tests pass on Replit, 2026-12-19). The call stack in the debug channel is colored as
  JavaScript. A report always has a JSON file if anything was known: `award.json`, or before there is an award `data.json` with the live
  bot's duel. Refused duels get `data.json` too. DEV's waiting posts with a file have a "💥 Break (DEV)" button (`duel.break`, `breakDuel` in
  `approval.js`) that breaks on purpose and changes nothing. It and Day Back are on a row of their own, which the live bot leaves out.
- **Room:** one note is at most `TEXT_LIMIT.NOTE` (850) characters, so it always fits in a field of the approval post and the exp log
  post. Group duels check it again (Duel 18).
- **Not kept:** who wrote earlier versions. The file has only the latest note and who saved it.

*Files:* `notes.js`, `constants.js`, `approvalPrompts.js`, `awardFile.js`, `approval.js`, `undo.js`, `record.js`, `funcsDuel.js` (the buttons and
the exp log post), `cmd_EndDuel.js`, tests. *Done when:* a note added, edited and removed before and after approval is right on the
approval post and the exp log post; another DM can edit it; reject → reopen keeps it.

### Duel 10 — Corrections

On the shelf: 2b (see "Finished on the shelf").

After Duel 9. **Reasons are only in the file (decision 49):** every correction is one entry in the award's `corrections`, oldest first,
`{ user, at, field, from, to, reason }`. The approval post and the exp log post get one line, "✏️ Manually updated by a DM"
(`EDIT.EDITED_MARK`), however many there are. DMs read the reasons in `award.json` until Inspect shows them (Duel 15). Where Duel 11, §9
and Scene 7 say "the notes post" for a correction, read `corrections`, shown in Inspect.

- **Three parts** on `duel_interaction`, merged together: 1. the Edit button and changing the winner (built 2026-12-19, tests pass on
  Replit, to try in DEV); 2. setting an exp amount by hand (built 2026-12-19, tests pass on Replit, to try in DEV); 3. removing the presets and their reason question (built 2026-12-19, tests pass on Replit, to try in DEV).
- **Part 1, how it works** (`edit.js`):
  - The ✏️ Edit button is on waiting posts with a file, between Reject and Note. It reads the award, then asks in two private menus, what
    to change (Change Outcome or Set Exp) and for which character, and a pop-up for the reason, which is required (`askDuelEditDetails` in `approvalPrompts.js`; it and Reject
    share `showMenu`). The post is locked only afterwards, and the file is read and checked again.
  - The new winner is marked whatever the HP says, and `populateDuelRewards` gives both sides' exp and gold again. The first two fields of the
    approval post are written again (`buildDuelResultFields` in `funcsDuel.js`, also used when the post is first made), in the same edit as the file.
  - Refused, privately: the person isn't Staff, a Moderator or a Builder (`EDITOR_ROLES` in `edit.js`, decision 51), another click is being
    handled, the duel is decided, a decision was cut off part way, or someone else changed the duel since the menu was shown. Undo and
    Reopen keep the change.
  - The Data link still has the first result. Only posts without a file are decided from it.
- **Part 2, how it works:** Set Exp in Edit's menu. The pop-up then has a box for the amount above the reason. Refused for levels 0-2, which can't earn exp from duels.
  - **Two menus (owner, 2026-12-19),** so that the list stays short with more than two characters. Duel 21 makes Change Outcome's menu take
    several winners.
  - **Draw (decision 54),** in Change Outcome: `meta.draw` is true, and both get half of the average of both levels' limits (125; before, of the limit for the loser's level). The
    winner and the loser stay marked underneath, because the rule can be set back to the loser's level. Both posts then say "⚖️ Draw" for both (`getDuelResultTitles` in
    `funcsDuel.js`). In `corrections` its name is "Draw".
  - A whole number up to 99,999 is saved as `reward.xp.override`, next to `calc`. An empty box removes it. `getRewardBeforeCap` in `record.js`
    gives the one that counts. It stays through Undo and Reopen, but a new winner clears it for everyone (decision 53). The winner's
    line in `corrections` then has `cleared: [{ char, xp }]`.
  - Its line in `corrections` is `{ user, at, field: 'xp', char, calc, from, to, reason }`. null in `from` or `to` is the calculated exp.
  - The cap counts the exp set by hand (decision 52), the same way as calculated exp: 0 uses none of it, and more than is left of it is
    cut to what is left. Levels 0-2 have a cap of 0, so they get nothing, also by hand.
  - **Recalculate (decision 55),** in both menus, is one change: `changeOutcome` with the winner by HP (`findWinnersByHp` in `calc.js`, which
    follows the same rule as closing a duel). Its line in `corrections` has `recalculated: true`. If both or neither are standing it changes nothing and
    says so, without asking for a reason (`blocked` in `askDuelEditDetails`).
- **Part 3, how it works:**
  - Posts with a file have one row of buttons (Approve, Reject, Edit, Note), and no 👑 ⏸️ 💀 🔀 in the footer (`getApprovalButtons` and
    `buildDuelApprovalFooter` in `funcsDuel.js`). Nothing is asked in the channel for them any more.
  - Posts without a file keep the old buttons, footer and question until Duel 13.
  - A waiting post with a file from before this still shows the old buttons, and may have no Edit button. A click on an old one does
    nothing. (Until 2026-12-25 it gave the post today's buttons. Removed, as no such posts are left; owner.)
  - An old button whose decision was cut off before the update is still finished with its own amounts, as the cap may have counted them
    already. Its reason isn't asked again. (Until Duel 13, which refuses it.)

Override is in §9 and §8.2. It has no mult for duels (decision 29).
Where this says gold, it applies from Duel 22 on.

- **Edit menu.** Pending awards only. The **Edit** button, which opens a private menu of the
  type's own edits. Nothing else; Duel 12 adds Level Correction to it, and Duel 25 adds Skip.
  - **Buttons.** Discord allows five per row: Approve, Reject, Edit, Assign, Travel, then Note, Override, Cap, Calcs, Inspect.
    Once all of those exist both rows are full, so later edits go in the Edit menu.

  *Files:* `approvalPrompts.js`, `approval.js`, `dmMessage.js` (the buttons), tests.
- **Duel outcome edit.** In the Edit menu, with the same kind of menu as Duel 3. It marks who the winner is now. `edit:outcome`: pick the winning side (note required) → re-`calculate` xp and gold.
  Required to clear `DUEL.OUTCOME_UNRESOLVED`. The old preset buttons (👑 winOnly, 💀 lossOnly, ⏸️ draw, 🔀 reverse)
  are **not ported** (§16.16): reverse = pick the other winner; draws and one-sided awards = `override`. The old
  `duel.decline` button maps to `reject`. *Done when:* changing the winner on a fixture duel recalculates xp and gold
  for both sides, and an override can reproduce each old preset's xp.
  - **Main use:** the players closed the duel before a character's HP was updated, so the wrong side won. The result can be
    changed whatever the logged HP says. (The HP itself can't be corrected in duels, decision 59.) Several winners: Duel 19. Single characters: Duel 21.
  - **Check:** an xp override of 0 for one side uses none of their cap (decision 52).

### Duel 11 — Reverse corrections

Corrections are kept in `corrections` (Duel 10, decision 49), not in `comments` or a notes post, so the parts below about override lines
are to be fitted to that before this is built. Where this says any DM, read Staff, Moderators and Builders (decision 51): so "a DM" who can
only reverse their own changes is now someone with only the Staff role.

Decision 33, changed for duels by decision 56. Completes Duel 10.

**Duels, as built (owner, 2026-12-19; tests to run on Replit, to try in DEV).** Where the older text below differs, this counts. The rest is for tables, not for scenes (decision 89).

- **Reverse** takes back the latest change, whatever it was: the winner, a draw, Recalculate or an amount. Doing it again takes back the one
  before. Only the latest, because a new winner also clears amounts, so an older change can't be taken out from under it. The change's own
  line has what is needed: `from`, and `cleared` for a winner. The exception is going back to a draw: its exp needs who was winning
  underneath, which is the `from` of the change that made the draw (`restoreOutcome` in `reverse.js`).
- **Clear all** takes back every change, so the duel is as it was closed, with the winner it had then. Recalculate isn't the same: it goes by
  HP, can't settle a duel with both or neither standing, and is itself a change. The note stays.
- **Reversed changes are deleted from `corrections`,** to keep the file small. Neither asks for a reason, as there is nowhere to keep it.
- **"Manually updated" goes** from the approval post when no changes are left.
- **Who.** Staff can only reverse their own changes, so Clear all needs every change to be theirs. Builders and Moderators can reverse anyone's.
- **When.** As Edit: waiting posts only, so undo or reopen a decided duel first.
- **How it works** (`reverse.js`):
  - Both are options of Edit's first menu, only there once the duel was changed. Clear All says how many changes it takes back. Reverse says the exp it goes back to, such as "Alder's exp back to
    450 (calculated), not 600", or for a winner, a draw or Recalculate only "Undo winner override" (`describeReverse`; owner,
    2026-12-21: names there were unclear). They have no
    second menu and no pop-up: `askDuelEditDetails` is done once a kind without `people` is picked.
  - Clear All is Reverse, repeated until no change is left, so the two can't give different results.
  - The role is checked after the pick. Someone who may not is told so, and nothing changes.
  - While someone is answering, another DM could take back one change and make another. So Edit now compares the changes themselves, not how many
    there are.
  - `placeEditedMark` in `edit.js` also takes the "Manually updated" line out.

- **Reverse a change** in the Override menu (§16.33). Puts an amount back to what it was before its latest override: the override
  before that, or the calculated amount. Today a DM can only go back to the calculated one, or retype the old number.
  - **Asking.** A list of the changes that can be reversed ("Aria, Exp: 900 → 1200, by @DM"), then done. It needs no reason.
  - **Which ones.** Only the latest change of each amount that hasn't been reversed; after that, the one before it is offered, so a DM
    can go back step by step. Not offered if the amount is no longer what that change set, its entry is gone (merged, Scene 7), or
    Clear all came after it. Checked again after the lock. Clear all itself can't be reversed.
  - **When.** As Override: pending awards only (undo an approved one first).
  - **Who.** The same rule as removing a note, from one shared check: a DM can reverse **their own** overrides, a Builder or Moderator
    **anyone's**. If someone else's override of the same amount came later, a DM can't reverse theirs underneath it. Overriding an
    amount again, emptying it and Clear all stay open to any DM.
  - **Data.** The line an override adds to `comments` is only text today. Save `change: { pid, field, from, to }` with it, as a new
    optional field; overrides made before this can't be reversed, only cleared. Reversing sets `reversed: { user, at }` on it.
  - **Afterwards.** A mult change recalculates everything (`edits.recalculate`). The notes post shows the line struck through with
    who reversed it, `history` gets the diff, and issues are refreshed.
- **Clear all** in the Override menu removes every mult and amount override, with one reason. Cap waivers, skips and
  assignments stay.
- **Override lines.** A Builder or Moderator can also remove the line an override added, from the same menu. A DM can't, not even
  their own. Only the line goes: the amount stays as it is, and that override can't be reversed any more. Nobody can change its text.

*Files:* `approvalPrompts.js`, `edits.js`, `approval.js`, `record.js`, `render.js`, `constants.js`, tests. *Done when:* Clear all gives exactly the calculated amounts;
after two overrides of one amount, reversing twice gives the first override and then the calculated amount, for a mult too (scenes); a DM can't
reverse another DM's override, while a Builder and a Moderator each can; only those two can remove an override's line, and the amount doesn't change.

### Duel 12 — Level Correction

After Duel 10. Waiting awards only. Adds one option to Edit's first menu. Skip was here, and is now Duel 25 (decision 57). Raw was
here too, and is left out (decision 59).

One part, as built (PR 272, live 2026-12-21):

- **Level Correction** (Staff, Moderators and Builders, decisions 51 and 58):
  - Asks for a reason, and adds one line to `corrections`, with what is needed to take it back. Reverse and Clear All (Duel 11) cover it.
  - Works the exp and gold out again with `populateDuelRewards`. The winner, or a draw, stays.
  - Like Set Exp: a menu with both characters and their level now, then a pop-up with a box for the level above the reason.
    The box starts with the level now (`setLevel` in `edit.js`). There is no Recalculate in this menu.
  - A whole number from 1 to 20. Anything else is refused and nothing is saved.
  - Reverse puts the old level back and works both sides out again. Its menu text is "Alder's level back to 5, not 6."
  - Both sides' exp can change, not only the corrected one's: the loser's level decides the amounts, and each side's own level sets
    their limit.
  - Exp set by hand is cleared for both sides (decision 58). It can be set again, and Reverse brings it back.
  - Its line in `corrections` is `{ user, at, field: 'level', char, from, to, reason }`, with `cleared: [{ char, xp }]` if any was.
  - Only this award changes. The level database is filled from Avrae's `!xp` posts, so a player still runs that for the next duel.
  - **The `!xp` reminder (owner, 2026-12-21),** found when trying it in DEV: `/expcap` shows the share of the day used at the level on record
    (decision 38), so after correcting a 3 to a 20 it said 3 / 150 instead of 113 / 5700. The count itself is right. So approving adds
    a line under that character in the exp log post: "Level overridden. Run `!xp` in #channel" (`placeLevelReminder` in `edit.js`). Not for a rejection, or
    a level that ended up as it was. `/expcap` stays as it is, and the level on record isn't changed.

  *Files:* `edit.js`, `reverse.js`, `constants.js`, tests. *Done when:* correcting either level gives the same exp as a duel closed at that
  level; a correction followed by Reverse gives the award as it was.

### Duel 13 — Remove the old code

On the shelf: D1a (see "Finished on the shelf").

Three parts, each its own pull request.

- **Part 1: the parser moves (built 2026-12-21).** `getDuelData`, `parseInitiative`, `parseDuel` and `generateTranscriptFromData` are now in
  `types/duel/parse.js`, unchanged. (`read.js` used it too, until part 3.)
  `generateTranscript` and `generateTranscriptFromLog` stayed behind: only the `duel.transcript` button uses them, and no post shows it, so
  they are deleted in part 3. Tests are in `duelParse.test.js`.
- **Part 2: a duel that can't be awarded stays open (built 2026-12-21).** It is the next point below. How it works:
  - `makeAward` in `funcsDuel.js` calls `createDuelAward` (`shadow.js`) after the last question and before anything is posted. `createDuelAward` now gives
    `{ award }` or `{ problem }`, the reason in plain words. With a problem, the reply is "Duel Not Closed" and nothing is posted.
  - The live result and the new one giving different amounts counts as a problem too, until part 3 removes the old maths.
  - Then: the transcript, its id put in the award, the approval post, and only then the scene break. The approval post is sent with its buttons,
    in one go (`attachButtons` and `postApproval` are gone).
  - If the approval post can't be sent, the duel stays open, with a transcript that is posted again next time. If the scene break can't be sent,
    the approval post is deleted, so that the duel can't be awarded twice.
  - The 1v1 check (`verifyParticipants`) also holds from the message menu, and replaces `describeMissingPCs`. This refusal is only told to
    whoever closed the duel, as `/duel` always did, not to the debug channel.
  - **Abort instead (decision 62).** `offerDuelAbort` shows why the duel can't be closed and asks: Abort Duel or Leave Open (`askAbort` in
    `closingPrompts.js`). Offered when it isn't a 1v1, has no or too little roleplay, can't be awarded, or its approval post can't be sent. The same people
    can answer as for the winner question (`buildAnswerFilter`): for `/duel` its players, whoever ran it and staff, and from the message menu only the
    moderator. No answer leaves it open. Not offered for a test, or while the initiative is still active.
  - **Search limit.** `parse.js` now searches 1,000 messages (`SEARCH_LIMIT`), back from the end or forward from the initiative post. Both
    stopped at 500, because the 1,000 was passed in the wrong place. A longer duel was not found, or its transcript was cut short.
  - With the setting `off` or `shadow`, duels still get a post without a file, until part 3.
- **Part 3: the old code goes (live, 2026-12-22).** The points below the next one. How it turned out:
  - **`shadow.js` is gone.** `createDuelAward` is now in `types/duel/award.js`, without the comparison. Scene 1 can take the comparison from the last
    version, `git show 85f7215:utilities/awards/shadow.js` (`compare`, `post`).
  - **Amounts come from one place,** `calcDuelExp` in `rules/exp.js`, for the award and for the posts (`calculateExp` in `funcsDuel.js`). What the
    comparison also caught, a level that changed while the players were asked, cancels the closing with "Duel Canceled" and what changed
    (`findNewLevels`). It isn't an error, so the debug channel gets nothing and aborting isn't offered (owner, 2026-12-22).
  - **A duel is read only once (owner, 2026-12-22).** `read.js` read the messages again for the award, which only the comparison needed: the
    same parser on the same messages gives the same result. It is gone. `funcsDuel.js` passes on the rounds and everyone in the initiative
    (`combatants`), and `award.js` makes the award from that (`addDuelCharacters`, `checkParticipants`, `setOutcome`), with the confirmed winner.
    The levels are still looked up again, for everyone: that also catches someone who was left out and got a level meanwhile, which is
    refused as not a 1v1. A character on record for another player than was confirmed is refused as `DUEL_CHANGED`.
  - **`onClosed` and `makeAward` are gone,** as only shadow mode and the setting needed them.
  - **The setting is still in both configs, unread.** `/expcap` always takes duels from the cap record.
  - **Posts without a file:** any button answers privately that it has expired (`COMMON.BUTTONS_EXPIRED` in `replies.js`).
  - **The four old buttons are gone everywhere,** also from `getDuelDecisionLabel` (decided 2026-12-25): no old post that matters still needs them.
    The code for waiting posts with old buttons, and for a decision with one that was cut off, was removed on 2026-12-25: no such posts are left (owner).
    A button that `duelButtonActions` in `cmd_EndDuel.js` doesn't list now does nothing.
  - **The note** goes after the transcript, or after the Data link on older posts (`NOTE.FIELDS_ABOVE`).
  - An approval's `decision` in `award.json` has no `reason` any more. It was always null, except with an old button.
  - From `promptUtils.js`: `promptUserInput`, `promptUserInputOption` and `promptUserReaction` are gone.

- **First, a duel that can't be awarded stays open (decision 61).** `processLockedDuel` posts the transcript and the scene break before
  `sendDuelApprovalPost` makes the award, so a failure there would leave a closed duel that nobody can approve. Make the award first, and stop
  before anything is posted if it is refused or breaks. The transcript's id is only known once it is posted, so it is added to the award
  afterwards. Check for a 1v1 before asking who won: picking the third of three characters crashes today. If the file can't be attached, there
  is no post without one to fall back on, so the approval post has to be sent before the scene break. *Done when:* a refused duel posts
  nothing in its channels, the debug channel has the reason, and closing it again works once the cause is fixed.
- **Delete old duel approval code.** After a week `on`, remove the
  old approval/encode functions from `funcsDuel.js` and the old customIds from `cmd_EndDuel.js`. Pure
  deletion PR.
- The exp log's "DM Comment" field and "Exp reduced to …% pre-cap" lines go too, with the four old buttons that are the only ones to show
  them. A DM's reason is the note (decision 48) or is kept in the file (Edit).
- The exp table goes, both the old copy in `expUtils.js` and `PARITY` in `constants.js` (owner, 2026-12-22). Every row was 75% and 25% of the
  limit for the loser's level, so `calcDuelExp` now works it out from `CAP.DUEL.EXP` and `SHARE.VICTOR`, as gold does. The winner's part is rounded
  and the loser gets the rest. Nobody's exp changes: `duelMaths.test.js` has the amounts written out (`PAID`).
- Shadow mode for duels goes too. The settings and shared leftovers go in Finish 1.

### Duel 14 — Warnings for DMs

On the shelf: 1e and D1b (see "Finished on the shelf").

Together with Scene 8, in five parts (proposed, see `plan_awards.md`). **Part 1 is built (2026-12-28; to be run on Replit and in DEV):**

- `issues.js` puts the warnings and notes on the approval post, and `ISSUE` in `constants.js` says what each code means. Only the codes that are used are there. Scenes will use the same in parts 4 and 5.
- `findDuelIssues` in `types/duel/award.js` works out which ones a duel has, once, when it is closed. They describe the closing, so Edit doesn't change them.
- Edit writes the characters' fields again. `placeIssues` then puts the lines in the characters' fields back. The warnings and notes in the description stay as they are.
- The players still see who was left out in the question they confirm (Duel 4), in its own words.
- Each character's HP was on the post already (Duel 4).

**Part 2 is built (2026-12-28; works in DEV, owner, 2026-12-29):**

- From the message menu, a pinned initiative and missing roleplay no longer stop the closing (`processDuel` in `funcsDuel.js`). They become `SOURCE.ACTIVE_INIT`, and `RP.INSUFFICIENT` for both characters. The file's `roleplay` is then null.
- A duel whose combat hasn't ended is still refused, because it can't be read.
- `SOURCE.TRUNCATED` says what was only partly read. The search in `messageUtils.js` now tells whether it stopped at its limit (`truncated`). Scenes get it from the same place in part 4. For a duel, only messages up to the end of its combat count.
- A player who wrote nothing has `RP.INSUFFICIENT` in DEV too.
- Another duel that is still going on is found by its pinned initiative (`isActiveInitiative` in `parse.js`), and only by that: it is how Avrae tracks one (owner, 2026-12-28). `/duel` is refused for any pinned initiative post, ended or not, and no longer for other pins (owner, 2026-12-28). That pin gives no warning on a duel closed from the message menu. A combat can have another name than "Current initiative", so the post is recognized by its layout (`INIT_POST`).
- `nextBreak` in `parse.js` is the message of the first scene break or finished duel after the one that was read. With one, Close Officially is greyed out and there is no Abort (owner, 2026-12-29), and the roleplay is read around that message instead of the one that staff clicked.
- **Duels that were never marked as ended** (`SOURCE.UNMARKED_END`, owner, 2026-12-29). Avrae only marks the initiative post as ended, and unpins it, after sending the player who ran `!i end` a private report. If their DMs are closed, that fails, and the post stays pinned without "COMBAT ENDED". From the message menu, `findUnmarkedStart` in `parse.js` finds the post by the message that staff clicked, and Avrae's "Combat ended." shows that it is over. `/duel` stays refused by the pin.

**Part 3 is built (2026-12-29; works in DEV, owner, 2026-12-30):**

- The closing time is the embed's timestamp, which Discord puts at the end of the footer in each reader's own time zone (`setDuelApprovalFooter` in `funcsDuel.js`). An embed has only one, so the time of the decision is in the decision's field, as `<t:…:f>`, on its own line above who decided (owner, 2026-12-29).
- `getApprovalButtons` gets the award, and greys out Approve if `hasDuelRewards` in `record.js` says that nobody gets exp. Edit writes the buttons again too. Only exp counts, because gold is in the file but not paid yet. Duel 22 has to add it.
- The date in the exp log post's title stays on the server's clock, because Discord shows no timestamps in titles.

The warning list is §11. The ones for duels: closed by someone who didn't take part, closed from the message menu, initiative still active,
too little RP, characters left out, a winner picked by hand, and too many messages to read.

- Problems players can fix (active initiative, no or too little RP) stop a normal close. On a forced or automatic one they
  become warnings.
- **Duel closure attribution (manual closes).** After Duel 1. Record `closure` in `RESOLVE`; add `CLOSE.UNINVOLVED` and
  `CLOSE.FORCED`. No archive changes. *Done when:* a DEV `/duel` run by a non-participant shows the warning.

- **Also on the approval post (part 3):** each character's HP left, and the number of rounds (the award already has it in `meta.rounds`, but the
  shelf never shows it). The closing time shows in each reader's own time zone. The amount of RP stays for duels, as today; the shelf leaves it out.

### Duel 15 — Calcs and Inspect

On the shelf: 2b (see "Finished on the shelf").

Two private views, both in §9 and decisions 29 and 30.

- **Calcs** shows how each amount was worked out: the exp and gold pools, each side's share, DM changes, the daily cap in exp, and the RPP past it.
- **Inspect** shows how the duel was closed, and who did what and when, with each correction's reason (decision 49).
- *Done when:* both open without changing the award, and Calcs says so if the rules would now give other amounts.

**Live since 2027-01-01 (PR 299).**

- **Buttons:** `DUEL_DETAILS_ROW` in `constants.js`, a row of its own on every approval post, waiting or decided. Everyone who sees the post can use them.
- **`types/duel/details.js`** has both. They only read: no lock, and no record is saved.
- **Calcs:** the exp and gold to share, each side's share, the limit of their own level, exp set by hand, the daily cap in exp, and what they get. Before approval it says what Approve would give now. It uses the same function as Approve (`calcCappedDuelExp` in `types/duel/calc.js`), so the two can't differ.
  - `previewAwardCap` in `capTracker.js` looks at the cap without counting anything. For an approved duel it gives what was counted then. Once the record has cleared that day, the line about the cap is left out.
  - Exp over the cap is shown as not given, because RPP for it is on hold (Duel 23). Gold is shown as not given yet (Duel 22). Both pieces have to change these lines.
  - A change of winner or level isn't named here. The amounts already go by it, and Inspect lists it.
- **Inspect:** who closed the duel and from where, each correction with its reason, and the decision, oldest first. If not everything fits, the oldest corrections are left out, with how many.
  - Not shown, because the file doesn't keep it: decisions that were undone or reopened, and corrections that were taken back. Keeping a history in the file was not built.
- Posts from before this get the two buttons at their next change.
- Tests: in `test/awards/closeDuel.test.js` ("Calcs and Inspect") and `capTracker.test.js`.

### Duel 16 — Travel button (dropped)

**Dropped on 2027-01-01 (decision 124).** Duels don't get this button. The rules below are kept because Scene 2 built the scenes' button by them. The number isn't used again.

Decision 24. Scenes already have this button and keep it in Scene 2.

- **Order (decision 63).** Scene 2 now comes first and builds this button for scenes, by the rules below. This piece then adds it to duels.
- **Travel button.** Scene and duel approval posts get today's scene Travel button (§16.24); tables don't.
  It comes from the travel command's own `attach.dmPing(channel)`, so its look, customId (`travel.dmtoggle:<role>`) and
  clicks stay entirely in `cmd_Travel.js`, which doesn't change.
  - **Built from the RP channel**, which the type's `travelChannel(award)` names: a scene's `sources[0].channel`, a duel's
    `sources[0].roleplay` (its source is the mechanics channel). A type without the hook has no button. Never `interaction.channel`: the post is redrawn after
    every action, and by then the interaction's channel is the approval channel, which would give a wrong button or none.
  - **As today:** in the first row; no button when the channel has no location.
  - **Unlike today, always clickable:** it is on the post in every status and is never greyed out, approved and rejected
    awards included.
  - The hook is tested on `_echo`, and the duel and scene types get theirs here.
  - If the button can't be built (channel deleted, lookup failed), the post is saved without it and the error is reported.
    It never blocks an action.

  *Files:* `dmMessage.js` (closing and every action build the post there), the types, tests. *Done when:* on a DEV scene channel the button does the same as
  the one on an old scene approval post; it is still right after a note, an override, and approve → undo, and still
  works while approved or rejected; a table award has no button.

### Duel 17 — Close a duel when its thread is archived

What is decided automatically is in §10.

- **Duel archive trigger.** New for duels: archive of a mechanics thread runs `Awards.close('duel',
  {auto:true})`; auto outcome or `DUEL.OUTCOME_UNRESOLVED` (block). *Done when:* an unresolved auto-closed duel has
  Approve disabled until `edit:outcome` sets the winner.
- **Calcs (Duel 15)** expects a winner, which every duel has until this piece. It then has to say that nobody won yet.

**Part 1, built 2027-01-01 on `duel_archive`, smaller than planned above.**

- There is no `Awards.close`, as for Scene 9. `threadUpdate.js` calls the duel command's `autoClose`, which calls `autoCloseDuel` in `funcsDuel.js`. It doesn't look at who wrote the last message, because after a duel that is usually Avrae. `getDuelData` finds no duel once there is a scene break.
- `isDuelMechanicsThread` in `channelUtils.js`: a thread in a duel's RP channel that isn't a roleplay thread.
- `postFinishedDuel` has the last steps of closing, for `/duel`, the message menu and archiving. It was part of `processLockedDuel` before.
- `closing.mode` takes the place of `closing.fromMenu`: 'command', 'menu' or 'archive'. `CLOSE.AUTO` comes from `findDuelIssues`.
- **Left open (decision 126):** `postDuelRefusal` posts `DUEL_ACTIVE` or `DUEL_PARTICIPANTS`. Nothing is posted in the thread, so it stays archived.
- `DUEL_ACTIVE` goes by the pin. So it also comes for a pin that Avrae left without the mark, as when the DMs of whoever ended the combat are closed.
- Tests: in `closeDuel.test.js` ("Closing by itself") and `awardDuel.test.js`.

**Part 2, built 2027-01-01 on `duel_archive`: duels without a clear winner.**

- Every `win` is null, which is how the file says that nobody has won. `getDuelSides` in `types/duel/calc.js` gives both characters in the order of the posts, with `isUndecided`. Approving, Edit and Calcs use it.
- While it is closed, the two characters take the places of the winner and the loser (`getUndecidedOutcome` in `funcsDuel.js`), so that the posts are made the same way.
- `DUEL.OUTCOME_UNRESOLVED` only says what the HP showed, so it stays once a winner is set. Approve is greyed out because nobody earns anything. `applyDuelDecision` also refuses a click that was on its way (`CLICK_REPLY.DUEL_DECISION.NO_WINNER`).
- **A draw from undecided** marks the first character as the winner, because approving needs both. That only matters for `DRAW.POOL` 'loser'.
- A correction from undecided has `from: null`. `restoreOutcome` in `reverse.js` goes by that.
- Tests: in `closeDuel.test.js` ("A duel that closed by itself without a clear winner").

### Duel 18 — Group duels: reading them

- The improved `INIT_REGEX`/`EVENT_REGEX` parser, checked against fixtures. Also fixes `GROUP_REGEX`, whose `g` flag can let
  the second of two "added to group" lines in a row into the transcript (found in Duel 13, which kept it).
- **Room for the note (decision 47).** A duel has one note, at most about 900 characters as shown, in its one exp log post. A
  group duel adds a field per character, so check that the largest group's exp log post still fits Discord's 6000 with a full
  note, and the 25-field limit. (The many-notes plans for this piece, measuring room and notes in Mongo, went with decision 47.)
- **Save more about who is omitted (decision 107).** `meta.leftOut` has only names. Save the player if known, HP, team and how much they wrote too, so that Duel 25 can bring them back. Files with only names stay readable.
- **The right player for a shared name (decision 60).** 1v1 duels have this gap today too. The initiative only gives names, and Avrae pings a
  player only on their turn. So the bot looks for a level record with that name and player, and if there is none, takes the first record with
  the name (`getLevelData` in `levelUtils.js`). That can be another player's character, if someone never had a turn or has no record. Instead:
  1. **A player known from a turn is never replaced** by someone else's record. If they have no record for that name, treat the character as
     having no level on record, which already suggests `!setup`.
  2. **Without a turn,** one record with the name settles it, as today. With several, take the player who wrote in the duel's roleplay, if
     exactly one of them did.
  3. **If that doesn't settle it,** ask when closing, with a menu of those players (as Duel 3's). Nobody can be asked when a thread is closed
     by archiving (Duel 17), so decide with the owner what happens then.
  - The lookup is in two places, `consolidateData` in `funcsDuel.js` and `addDuelCharacters` in `types/duel/award.js`. Both must give the same player.
    Leave `getLevelData` itself alone if other commands need it as it is.
  - Companions and monsters that share a name with a character are matched the same way, so check that a menu isn't asked for those.
  - *Done when:* with two players' characters of one name, the right one is found from a turn, from the roleplay and from the menu; a player
    with a turn but no record is told about `!setup`, and nobody else gets the award; a character with one record and no turn is still found.

**Built 2027-01-01 on `duel_group_read`.**

- `findDuelCharacter` in `types/duel/players.js` has the rules for the right player. `funcsDuel.js` and `award.js` both use it. `getLevelData` is as it was, and only `admincmd_CleanDB.js` still uses it.
- `consolidateData` lists who isn't clear (`unclear`), and `settleUnclear` asks with `askDuelPlayer` in `closingPrompts.js`. `award.js` never asks: a name that still isn't clear by then was answered with Nobody, so it is left out.
- **If several players have the name and none of them wrote any roleplay,** it counts as a companion or a monster, so that no menu comes for those. Without any roleplay at all it is asked. To be confirmed by the owner.
- **An archived duel** with an unclear player stays open, with `DUEL_PLAYER` in the debug channel. To be confirmed by the owner.
- **Reader:** the turn of an Avrae group gives the player to everyone in it who has none yet, if it names only one. With several, only the round is read. Each character has its Avrae `group`, if any. The text of a group's turn with several players is from memory of how Avrae writes it, not from a real message, so check it in DEV.
- `meta.leftOut` is now a list of `{ name, user, hp, maxHp, group, rp }`, with null for what isn't known. There are no teams yet, so it has the Avrae group. In older files it has only names.
- **Draws (decisions 128 and 129), added 2027-01-01.** `askWinner` offers `EDIT.DRAW_OPTION` if everyone is at 0 HP. `getOutcomeWithoutWinner` in `funcsDuel.js` gives a draw then, and otherwise an undecided duel, which only archiving uses. `setOutcome` in `award.js` marks `meta.draw`, with the first character as the winner underneath.
  Such a draw has no correction, so `restoreOutcome` in `reverse.js` takes the first character when going back to it. Edit's Recalculate still doesn't make it a draw: with both at 0 HP it stays unavailable, and Draw can be picked.
- **Room (decision 47), measured:** the exp log post with a full note fits up to 23 characters, which is Discord's limit of 25 fields, also with names of 100 letters (5475 of 6000). The approval post has more fields and fits 21 (Duel 19 part 2).

### Duel 19 — Group duels: teams and shares

- **Who won, and partial victory:** decision 130.

- **Archived group duels (decision 126).** Until group duels can be awarded, an archived one stays open with `DUEL_PARTICIPANTS` in the debug channel. From then on it must close like any other.

On the shelf: D1b (see "Finished on the shelf").

- Teams/multi-party exp (including `poolShare`, which is 1v1 only until then) with `SHARE` pool maths and partial victory behind a constant.
- Gold isn't shown yet. Team gold uses the same shares (§8.4) and is checked and shown in Duel 22.

**Part 1, built 2027-01-02 on `duel_teams`: the maths.** Apart from the rule for draws, nothing live uses it yet, because `checkParticipants` in `award.js` and `verifyParticipants` in `funcsDuel.js` still refuse more than two characters.

- `calcTeamRewards` in `rules/team.js` works out exp and gold for three or more, and `populateDuelRewards` uses it. It only needs `win`, `level` and `hp`, so there are no teams in the file: there is the winning side and everyone else. Duel 21 adds teams if they are still needed.
- A 1v1 keeps its own sums. There the loser gets the rest of the pool, where here each amount is rounded by itself, which can differ by 1.
- `SHARE.PARTIAL` is 50%. `PARTIAL_VICTORY.ENABLED` turns it off. Whether the losers have a partial victory goes by the exp limits, for gold too.
- **Draws (decision 131):** `getPoolLevels` and `calcTeamDrawPool` in `rules/pool.js` give a pool for each side, which are only different with `DRAW.POOL` 'opponent'. Calcs then has a line for each.
- **Part 2** has to keep Calcs from breaking on a group duel until Duel 20: `buildDuelCalcs` needs one winner and one loser.
- **Part 3** had to decide what a draw is if nobody was marked as a winner yet: see there.
- **Part 4** has to refuse more than `DUEL.MAX_CHARACTERS` in `constants.js`, which is 20 (owner, 2027-01-02). 21 would fit, see part 2. Until then nothing reads it, because more than two are refused anyway.

**Part 2, built 2027-01-02 on `duel_teams`: posts and decisions.**

- Everything that passes a duel on has `sides` in place of `winner` and `loser`: a list of everyone, the winning side first, each with `win` (null while nobody has won). `cleanData` in `funcsDuel.js` makes it when closing, and `getDuelSides` from the award. `getDuelSides` still gives the first winner and loser too, for Calcs and Change Outcome.
- `getDuelTitle` and `getMatchup` in `funcsDuel.js` put "(2 v 1)" in the titles of the summary, the approval post, the exp log post and a test, only with more than two characters.
- **"Who defeated whom" isn't shown.** With one winning side against everyone else, every winner defeated every loser, and the fields say who is which. To be confirmed by the owner.
- **Room, measured:** the approval post fits up to 21 characters, because of Discord's 25 fields: Links, Omitted, the note and the decision are fields too. With names of 30 letters and a full note, that is 5206 of 6000. Only with names of 100 letters and low RP for everyone is it 18.
- Closing still hands over one winner and one loser (`duelData.outcome`). Part 4 changes that.
- Tests: "Deciding a duel with more than two characters" in `closeDuel.test.js` turns the sample duel's file into a 2 v 1.

**Part 3, built 2027-01-02 on `duel_teams`: several winners in Edit.**

- With more than two characters, Change Outcome's second menu takes up to all but one of them (`max` in `askDuelEditDetails`). `who` is then a list. With 20 characters, Draw, Recalculate and Cancel, that is 23 of Discord's 25 options.
- Discord can't keep Draw or Recalculate from being picked together with names, so `getPickRefusal` in `edit.js` refuses that, without asking for a reason. Cancel together with anything cancels.
- **Draw:** whoever was marked as the winner before says who fought on which side. While nobody was (undecided), Draw is refused, and the menu says to pick one side as the winners first. To change the sides of a draw, pick the winners, then Draw again. A 1v1 works as before.
- **Recalculate** uses `findWinnersByHp` in `calc.js`: everyone standing, if someone isn't. The archived duels of part 4 go by the same rule.
- A change's `from` and `to` in `corrections` are a list of names if there are several winners. A change that ends a draw also has `markedWinners`, so that Reverse brings the same sides back (`restoreOutcome` in `reverse.js`). Inspect names the first three winners (`INSPECT_LIMIT.WINNERS`).
- Tests: in the same section of `closeDuel.test.js`. "Editing" a real group duel waits for part 4.

### Duel 20 — Group duels: Calcs

- The Calcs breakdown for team maths: exp here, gold with Duel 22.

### Duel 21 — Group duels: the team editor

- The team editor, after Duel 19, at closing and as `edit:teams` on the approval post. Move a player (with all their
  characters) to another team or Solo, or reset to the teams first detected; there must always be at least two. Then the
  winner is picked again and everything is recalculated. `edit:outcome` can then name more than one winning team, as long as
  one team lost (several winning characters can be picked since Duel 19). Adds `DUEL.MANUAL_GROUP`. *Done when:* a 2 v 1 fixture can be changed to 1 v 1 v 1 with two winners and back,
  with the first amounts restored.
- Change Outcome's second menu says "Select the Winner(s)" (owner, 2026-12-21): done in Duel 19, `EDIT.OUTCOME_TEAMS`.

### Duel 22 — Gold

On the shelf: 1c and D1b (see "Finished on the shelf").

The rules are §8.4: the gold limits per level, the 75% / 25% split and how the daily cap scales it.

- Approve is greyed out by exp alone until now (`hasDuelRewards` in `record.js`, Duel 14 part 3). Gold has to count too.
- The exp log's footer tells players to record it with `!coins`, and exp with `!xp`.
- The exp log also gets links to the roleplay, the duel and the transcript, and pings only players who got something. Today it pings both.
- `AWARD.NO_REWARD_TABLE` warns if a level has no gold value (§11.2).
- Group duels come first, so this covers them too: each side's gold is split by the shares in §8.4, partial victories included, and Calcs shows it.

### Duel 23 — Exp past the daily cap (on hold)

On the shelf: 1d and 2a-2 (see "Finished on the shelf").

**Not decided** (decision 35). Settled together with gold. Until then nothing is paid for exp past the cap, and it is lost as today.
**Scenes pay it, without a limit** (Scene 7 part 6, decision 92). The same may fit duels and tables.
Duel 6 still records how much didn't fit (`overflowMult`), but pays nothing and tells nobody it becomes RPP.

If it is paid as RPP, the maths is §8.2 and the payments are "Payouts" in §7:

- DMs see the RPP as "projected" before approval. Players see it next to the exp in the log, with the daily cap below it.
- *Done when:* the examples in §8.2 come out; a payment is made once and taken back once, also after a crash; DEV only logs.

### Duel 24 — Cap waiver

The rules are in §8.2 and decision 23.

- **Cap waiver.** Until then, Staff have only the `/expcap` reset, which frees the whole day. Lets Staff give a player the exp
  of one session regardless of the daily cap (§8.2, §16.23).
  - **Maths.** `rules/caps.split` takes the waiver and returns `waivedMult`; `ratio` covers applied + waived, so gold and
    loot follow the exp. An amount larger than the excess waives only the excess.
  - **Ledger.** `waivedMult` is saved on the contribution (default 0, so existing records need no migration), and
    `writeResult` works from it, so a resumed approval gives the same result. `sumDayCapUsed` still adds up `appliedMult` only.
  - **Action.** `cap` (§9), with its questions in `approvalPrompts.js` and the change in `edits.js`. ACTIONS gets a `role` option,
    checked before anything is asked. The button joins the second row (Discord allows five per row; this is the fifth).
  - **Views.** DMs see "Cap waived: all" / "Cap waived: up to 1x" on the entry, and Calcs shows the waived mult as its own
    line. Players see only the resulting amounts.
  - **Kept and cleared.** The waiver survives undo, reject and reopen, like an override. It belongs to the character it
    was given for: assigning the entry to someone else (`assign`, Scene 5) clears it. Whichever of Scene 5 and Duel 24 lands second adds
    that rule.

  *Files:* `rules/caps.js`, `capTracker.js`, `rewardLedgerSchema.js`, `record.js`, `approvalPrompts.js`, `edits.js`, `approval.js`,
  `render.js`, `details.js`, `constants.js`, tests. That is over the six-file limit: split into Duel 24 part 1 (maths, ledger, record)
  and Duel 24 part 2 (action and views) if it passes ~400 lines. *Done when:* the three results in the §8.2 example come out, projected
  and approved; another session on the same day gets the same split with and without the waiver; with no waiver every
  existing result is unchanged; undo takes it all back and approving again gives the same result; a DM without the Staff
  role is refused and nothing changes; gold scales with exp on a duel.

### Duel 25 — Skip, and adding a character

Moved here from Duel 12 (decision 57). After group duels (18-21). Waiting awards only.

**Scene 7 part 1 comes first (decision 63)** and builds Skip / bring back for scenes, by the rules below. This piece then adds it to duels, and
adds adding a character.

- **Skip / bring back** (Staff, Moderators and Builders, decision 51; every type). Sets `skipped`. The entry stays on the post, marked as
  skipped, and the type's `calculate`, the ledger and payouts leave it out. The other entries are worked out as if it weren't there. A duel
  left without two sides gets `DUEL.OUTCOME_UNRESOLVED`, so it can't be approved.
- **Adding a character** (Builder only, as decision 50 says for Raw). How the Builder enters it is to be worked out here, as duels have no
  Raw (decision 59). A second entry with the same player and character is refused.
- **Adding someone from the Omitted list (decision 107).** For everyone who may edit. The other way of adding, above, is only for someone who wasn't in the initiative.
  - Unlike a skipped entry, an omitted one has no level, and often no known player, so it can't just be switched back on. `getLevelData` is asked again. If it finds nothing, the DM picks the player and one of their characters, as Change Player does in scenes.
  - **What has to be saved for it:** `meta.leftOut` has only names today. It needs the player (if known), HP, team and how much they wrote. Duel 18 saves that, because it changes the reader anyway. From a file with only names, the DM picks the player, and the rest is
    shown as unknown.
  - Then everything is worked out again with the new entry: the teams' shares, the cap and the issues. The name leaves `meta.leftOut` and the data of `DUEL.LEFT_OUT`, so `placeIssues` has to write that field again, which it doesn't today: it leaves a field that is there. The change is noted in
    `corrections`, so that it can be reversed.
  - They join the team they were in. If the initiative doesn't show it, the DM picks one.

  *Files:* `record.js`, `edit.js`, `approvalPrompts.js`, `approval.js`, `capTracker.js`, `reverse.js`, tests. *Done when:* a skipped entry is neither charged
  nor paid and its amounts come back when it is brought back; an added participant is approved and undone like the others; someone from the Omitted list can be added after `!setup`, or as another of the player's characters, and leaves the list.

### Scene 1 — Shadow mode

On the shelf: 0b and 1c (see "Finished on the shelf").

**Three pull requests, as in `plan_awards.md` (confirmed 2026-12-22).** Where the older points below differ, that file counts:

- **Part 1, the auto-close fault (merged 2026-12-22, PR 277).** `consolidateData` sets a merged row to `undefined` in the array it is given. `autoCloseScene` passes its own
  array to `sendDMApprovalMessage` and then to `generatePlayerConfirmEmbed`, which reads `x.level` of that row and throws, before the scene
  break is sent. Give the summary a consolidated copy with `assignExperience`, as `processScene` does. The copy is made before the DMs' post,
  which also cuts `daily` to three days. The scene break is sent in a `finally`, so a failed summary can't leave it out. Also await the summary posts, so that
  the scene break always comes last. `menuConcludeAuto.js` (DEV only) passes the channel where
  `autoCloseScene` expects a message, so it failed: pass the message it already fetched. It also
  passes `force` (owner, 2026-12-22), which skips the owned channel check; `threadUpdate.js` doesn't. Tests: `closeScene.test.js`.
- **Part 2, the move (merged, PR 278).** `processData`, `processCharData`, `consolidateData` and `assignExperience` go to `participants/roleplay.js`;
  `assignUnknownUser`, `constructLevelQuery` and `assignUnknownCharacter` to `participants/prompts.js`, as `awards/closingPrompts.js` would pass 400
  lines with them. `interactionTimer` goes: the only line that used its total is commented out. The values for NPC and Skip, the name match,
  the shortest roleplay and an NPC's RPP are `LEVEL` and `ROLEPLAY` in `constants.js`. **Left alone, for a later scene piece:** `assignUnknownUser` accepts a player who
  isn't on the server.
- **Part 3, the comparison (merged, PR 278).** `runShadowIfEnabled` in `funcsScene.js` calls `shadowScene` (`types/scene/shadow.js`) after the scene break, and
  for `/scene` after the unlock. It gets a copy of the characters from before the approval post is made, because making it changes them. The old side
  is what an approval would pay before the cap: `calculateRoleplayExp(level, mult)`. `CAP.SCENE` and `MULT.SCENE` are added to `constants.js`.
  An NPC's RPP is compared too. **Moved to Scene 2 (owner, 2026-12-22):** the scene's award (`createAward`, `checkAward`). `record.js` expects a
  winner and HP, and refuses the level of a skipped character, so it has to learn about scenes first. `CAP.SCENE.DAY_MULT` comes with Scene 3.

The older points:

- **Extract shared identify (refactor only).** Move `processData` / `processCharData` / `consolidateData` /
  `assignExperience` and the character prompts into `awards/participants/roleplay.js` (+ `prompts.js`).
  `funcsScene.js` calls the moved code; `roleplayUtils.js` becomes a re-export. *Done when:* golden tests and a
  manual `/scene` in DEV give identical results.
- **Scene type definition + shadow.** `types/scene.js` (`calculate` = `rules/mult.hybrid` with `MULT.SCENE`, NPC rpp, `travelChannel`; merging at closing fills each entry's `parts`, §5);
  `cmd_EndScene.js` uses the flag. *Done when:* shadow diffs show only the intended
  changes (RPP paid at approval instead of at render).
- **Split `constants.js` (refactor only).** Before Scene 1, because scenes add a lot of text and issues and the file is near the
  400-line limit. Move `TEXT` to `text.js` and the issue catalog (`SEVERITY`, `ISSUE`, `issueDef`) to `issueCatalog.js`; numbers and enums stay.
  Both stay frozen. *Files:* those three and the `require` lines of every file that uses them, so it is over the six-file limit
  on purpose: nothing else may change in it. *Done when:* smoke and all tests pass with no test changed except its `require` lines.
- **One fake Discord for the tests.** Before Scene 1, which would otherwise add a fourth. `approval.test.js`, `pipeline.test.js`
  and `duel.test.js` each have their own stand-ins for channels and messages; move them to `test/awards/helpers/discordHelpers.js`.
  Tests only. *Done when:* the same tests pass, and those three files build no channels or messages of their own.

### Scene 2 — The award file

As Duel 5, with the data model in §5. **Four parts, as in `plan_awards.md` (2026-12-23).**

- *Part 1, the file (built; tests pass on Replit, 2026-12-23):* `createSceneAward` in `types/scene/award.js` makes the award, and `attachAwardFiles` there puts it on the posts. `funcsScene.js` calls both
  from `sendDMApprovalMessage`, which `/scene` and auto-close share.
  - A scene's character has `names` (what they posted as), `rp: { posts, length, days, dates }`, and rewards `xp` and `rpp`. No `win`, `hp` or `gp`. The level is
    `LEVEL.NPC` or `LEVEL.SKIP` for an NPC or a skipped character, instead of the `npc` and `skipped` of §5. `parts` comes with Scene 7, which is the first to use it.
  - The award is compared with the live result first (`compareSceneRewards` in `shadow.js`). If they differ, there is no file, and the comparison is posted with the data.
  - A scene with several approval posts has one award per post, with the characters shown on it: the posts are approved separately, as today. This
    replaces the single file on the last page (§6) until the owner decides otherwise.
- *Part 2, the buttons (built; tests pass on Replit, 2026-12-23):* `types/scene/approval.js`. `cmd_EndScene.js` sends it the clicks on posts with a file. Others use the old handlers.
  - `sendPlayerAwardLog` in `funcsScene.js` makes the exp log post for both ways. It still pays RPP and uses up `dailyExp` while it does.
  - An approval has a `rewardStatus` record. Cut off after the exp log post: the next Approve or Reject finishes it. Before: Approve refuses, as nobody knows what was
    given, and Reject ends it. Scenes 3 and 4 make each step repeatable, so that it can carry on instead. The record needs no `type`: the button's
    command says it.
  - A rejection and Undo have no record: they give nothing, and can be clicked again.
  - The file gets `decision: { button, by, at, log }`, and a rejection's reason as the note. `applied` comes with Scene 3 (decision 70).
  - The Note button (decision 67) uses `notes.js`, which now serves both kinds, by the first part of the button's id. Approval posts keep room for a note, so a long
    scene may be split a little earlier.
  - Travel is kept as it is on the post, instead of being built again. So it can't fail, and it stays right.

- Teach `record.js` about scenes: no winner or HP, and characters who are NPCs or skipped (moved here from Scene 1 part 3).
- It must also cover scenes that are closed by archiving the thread, which the bot already does. Otherwise those would stay on the old flow.
- The Travel button stays, and is always clickable (decision 24). It is built here, by the rules under Duel 16, which was dropped later (decision 124).
- **Assign NPC XP and Edit must keep working on posts with a file (decision 63).** Today `handleNPC` and `handleEdit` read the data link
  (`retrieveData`), which this piece removes, and their replacements only come with Scene 5 and Scene 7 part 1. How to bridge that is to be
  worked out in this piece's steps, for the owner to review. *Done when:* on a new post, a DM can change an entry's character, make it an NPC
  or skip it, and a player can assign an NPC's exp or take RPP, as today.
  - *How it works (part 3, built):* `getSceneFromAward` turns the file into the list that the old code reads from the links. `askCharacterReassignment` in `funcsScene.js` asks the old
    questions for both kinds of post, and `types/scene/edit.js` works out and saves the result for a post with a file. The post isn't locked while a DM
    is asked, so it is checked again before saving.
  - Edit's first menu shows "RP as …" under a character who was played under another name, for both kinds of post (owner, 2026-12-25; `describeRpNames`).
  - Assign NPC XP still changes only the exp log post, not the file. It keeps a `rewardStatus` record under the exp log post's id while it gives the exp or
    RPP. Undo deletes a leftover one.
- Owned channels are still skipped when archived (§10).
- **If the DMs' post can't be sent, the scene stays open (decision 64, part 4).** Today's code only logs the error and the scene still gets its break, so its RP is never
  reviewed (`/scene` and auto-close). The debug channel gets a link to the channel, and to the scene's last message if it is known.
  *Built:* `sendSceneApprovalPosts` in `funcsScene.js` sends every approval post, with or without a file, and deletes those already sent if one fails.
  `sendSceneBreak` does the same if the break fails. A post that can't be deleted is reported, so that a DM can do it by hand.
- Questions use the helpers from Duel 2. `/scene` already passes the interaction, so nothing else has to change for that.
- Reject uses the shared reason menu from Duel 8 (decision 39), with the same choices as the scene menu today.
- **Failures are reported.** Auto-close reports whatever stops it (part 1, `autoCloseScene`). `/scene` does the same from part 4 on, but not for refusals such as
  Cancel, a locked scene or a wrong channel.
- **The same test features as duels (decision 65).** "Officially or as a test" from the message menu, and in DEV Send Approval, the `private`
  option and the Break button (part 2). *Built in part 4:* `askCloseType` in `closingPrompts.js` serves both types. The Day Back button comes with Scene 3, because until then the cap goes by when the post was sent.

### Scene 3 — Cap record and Undo

As Duels 6 and 7, with a daily cap of 3 (§8.1, decision 2). Scene and table exp rounds to 10 (decision 21). DEV posts get the Day Back button (decision 65).

**Three parts, as in `plan_awards.md` (steps agreed with the owner, 2026-12-24).**

- *Part 1, approving (built 2026-12-24; tests pass on Replit):* `countSceneAgainstCap` and `takeBackSceneRewards` (named `refundSceneCap` until Scene 4) in `types/scene/approval.js`.
  - `CAP.SCENE.DAY_MULT` is 3, and `countAwardAgainstCap` in `capTracker.js` is called with the type `'scene'`. `earned` is the character's `mult`, which is already a share of the level's
    limit. The exp given is `reward.xp.calc` × applied / earned, rounded to 10. Only characters with a level and some exp are charged.
  - `approveScene` charges first, under the approval post's id and `award.loggedAt`, and hands the result to `sendPlayerAwardLog`. `generatePlayerXPField` calls
    `updateDailyExp` only when it gets no such result, so for posts without a file.
  - A `rewardStatus` record without an exp log post no longer always means `CLICK_REPLY.SCENE_DECISION.RPP_MAY_BE_PAID`. If nobody in the award has RPP (`reward.rpp.calc`), the approval
    carries on: `countAwardAgainstCap` gives back what it counted before. With RPP it stayed `RPP_MAY_BE_PAID` until Scene 4, which can tell whether it was paid.
  - A stop in the instant between sending the exp log post and noting it would post it twice, as for duels (Duel 7, part 4).
  - `/expcap` reads a scene's total from the record while `FEATURES.AWARDS.SCENE` is `"on"`, and from `dailyExp` otherwise. Staff's reset frees both.
  - Day Back for scenes is `backdateScene`. It shares only `formatCapDay`, now in `time.js`. "Log Your Rewards", with the cap's reset, is `buildLogRewardsField` in `posts.js`, for duels too.
  - Reject on an approval that was cut off before its exp log post calls `takeBackSceneRewards`, as the cap may have been counted. Undo calls it too; part 2 makes it find NPC exp.
- *Part 2, Undo and Assign NPC XP (built 2026-12-25; tests pass on Replit):* `countNPCAgainstCap` in `types/scene/approval.js`, called by `assignNPC` in `funcsScene.js`.
  - **Assigned exp is a contribution of its own.** It is kept on the receiving character's record, but its `pid` is the NPC's (`user:npc name`), as in §7. So `countAwardAgainstCap` takes
    an optional `pid`. Without that, a character who was in the scene already has an entry for this award, and the second would be
    ignored as counted before.
  - `earned` is the merged mult minus the mult the character had, as the exp is today. It counts on `award.loggedAt`, not the exp log post's date.
  - **`refundAwardCap` finds entries by the award,** in all records of each of its players (`store.loadPlayerCapRecords`), on any day. The questions offer only the player's own characters, so this finds
    an assigned NPC's entry too, without saving the assignment in the file. `countAwardAgainstCap` also looks for an old entry on any day. Both are needed for the move to UTC:
    entries keep the day key they were saved under, and a session closed between midnight and 6:00 UTC now gets the next day's.
  - `undoScene` releases before it deletes the exp log post. Every step can be repeated, so it still needs no record of its own.
  - Assign NPC XP on a post without a file keeps using `dailyExp`.
  - `countNPCAgainstCap` locks the approval post while it counts, and reads the file again. If the scene isn't approved any more, or was approved again with another exp log
    post, nothing is counted. Otherwise an Undo while the player is choosing would leave cap used for a scene that isn't approved.
  - What the character already had is worked out from their own entry and the NPCs given to them earlier. Before, a second NPC given to a character who wasn't in the
    scene used the cap for the first again. The exp log post shows what it said before plus what the NPC added, both after the cap.
- *Part 3, UTC, `/expcap`, Staff's reset and the reset message (built 2026-12-25; tests pass on Replit):* the four points below.
- **`applied` in a scene's file (decision 70).** Approving saves `reward.xp.applied` with the decision, in the same edit, and Undo deletes it, as for duels. The cap record drops
  the amount after `LEDGER.DAYS_KEPT` days, and Duel 15 (Calcs and Inspect) and Finish 3 (the cap check) will want it. Exp that a player assigns from an NPC later isn't in it: until
  Scene 5, that is only in the exp log post and the cap record.

- **The reset moves to midnight UTC (§16.42).** Once scenes are on the cap record, `TIME.OFFSET` becomes 0 for both types at once. Tell
  players beforehand: the day of the switch is 6 hours shorter. *Done when:* duels and scenes reset at midnight UTC, and `/expcap` and the
  exp log posts show it.
- **`/expcap` shows totals and one reset (decision 68).** Each character has one line per type with the day's total, read from the record, also on past days. As both
  types now reset together, the reset is shown once for the whole view and not under each line (built with part 1). A scene line from the old cap keeps its own reset, as that differs. *Done when:* the totals and the one reset are right
  for today and for past days.
- **Staff's reset asks what to reset (decisions 69 and 72).** A first menu lists the characters with exp today, and several can be picked. Then a second menu asks what to reset
  for them: Duels, Scenes, Both or Cancel. It offers only types that one of them has exp for, and Both only with both. Cancel in either menu goes back to the plain view.
  - Discord can't disable single options in a menu, so what has nothing to reset is left out. When nobody has exp today, the Reset button is off.
  - `resetDayCap` in `capTracker.js` gets the types to free. It marks only today's entries of those types, as before.
  - The old `dailyExp` records are deleted for the same types only. In DEV their scene type is `scenedev`, not `scene`.
  - The first menu stays under the second question, with the picked characters marked in it. The answer reads them from there (`getPickedChars`), because an id has room for only 100 letters.
  - In `cmd_ExpCap.js`: `resetChoices` has the choices, `buildResetMenus` makes both menus, and `resetCharCap` does the reset. The Remove menu has the same Cancel.
  - Tables get their own option in the second menu with Table 2, when `/expcap` gets a table line.
  - *Done when:* each choice frees only its own types, Cancel frees nothing in either step, and an award approved before the reset can still be undone.
- **Remove asks first, and at most 24 characters are shown (decision 71; built 2026-12-25, tests pass on Replit).**
  - A player may have 15 characters, but a replaced one can leave an old record behind that the bot doesn't know is stale. Discord allows 25 fields and 25 menu options, and the
    help text and Cancel take one each. With 25 or more characters, `/expcap` failed. `pickShownChars` now keeps the 24 of the highest level, and the help text says how many aren't shown.
    Removing one brings the next into view. A name on record twice is listed once, because Discord refuses a menu with the same option twice.
  - Picking a character to remove asks "Remove X?" with Remove and Cancel (`askToRemove`). Only `delete.yes.<character>` deletes the record. The cap record stays, as before.
  - *Done when:* 25 or more characters open in the view, both menus and both questions, and nobody is removed without the second click.
- **The reset message (decision 43; moved here from Scene 5).** A new timer in `handlers/timers/`, which `bot.js` loads by itself, posts at each `time.getNextCapReset`: the daily
  caps have reset, and when the next reset is, as a Discord countdown. The channel is `chan.xpLog`, or `debug.xpLog` in DEV; both settings exist already. No ping.
  - It plans only the next midnight and does nothing at start-up, so a restart can't post twice. If the bot is down at midnight, that message is left out.
  - A timer can fire a moment early. The next run is therefore worked out from the reset it was planned for, not from the time it fired.
  - A message that can't be sent is reported in the debug channel, and the next one is still planned.
  - It is `handlers/timers/capReset.js`, made from the shelf's `resetJob.js` without its clean-up, which comes with Scene 5. Resets that were missed because the timer
    went off very late are skipped.

### Scene 4 — RPP paid on approval

On the shelf: 1d and 2a-2 (see "Finished on the shelf").

RPP is paid on approval, never while a message is being built. This covers the RPP scenes already pay for NPCs. RPP past the cap is
added only if Duel 23 is decided that way. The payment code ("Payouts" in §7) comes with this piece, as Duel 23 hasn't been built.

**Two parts, as in `plan_awards.md`.**

- *Part 1, Approve, Reject and Undo (built 2026-12-25):*
  - `payout.js` has `payAwardRpp`, `takeBackDecidedRpp` (Undo) and `takeBackNotedRpp` (Reject after a cut-off), simplified from the shelf. It pays only if the config says `PRODUCTION` and not `DEV`. In DEV a payment is only logged,
    but it is noted as if it was made, in DEV's own cap record.
  - The note is `rppPaid` on the contribution (`saveRppPaid` and `getRppPaid` in `capTracker.js`). An NPC has no contribution, so it gets one of 0, in a record under the NPC's name.
    `/expcap` shows only the player's characters, so it isn't seen there.
  - **The notes are cleared after `LEDGER.DAYS_KEPT` days, like all of the record,** so Undo doesn't depend on them (decision 73). `takeBackDecidedRpp` takes back
    `reward.rpp.paid` from the file, and lists whose RPP it took back in a `rewardStatus` record (`rppTaken`, action `'undo'`, kept under `undo-<post>`). The record is deleted once the file
    is saved. It has the time of the approval, so that one left over isn't used for a later Undo. Only a Reject after a cut-off relies on the notes, because the file doesn't say yet what was paid.
  - `giveSceneRewards` in `types/scene/approval.js` counts the cap, then pays, and the exp log post comes last. `takeBackSceneRewards` does the reverse, for Undo and for Reject after a
    cut-off: the RPP first, because the note goes with the contribution.
  - The file gets `reward.rpp.paid`, in the same edit as the decision, and Undo removes it. It is what Undo takes back.
  - `generatePlayerXPField` doesn't pay when it gets `isRppPaid`. Only posts without a file still pay there.
- *Part 2, Take RPP on the exp log post (built 2026-12-25):* `payNPCRpp` in the new `types/scene/assignNPC.js`, where `countNPCAgainstCap` moved too. Both lock
  the approval post and check that the scene is still approved with the same exp log post (`giveIfApproved`).
  - It pays with `payAwardRpp` under the approval post's id, then saves `reward.rpp.paid` in the file. Nothing else on the approval post changes.
  - If the payment fails, the `rewardStatus` record is deleted, so the player can click again. If saving the file fails, the record stays and later clicks are refused, as with exp.
  - Undo takes back what the file says, and any noted payment that is missing from the file because of such a cut-off.

### Scene 5 — NPC and Level 20 choices

On the shelf: 1c, 1d and the job from 2a-2 (see "Finished on the shelf").

The rules are §8.3 and decisions 13, 15, 18 and 75-80. **Agreed with the owner on 2026-12-25.** Two pull requests, as in `plan_awards.md`: parts 1-3 (NPCs, PR 284), then part 4 (Level 20s, PR 285). Both are on `main` since 2026-12-26. Part 4 renamed `assignNPC.js` to `assignExp.js`, `chooseForNPC` to `chooseForEntry` and `refundNPCCap` to `refundEntryCap`; the parts below use the older names.

- *Part 1, the nightly clean-up (moved here from Duel 6, §16.40; built 2026-12-25, tests pass on Replit).* Added to Scene 3's reset timer (`capReset.js`): at midnight UTC (`time.getNextCapReset`), and at start-up, it removes cap days older
  than `LEDGER.DAYS_KEPT` and deletes records left empty (§7). The reset message is still not posted at start-up. *Done when:* old days go at the next midnight and at start-up, and starting it twice leaves one timer.
  - It is `clearOldDays` in `capTracker.js`, with `loadAllCapRecords` and `deleteCapRecord` in `capRecordDB.js`. A record that an approval saves at the same moment is left for the next night. A fault goes to
    the scene debug channel, and the next clean-up does what is left.
  - **An old day stays while something was added to it in the last `LEDGER.DAYS_KEPT` days.** Otherwise, approving a scene older than that and restarting halfway would clear the note of its RPP at start-up, and the
    next click would pay it again.
- *Part 2, the choice in the file (built 2026-12-25; tests pass on Replit).* `rules/reassign.js` from the shelf, simplified, and `types/scene/assignNPC.js`.
  - **As built.** `chooseForNPC` in `assignNPC.js` does all of it for a file with marks: it asks, saves the choice (`saveChoice`), and shows (`showChoices`). `types/scene/logPost.js` makes the exp log post's
    characters from the file, so approving also saves each earner's `cap` (`prevMult`, `appliedMult`). The first exp log post is still made by `funcsScene.js`; a test checks that both look the same.
  - **Order:** take back what an earlier try left (`refundNPCCap`, `takeBackNotedRpp`), count or pay, save the file, change the exp log post, remove the waiting note. The note goes last, so that Scene 6 can always
    find an entry that isn't decided in the file. If it finds a note whose entry is decided, it only has to remove the note.
  - **On the exp log post,** an NPC given to a character who already has a field is added to that field, which names everyone they were played as. There is no "Merged with previous" line any more.
    The button stays on the post, so that Staff can change a choice.
  - **Staff can already choose for a player** whose NPC still waits, as before. That is final for the player, as their own choice is (decision 80).
  - Characters of levels 0-2 aren't offered. A player who has no other gets a question with only RPP.
  - **Approving** marks each undecided entry as waiting in the file (`reassign`, §5), and writes its waiting note (§7). `clearOldDays` and `removeExpiredDays` must never remove a day with such a note. An entry that earned nothing has nothing to choose. An NPC whose player has no
    characters still gets RPP on approval, as today.
  - **A choice** is refused if the player's turn is used. Targets are the player's characters of levels 3-20. It works from the file: what the target already has comes from its own entry and the choices
    made before, not from the exp log post's text. It removes the note, counts the exp or pays the RPP on the close day, saves the file, and makes the exp log post again from the file.
  - **The file says what the choice gave,** so that it can be taken back after the cap record was cleared.
  - **No answer changes nothing (decision 79).** The question's footer must stop saying that Default is chosen after 30 seconds. While a scene is being closed, and in Edit, no answer still takes the default.
  - **Undo deletes the exp log post first (decision 75),** then takes back the RPP and the cap. A choice checks, with the approval post locked, that the scene is approved with this exp log post and that the
    post still exists. Otherwise nothing is given.
  - **Old entries (decision 78).** One without the mark takes today's way, in `assignNPC` in `funcsScene.js`, also on a post with a file.
  - **A deleted approval post (decision 77).** Today a click then ends in "Something went wrong". Tell the player that the scene's approval post is gone, and to ask a DM.
  - *Done when:* an NPC waits through approval without using the cap; it can go to a character in the scene, to one who wasn't, or become RPP; a second choice by the player is refused; no answer leaves
    it waiting; an Undo cut off after any step leaves no button that gives something, and the next click finishes it; an old post works as before.
- *Part 3, Staff (built 2026-12-26; tests pass on Replit, confirmed working by the owner 2026-12-27).* The same button lets Staff and Moderators choose for anyone, change a choice, or reset the player's turn. A choice or change by Staff is final for the player (decision 80); only a reset gives the turn back.
  - A change takes back what the old choice gave (only this entry, not the whole award) before it gives the new one. A reset is only the first half: the entry waits again, on the exp log post
    too, with its waiting note (decision 81).
  - **What the file keeps, and why.** `at` puts the NPCs of one character in order, because a later one only adds the difference. `cap` (`prevMult`: how much of the character's day was used before; `appliedMult`: how much of this
    fitted) shows `[Cap: total / limit]` on the exp log post again, and tells whether an NPC must be worked out again when another is taken away. The cap record can't be asked for that, as its old days are cleared.
  - **Several names (owner, 2026-12-26).** Someone who posted under several names and becomes an NPC, or is skipped, goes by one name: the one of their character if they posted as that, or else the first (`pickName` in
    `participants/roleplay.js`). Before, all their names were joined into one. The closest character is looked for by that one name too.
  - **Edit and the choice (owner, 2026-12-26; decision 82).** While a scene waits again after Undo, its approval post shows `Assigned:` under each NPC with a choice (`placeAssigned` in `award.js`). Picking that NPC in Edit
    forgets the choice, also when it stays an NPC. Edit has a Reset button beside Skip, for an entry that was edited or has a choice. An edited entry keeps what it was when the scene was closed (`original` in the file, a list), so
    Reset also splits entries that Edit merged. That is only the character and level, as the rest is still in the entry. A merge also keeps each one's names and roleplay, because the entry only has them together. Names that the bot merged while closing stay together: splitting those is Scene 7 part 2.
  - **Answers to Edit and Assign** show the character with the level (or NPC, or Skip for Edit), then a small line `-# - [Updated](link) by @who` (owner, 2026-12-26). The older routes in `funcsScene.js` keep theirs until Scene 10.
  - **As built.** `types/scene/choices.js` gives a choice, takes it back, and gives kept choices again on approval; `assignNPC.js` only asks and shows. A change saves the file twice: first with the entry waiting again,
    then with the new choice. So a cut-off never leaves the file saying that something was given while it was taken back. RPP is taken back by the amount in the file, with the same list as Undo (`rppTaken`), so also after the
    cap record was cleared.
  - **Other NPCs of the same character are worked out again when one is taken away.** They only got what they added to it, and what fitted under its cap, so without this the character would lose exp. This goes beyond "only this entry".
  - **The cap is the receiving character's,** at that character's level: their own exp and that of every NPC given to them share it (owner, 2026-12-26). An NPC has no cap.
  - Whoever may not choose any more is told what was chosen and by whom. Staff see the current choice in the question, with a Reset button.
  - **Older scenes find the right NPC too (owner, 2026-12-26).** `assignNPC` in `funcsScene.js` told some players that they had no pending NPCs. It looked for the name that the NPC posted under instead of its own, and used the
    place in the scene's data as the place on the exp log post, which differs when someone wrote too little. So a choice could also overwrite another player's NPC. `getLogFieldPlaces` gives the right place now. A post that
    was already overwritten isn't repaired.
  - Staff can also change choices for their own NPCs.
  - Undo keeps the choice, and approving again applies it. Edit keeps them for the entries that weren't picked, although it makes every entry again today. This part must come out
    together with part 2: without a reset, a player's mistake couldn't be corrected.
  - *Done when:* a change moves the exp or RPP exactly, also after a cut-off; a player's second choice is allowed after a reset; undo reverses it all, and approving again gives the same.
- *Part 4, Level 20s (built 2026-12-26; tests pass on Replit, basic testing in DEV done by the owner).* They wait like NPCs, with Keep: their own exp, counted against their own cap. An NPC's exp given to a waiting Level 20 of the same scene settles that entry as Keep (§8.3). Until this
  part is live, Level 20s get their exp on approval. *Done when:* a Level 20 uses no cap until the choice; all three choices work; a Level 20 who was paid before this part is never offered one.
  - **As built.** `needsChoice` in `choices.js` says who has a choice, and everything else goes by the mark in the file. Keep is stored as `char: 'keep'`, and `getReceiverName` gives the name. Default is Keep.
  - **A Level 20's own roleplay counts for them only once they keep it.** What else is given to them then adds the difference to that. The order of the choices says what each one adds, as for NPCs.
  - **Settling (§8.3):** `saveChoice` in `assignExp.js` keeps the Level 20's own exp first, then gives the other, and saves the file once. The question says it beforehand, and the answer has a line for each. Taking the other back later
    leaves the Keep; Staff can reset that too.
  - **On the exp log post,** a Level 20 who still waits, or took RPP, has a field of their own. If they were also given exp, that is a second field with the same name.
  - **A post without an award file** gives a Level 20 the exp on approval, as before, because nobody could choose later.
  - The live bot's code still makes the exp log post first. It gets an empty `capped` for a waiting Level 20, or it would count their exp in the old daily cap.
- **From the older plan, and not needed here:** a DM's `multOverride`, and `edits.recalculate`, which scenes don't have. Whichever piece adds them must keep a choice right.
- **Reset message (§16.43):** moved to Scene 3 (2026-12-24).

### Scene 6 — The choice deadline

On the shelf: 1d and 2a-2 (see "Finished on the shelf").

§8.3 and decisions 20, 77 and 83. **Agreed with the owner on 2026-12-26.** One pull request in two parts, as in `plan_awards.md`. Where the older plan below differs, "as built" counts.

- *Part 1, the deadline (built 2026-12-26; tests pass on Replit and in DEV).*
  - `time.getChoiceDeadline(closedAt)` is the reset at which the scene's day is `LEDGER.DAYS_KEPT` days old. `isPastDeadline` in `choices.js` compares it with now.
  - **Automatic RPP is `reassign.by: null`.** There is no `reassign.auto`: nobody chose it, and that is all there is to know. The file check only allows it for RPP.
  - `chooseForEntry` and `saveChoice` in `assignExp.js` refuse everyone after the deadline, for every entry of the scene, also one with a choice. It is checked again after the question, as the deadline can pass while that is open.
  - **A late approval** writes no waiting notes, gives choices from before an Undo again, and then RPP for the rest (`giveRppToWaiting` in `choices.js`, which part 2 uses too).
  - **On the exp log post (owner, 2026-12-27):** a pending entry says "Automatically awards RPP on <date and time>". This replaces the longer text in §8.3. Once converted: "Awarded Automatically", under the RPP. Both are in small text (`-# - *…*`), as is who chose in the replies.
  - The Assign XP button stays on the post, and then says what became of each entry.
- *Part 2, the nightly job (built 2026-12-27; tests pass on Replit and in DEV).*
  - `convertExpiredScenes` in `types/scene/deadline.js`. `capReset.js` runs it just before `clearOldDays`, so the day can be cleared in the same run. `getExpiredWaitingNotes` in `capTracker.js` finds the scenes.
  - **Order for a scene:** pay, save the file, change the exp log post, remove the notes. A cut-off or a fault leaves the note, and the next run does the rest without paying twice. A fault is reported at every run until it is solved.
  - **It leaves alone** a scene that a DM is changing at that moment, and an approval that was cut off: that gives the RPP itself when a DM finishes it. Such an approval can leave a waiting note for a decided entry, and an exp log post that still
    says pending. The next run puts both right (`showChoices`).
  - **A missing exp log post (83):** the note is removed, and nobody is told. One exception: if RPP was paid but the file wasn't saved, the note is the only record of that, so it stays, and a fault is reported at each run until a DM clicks Undo.
  - **A missing approval post (77, 84):** `convertWithoutFile` in `deadline.js`. Order: pay (noted on the waiting note at once, as `rppPaid`), change the exp log post (`buildPaidLogPost` in `logPost.js`), remove the notes. A cut-off run
    is carried on without paying twice, and someone who no longer shows as pending on the post isn't paid. `rppDue` and `log` are new in the cap record's schema. Notes without them are reported with "give it by hand".
  - **The waiting notes are written after the exp log post is sent,** because they need its id, and just before the file is saved (`saveApproval` in `approval.js`).
  - **A post is only gone** if Discord says that the message doesn't exist. If the channel can't be found, that is a fault, and the notes stay. The same goes for the exp log channel.
- **Choice deadline + auto RPP (the older plan).** Needs the daily reset job (§7) and Scene 5 (`assign`). `time.choiceDeadline(dayKey)`; the
  reset job converts `ledger.pendingOn(day)` to a system Take RPP before pruning, and also runs at start-up
  (§7); `assign` gains the system choice (`reassign.auto`, no player turn used), refuses everyone (staff included)
  once `auto` is set or the deadline has passed, and `assignReset` refuses `auto` entries; approval converts
  pending entries at once when the close day is already outside the window; `AWARD.AUTO_RPP` and
  `TEXT.INSTRUCT.CHOICE_DEADLINE` on the XP log post (no extra ping). *Files:* `time.js`, `approval.js`, the job,
  `constants.js`, `render.js`, tests. *Done when:* with `_echo` and a mocked clock, an approved award's pending
  NPC and L20 entries convert to RPP at close day + `LEDGER.DAYS_KEPT` and are paid once (also on a retry after a crash
  mid-conversion), a pending entry on an unapproved award is untouched, a choice made before the deadline is
  never converted, every assign/reset after `auto` (player and staff) is refused, a click after the deadline but
  before the job runs is refused, a missed midnight converts at start-up, undo of the award reverses the RPP and
  re-approve re-applies it, and the XP log post shows the deadline timestamp.
- **Finding them (decision 77).** The job looks for expiring waiting notes in the cap record, and opens only those awards' files, one at a time. If one fails, its note and its day stay, and the job tries again
  the next night.
- **A deleted approval post (decision 77; replaced by decision 84, which does pay the RPP).** The older plan: if Discord says that the post doesn't exist, the job deletes the note, so that the day can go, and tells the debug channel whose entry it was. No RPP is paid,
  because the file with the amount is gone; a DM can give it by hand. Any other error, such as Discord being down, must not delete the note. *Done when:* both cases are tested.

### Scene 7 — DM edits

Decisions 25, 26 and 86. In six parts. All of them come before Duel 14, in order. Parts 3 and 4 were dropped (decisions 88 and 89). Parts 5 to 7 are on `main` (decisions 90, 92 and 93).

- **Part 1:** moving an entry, merging, NPC and Skip, which is what today's edit can do. It doesn't wait for Duel 25: Skip and
  bringing back are built here for scenes, by the rules under Duel 25.
- **Part 2:** splitting merged characters (un-merge). Part 1 keeps `parts` right when it merges, so that part 2 can also split what was merged before it.
- **Part 3:** giving RPP through Edit. Dropped.
- **Part 4:** reversing single changes. Dropped.
- **Part 5:** Change Player, instead of Raw.
- **Part 6:** RPP for exp over the daily cap.
- **Part 7:** buttons in Edit.

**Part 1, as built.** Where the older plan below differs, this counts. The steps and the DEV test are in `plan_awards.md`.

- *Step 1, the questions (built 2026-12-27; tested by the owner):*
  - `askSceneEditDetails` in `approvalPrompts.js` shows the two menus. `types/scene/edit.js` says what is in them (`getTargets`), and works out and saves the edit as before. The texts are `SCENE_EDIT` in `constants.js`.
  - An option's value is its place in the list, not the name, because Discord refuses a menu with the same value twice.
  - The role check is `EDITOR_ROLES`, the same list as for duels.
  - An entry whose player isn't known can't become an NPC, because nobody could get its exp or RPP. Before, that was possible, and gave RPP to nobody.
  - If the message to everyone can't be posted, the DM who clicked is told instead. The edit is saved by then.
  - Skip and Reset stay as built in Scene 5: a skipped entry is brought back with Reset, or by picking the character again.
- *Step 2, `parts` (built 2026-12-27; tested by the owner):*
  - `mergeSceneCharacters` in `types/scene/award.js` notes what was written under each name, then merges with `consolidateData`. Closing and Edit both use it. `consolidateData` itself is unchanged, because posts without a file use it too.
  - `parts` is `[{ names, rp }]`, with `rp` as for the entry, but without `days` (owner, 2026-12-27). The code counts the days from `dates` (`getSceneFromAward`), also for the entry itself. `rp.days` is still saved there, but nothing reads it: the
    version before this refuses a file without it, so leaving it out now would make every new scene unusable if this is reverted. Only an entry with several names has it, to keep the file small. A name is in a scene only once, so it says which part is whose.
  - `names` has one name. It has several for an entry that was merged before `parts` were kept and is merged again by Edit: part 2 must offer those as one.
  - Reset gives each entry its own `parts` back, so it doesn't split what the bot merged while closing.
  - `original` keeps its own `names` and `rp` as in Scene 5, so files that are waiting now still work.

**Part 1, the older plan.** `edit:reassign` (replaces `handleEdit`), with everything today's edit can do (§16.25): move an entry
to another of the player's characters, **merge** it into one already in the award, make it an **NPC**, or **Skip** it (Duel 25).
The Assign button on xpLog posts uses Scene 5's `assign` (replaces `handleNPC`; now also offered to Level 20 entries, which stay pending until the player keeps,
assigns or takes RPP). *Done when:* assign and reassign round-trip
through undo; "Bob (Dragon form)" and "Bob (Human form)" can be merged into one entry, with the mult worked out from the
combined RP and one cap charge.

**Part 2 — Splitting merged characters** (decisions 26 and 87; built 2026-12-27; tested by the owner)

- **What it does.** A DM takes one name out of a merged entry and gives it to another character, makes it an NPC or skips it. It moves out with its own RP (`parts`), and both mults are worked out again from what each has left. It works for
  what the bot merged at closing and for what a DM merged with Edit.
- **How a DM gets there.** The first menu keeps listing the entries. For a merged one, the second menu also has "Split Merged" (name by the owner), then a menu with its names, then who that should be. One name at a time.
  The name that the entry goes by isn't offered, because both halves could then become an NPC or be skipped under the same name, and be merged again.
- **What is forgotten.** An entry whose `parts` change loses a choice of who gets its exp, because that was made for a different amount of RP. The older plan also named overrides, cap waivers and a notes post: scenes have none of those.
- **What can't be split.** Names that were merged before `parts` were kept. They are offered as one.
- **Reset after a split.** Each half remembers who it was when the scene was closed (`original`), and Reset gives that back to this half only. If the other half is still that character, they are merged again.
  When halves of one entry come together, `joinHalves` makes one `original` of them, so the entry counts as never edited.
- **As built.** `splitEntry` in `types/scene/edit.js` makes two entries of one, from its `parts`. After that it is an ordinary edit of the second one (`applyChange`). `askSceneEditDetails` now shows as many menus as are needed.
  When entries are merged by an edit, the level that was just picked counts, also if the other one was skipped.
- *Done when:* merging and then splitting gives back exactly the first amounts, also for a merge made at closing.

**Part 3 — RPP through Edit** (decision 76; **dropped by the owner on 2026-12-27, decision 88**. Kept here for the reasons)

- **The idea.** A DM gives an entry's player RPP instead of exp, on the approval post, before approving.
- **Today.** Staff can do this for an NPC or a Level 20 on the exp log post, right after approving (Scene 5). An NPC whose player has no characters gets RPP without a choice. A character below level 20 can't get RPP instead of exp.
- **To consider:** whether it is needed next to that; whether it is only for NPCs and Level 20s, or for everyone; whether the player can still change it afterwards; and how much RPP a character's exp is worth (an NPC gets 1000 for a full mult).

**Part 4 — Reversing single changes** (**dropped by the owner on 2026-12-27, decision 89**. Kept here for the reasons)

- **The idea.** Take back only the latest edit, as duels do (Duel 11, decisions 33 and 56), instead of everything about an entry.
- **Today.** Reset undoes all edits of one entry at once, also merges, and forgets a choice. The file keeps what an entry was at closing (`original`), not the steps in between, and a scene's edits aren't in `corrections`.
- **To consider:** whether Reset is enough, as editing again also puts a wrong edit right; the file would grow by every edit; and who may reverse whose edit. For duels, Staff can only reverse their own.

**Part 5 — Change Player** (decisions 59 and 90; built 2026-12-27, in two steps)

- **Why.** Edit can't change whose entry it is. A player can be unknown (closed automatically, so nobody was asked; or nobody answered within 30 seconds; or someone answered `s`) or wrong (anyone in the channel can answer, and the first ping counts).
  An entry with an unknown player can only be skipped.
- **One question for both steps:** "Who played `Name`?" with Discord's own member menu (a user select), so that nobody types a ping or an ID. It refuses bots, and gives back the player. What happens next is up to who asked.
- **Step 1, Change Player in Edit.** An option in the second menu, for every entry. Then the shared question, and then the menu with that player's characters, NPC and Skip, as for any entry.
  - For Staff, Moderators and Builders, like all of Edit. Private, and no answer changes nothing.
  - A choice of who gets the exp is forgotten. If that player's character is in the scene already, both are merged.
  - **Reset puts the old player back.** So `original` has to keep the player when it was changed, as today it relies on the player always being the same. Entries that were merged from two players each get their own back.
  - The message to everyone names the old and the new player.
  - Discord allows 25 options, so the menu shows one character fewer.
  - *As built (to be run on Replit and in DEV):* `askPlayer` in `participants/prompts.js` is the shared question. Whoever uses it says how it is shown, who may answer, which buttons it has and how long it waits. `askSceneEditDetails` shows it when a step
    is `{ player }` instead of a menu. In the file, each part of `original` has `user` only if that was another player.
  - Whether an NPC gets RPP without a choice goes by the new player: only if they have no characters.
- **Step 2, the same question in `/scene`.** Replaces the typed ping (`assignUnknownUser` in `participants/prompts.js`), with Skip and Cancel as buttons.
  - Anyone in the channel may answer, as today, and the first answer counts. The bot shows who answered and what. If the command is private, only whoever ran it can.
  - It waits 2 minutes instead of 30 seconds. Without an answer it carries on with an unknown player, as today.
  - Automatic closing still asks nobody.
  - *As built (to be run on Replit and in DEV):* `assignUnknownUser` uses `askPlayer`. What was answered is a message that goes away after a minute (`showAnswer`). The menu only lists people on the server, so someone who isn't can no longer be given (a known fault of the typed ping).
    `promptUserPing` in `promptUtils.js` has no users left. Scene 10 removes it.
- *Done when:* an unknown entry can be given to a player, approved, undone and reset; a wrong player can be put right, also after a merge or a split; `/scene` gives the same scene as with a typed ping.
- **No Raw.** Everything else it could change is read from the messages or from the registered characters, or covered by Edit and Split Merged, and a typing mistake in an ID could pay the wrong person.

**Part 6 — RPP over the daily cap** (decisions 91 and 92; was "Loose ends")

- **Setting a scene's exp by hand: dropped by the owner (2026-12-27, decision 91).** Kept here for the reasons (decision 85). Duels have it (Set Exp, Duel 10). For scenes, the older plan was an `override` of the mult or of an amount (§9). To settle first: whether exp set by hand counts against the daily cap, as it does for
  duels (decision 52), and what it means for an NPC or Level 20 whose player still chooses.
  - **If this is built, look at part 4 again** (owner, 2026-12-27): reversing a single change, so that exp set by hand can be taken back without undoing the entry's other edits. Part 4 was dropped because a wrong pick from a menu is easily picked again. A typed
    amount isn't: nobody may remember what it was.
- **RPP for a scene's exp over the daily cap** (decisions 35 and 92). Taken out of Duel 23 for scenes, because they pay no gold, and the code that pays RPP and takes it back is there since Scene 4. Duels and tables stay under Duel 23.
  - **The rule.** What doesn't fit under the cap is paid as RPP on approval, 1000 for a full multiplier, the same as for an NPC, rounded to 10. Example: a level 10 who used 2.5 of 3.0 today and earns 1.0 more gets 600 exp and 500 RPP. There is no limit (owner).
  - *Step 1, a character's own exp (built 2026-12-27; to be run on Replit and in DEV):* `calcOverCapRpp` in `types/scene/calc.js`. The amount is `reward.rpp.paid` in the file, next to the exp, so Undo and Reject take it back like any other RPP, with a note in the
    cap record. Levels 0 to 2 earn no exp, so they get none.
  - *Step 2, exp that is given or kept (built 2026-12-27; to be run on Replit and in DEV):* for an NPC's or Level 20's exp, only what it adds next to the character's own roleplay counts (`calcAddedMult`), and of that, what doesn't fit becomes RPP. If Staff change or reset the choice, that RPP
    is put right, also for others that are worked out again then. The RPP is noted and saved under the NPC's or Level 20's own name.
    - `setEntryRpp` in `payout.js` pays or takes back only the difference with what was paid. So a change that is cut off can be clicked again. Approve, choices and Reject after a cut-off all use it.
    - **Simplified on 2026-12-27.** At first, a change also kept whose RPP was taken back on Undo's list (`forgetRppTakenBack`). A cut-off between the two could take the same RPP back twice. Now only the note says it, and only Undo has a list.
      The random test in `sceneApproval.test.js` found it, once it had characters at the cap and more scenes (600 now).
    - **Once, when this goes live:** if Staff took back someone's RPP before, and the RPP is given again after, a later Undo of that scene doesn't take it back, because they are still on the old list. Check the balance if that happens.
    - The note of a payment is its own line in the cap record, next to the one for exp. In step 1 it was on that line, but then the exp couldn't be taken back and counted again.
    - Undo goes by the notes, and by the file only if a note is gone, because the file is behind after a cut-off.
  - A reset with `/expcap` doesn't take back RPP. The approval post doesn't show the RPP beforehand: that needs a look at the cap before approving, as in Duel 15's preview.
**Part 7 — Buttons in Edit** (decision 93; on `main` since 2026-12-28)

- The layout is in `plan_awards.md`. In `constants.js`, a choice with a `row` is a button. `getTargetMenu` in `types/scene/edit.js` sorts the targets into the menu and the rows, and `showMenu` in `approvalPrompts.js` shows both. A button gives back its place in the same list of targets, so nothing after the question changed.
- **Default (owner, 2026-12-30).** `getTargets` makes it from the `match` that `findClosestMatch` gives, or the player's only character. The other defaults of the old question, NPC and Skip, have buttons of their own.
- `SCENE_EDIT.MAX_CHARACTERS` is 25. `WHAT_BECOMES` explains every button that has a description above the menu.
- **`edit.js` may go over 400 lines** (owner), so that everything about Edit's menu stays together. It isn't split up for this.
- Anything else about editing scenes that comes up and doesn't belong to another part is added here.

### Scene 8 — Warnings for DMs

§11.

- **Scene closure attribution (manual closes).** After Scene 1. The same as Duel 14, for scenes. If this comes before Duel 14,
  the shared part is built here. *Done when:* a DEV `/scene` run by a non-participant shows the warning.
- **Scene validation issues.** Implement the scene `validate` checks from the §11.2 catalog
  (`PART.UNKNOWN_USER` / `NO_LEVEL` / `LOW_MATCH` / `NO_NPC_ROLE` / `SOLO`, `SOURCE.TRUNCATED`,
  `RP.INSUFFICIENT`, `AWARD.*`) in shared `participants/roleplay.js` where Table can reuse them. Table-only issues
  (`PART.NO_VSHEET`, `PART.MULTI_CHAR`) come in Table 1. *Done when:* fixture tests trigger each scene issue at least
  once.

- **Part 4 is built (2026-12-29; works in DEV, owner, 2026-12-30).** `findSceneIssues` in `types/scene/award.js` works out the issues when a scene is closed, and `issues.js` shows them, as for duels. Only a post with an award file has them.
  - `attachAwardFiles` puts what is about the whole scene on every post, and what is about one character only on theirs.
  - After an edit, `updateLowRp` works out `RP.INSUFFICIENT` again. The other issues are about the closing and stay. A scene without `closure` in its file, from before this, gets none.
  - `closure.mode` is 'archive' for a scene that closed by itself. `CLOSE.AUTO` came with Scene 9, and the issues about who is who with part 5.
- **The closing time in each reader's own time zone (owner, 2026-12-29).** Part 4. The DMs' post gets the embed's timestamp, as duels have since Duel 14 part 3, instead of the server's time in the footer (`generateDMEmbed` in `funcsScene.js`). A long scene has several
  posts, each with the footer, so each has the time. The footer keeps `ProcTime`. The title looks for "auto-close" in the footer's text, so that has to stay in it.
- **Unknown players: only a warning (decision 99).** Edit's Change Player can set the player afterwards. Closing a scene doesn't look up Tupper posts by itself.
- **How sure a name match is decides who gets the exp (decision 98).** Before part 5, a name that was less than 90% like one of the player's characters is asked about when a scene is closed. Without
  an answer in 30 seconds, or when a scene is closed by archiving, it becomes the closest character, if that is at least 15% alike (`MIN_THRESHOLD` in `charUtils.js`), or else the player's only character. That can merge
  someone into the wrong character. The new rules, the same with and without Tupperbox:

  | Match | Result |
  |---|---|
  | 90% or more | That character |
  | Whole words match | That character, with the note "Partial Match" (decision 108) |
  | 75% to 90%, only a title matches, or part of a word matches (decision 108) | That character, with a note |
  | Less, and the player has only one character | That character, with a note |
  | Less, and the player has several | An NPC, with a note. The player chooses with Assign XP, within 30 days (Scene 6) |

  - **`/scene` still asks about anything below 90%** (owner, 2026-12-28), except when whole words match (decision 108). The table is for no answer, the Default button, and closing by archiving. The question's text about Default changes with it.
  - **Whole words match:** all words of one name are in the other, such as "Corin" and "Corin Vale". Only if that is so for just one of the player's characters. By letters alone, "Corin" is 67% like "Corin Vale", and so is "Marian Holt" like "Marius Holt",
    so a lower limit can't tell them apart.
  - **Upper and lower case don't count.** Today "corin vale" is only 63% like "Corin Vale".
  - **Where the code goes (decision 100):** name matching is not award code. `utilities/charMatchUtils.js` is a general name matcher already, used only by `testcmd_TestNames.js`. Its `normalizeName` ignores case, accents, punctuation and titles such as
    "Sir". Add one small function there that gives the closest name, its score, and whether whole words match. Its `findPartialMatch` won't do, because one shared word is enough for it, such as a family name ("Elena Vale" and "Corin Vale").
    The limits (75% and 90%) and the choice between character and NPC stay in `participants/`.
  - **Score with `string-similarity` on the normalized names,** not with `computeSimilarity` there. That one scores higher, so 75% and 90% would let more through: "Marian Holt" is 81% like "Marius Holt" by it, instead of 67%. Two traps in `normalizeName`:
    a name of only titles or non-Latin letters becomes empty, and two empty names are 100% alike. And "Lord Vale" and "Lady Vale" become the same name.
  - **Default in Edit follows the same rules (owner, 2026-12-30, decision 106).** 75% or more, or whole words that match, or the player's only character. Otherwise there is no Default button. It uses the same function and the same limits as closing, so that a change of the
    limits changes both. The menu with the characters keeps its order and percentages from `findClosestMatch`, so a DM can still pick anyone.
  - **`findClosestMatch` in `charUtils.js` stays as it is,** because profiles, tables and Edit's menu use it too. Replacing it belongs to the later plan for name matching.
  - **Check before it goes live:** `testcmd_TestNames.js` can compare all Tupper names on record with the characters. Use it to see what the limits do with real names. That is step 3 (owner, 2026-12-30).
- **NPC without a role: a warning (decision 98).** For an NPC whose player has none of `config.role.npcRoles` and `config.role.legacyRoles`. Both are in the configs. It needs the
  player's roles from the server. If they can't be fetched, there is no warning.

- **Part 5, step 1 is built (2026-12-30; works in DEV, owner, 2026-12-30).** `PART.UNKNOWN_USER`, `PART.NOT_IN_SERVER` and `PART.NO_NPC_ROLE`. Each is about one character. In `types/scene/award.js`, `findCharacterIssues` works out an unknown player and Low RP, and `findMemberIssues` the two that need the player looked up. After an edit, `updateIssues` (which was `updateLowRp`) looks up only the players whose entries changed (owner, 2026-12-30).
  - `findMembers` looks up players on the server, and takes `guild`, so `createSceneAward` gets it too. Only Discord's answer that someone isn't there counts as having left. Any other error means that nothing is said about that player.
  - `ROLEPLAY.UNKNOWN_PLAYER` in `constants.js` is what stands for an unknown player, in place of the text in two files.
- **Part 5, step 2 is built (2026-12-30; works in DEV, owner, 2026-12-30).** The name matching, with `PART.LOW_MATCH`.
  - `rankNames` in `charMatchUtils.js` scores names and knows no limits. `matchCharacter` in `participants/nameMatch.js` has the rules, and `ROLEPLAY.NAME_MATCH` the limits. `roleplay.js` (closing) and `getTargets` in `edit.js` (Default) both use it.
  - `rankNames` doesn't use `normalizeName`, because of the two traps above. Its own `cleanName` keeps titles and every alphabet, and never gives an empty name. Titles need no rule of their own, because "Sir Aldric" has all words of "Aldric". "Sir Corin" isn't "Corin Vale" without an answer.
  - `CharUtils.getCharacters` gives all of a player's characters. `findClosestMatch` stops at 10.
  - `assignUnknownCharacter` sets `isGuess` if nobody picked, and `isOnly` if the player has only one character. The award keeps those names in `closure.guesses`, and `findCharacterIssues` works the note out from them, so that Reset can bring it back.
  - Edit and Assign XP for posts without a file still go by `findClosestMatch`, until Scene 10.
  - `/testnames` doesn't show these rules: it compares `findBestMatch` with the old matching. Step 3 adds them.
- **Part 5, step 3 is built: the new rules in `/testnames` (owner, 2026-12-30; to be run on Replit and in DEV).** For each Tupper name on record, it shows who it would become without an answer, by `matchCharacter` in `participants/nameMatch.js`: that character for sure, that character with a note, or an NPC. It also shows the note itself, with the texts of `PART.LOW_MATCH` (owner, 2026-12-31). A test closes each name for real and compares the notes. It is only to check the limits with real names. The list of every player is attached to the reply and no longer written to disk. The thorough test that compares methods stays in the later plan for name matching. The result has real names, so it must not be committed.

### Scene 9 — Auto-close with the new rules

§10.

**Part 1, live since 2026-12-31 (PR 296), smaller than planned below.** Scenes 2 and 8 had done most of it.

- `autoCloseScene` in `funcsScene.js` stays, and `threadUpdate.js` still calls it through the command's `autoClose`. There is no `triggers.js` or `Awards.close`: with one caller they would only add a layer. Table 2 decides what tables need.
- `CLOSE.AUTO` comes from `findSceneIssues`, if `closure.mode` is 'archive'. It has no data. Scenes that closed by themselves before this don't get it.
- `autoCloseScene` locks the channel, as `/scene` does. If it is locked already, it does nothing and reports nothing.
- `archiveAgain` archives the thread in a `finally`, if it was archived when closing started. `threadUpdate.js` no longer does it. That archives the thread a second time, which closes nothing, because the last message is the bot's.
- A scene whose names all have less than `ROLEPLAY.MIN_TOTAL_LENGTH` letters is refused with the same error as one without roleplay.
- The `config.PRODUCTION` check in `threadUpdate.js` stays (decision 110).

As planned:

- **Scene archive trigger.** `triggers.js` archive path; `threadUpdate.js` calls `Awards.close('scene',
  {auto:true})` when `SCENE` is `on`; auto defaults for identify (§10); re-archive after posting; `CLOSE.AUTO`.
  Replaces `autoCloseScene`. *Done when:* archiving a thread on the live bot posts an auto-closed DM approval and the thread
  ends archived (decision 110).

**Part 2, Avrae's `!br`, live since 2026-12-31 (PR 296, decision 111).**

- `handlers/message/avraeBreakMsg.js` acts if the author is `config.bots.avrae`, the message is a break and nothing else (`isOnlySceneBreak` in `messageUtils.js`, because `BreakRegex` also finds six dashes inside a longer post), and the channel awards scene exp: an RP channel or thread
  with `isRPExpEligible`, but not a duel's RP channel or a table's RP thread. Its `build` is `config.PRODUCTION`.
- It deletes the break first, then reads the roleplay as `/scene` does, and only advises if there is some. Nothing is said while the channel is locked, because `/scene` is running.
- `channelActivityMsg.js` skips such a break, by the same `shouldHandle`. Otherwise the scene would count as ended, and its players would be cleared.
- The advice can be the last message if the thread is archived within its minute, or if the bot restarts. Accepted, because it is rare (Claude's proposal).
- `buildNoRoleplayReply` in `funcsScene.js` is `/scene`'s answer without roleplay, also if every name has less than `ROLEPLAY.MIN_TOTAL_LENGTH`. A channel that awards no exp still gets a break as the answer, because nothing is lost there.
- Tests: `test/messages/avraeBreak.test.js` and `sceneCommand.test.js`.

### Scene 10 — Remove the old scene code

**On `main` since 2026-12-31 (PR 297); tests pass on Replit, and it works in DEV (owner).** How it turned out:

- **Gone from `funcsScene.js`:** `retrieveData`, `handleApprove`, `handleReject`, `handleUndo`, `handleUndoExp`, `handleEdit`, `askCharacterReassignment`, `generatePlayerXPField`, `generateXPEmbed`, the Data links with the
  tinyurl constants, and the old way in `assignNPC`. So it no longer uses `dailyExp` or the RPP service. Nothing uses `updateDailyExp` any more; it goes in Finish 2.
- **Gone elsewhere:** `countNPCAgainstCap` and `payNPCRpp` (`assignExp.js`), `removeDataLinks` (`award.js`), `promptUserPing` (`promptUtils.js`), `forcePrompt`, `npcAssign`, `options` and `sameUser` of `processCharData`, and
  the Reset and Skip texts for the old Edit in `prompts.js`.
- **`generateDMEmbed` stays,** because it builds the approval posts. Its characters come from `buildSceneCharacterFields`, which Edit uses too.
- **How much goes on a post** is now in `APPROVAL_POST`: 12 characters, with room for a note and the warnings. The Data links limited it to about that before, and without them there would have been more than the 25 fields Discord allows.
- **`sendPlayerAwardLog` gives nothing.** For an approval, the characters come from `buildSceneLogPost`, as they did after a choice, and for a rejection from `buildRejectedFields` (both in `logPost.js`). `giveSceneRewards` only gives back the award.
- **Without an award the scene stays open (decision 113).** `createSceneAward` still reports by itself and gives null. `makeSceneAward` in `funcsScene.js` then throws `ERROR_NO_AWARD`, which `reportCloseFault` doesn't report a second time.
- **The setting is still in both configs, unread,** as for duels. `runShadowIfEnabled` and `shadowScene` went with it. `shadow.js` is now `awardCheck.js`, and keeps `compareSceneRewards` and `postSceneComparison`, which `createSceneAward` uses as a check. Finish 1 decides what
  becomes of that.
- **Posts without a file:** the buttons answer privately that they have expired (`COMMON.BUTTONS_EXPIRED` in `replies.js`, also used for duels and Assign XP). While an approval isn't finished, Assign XP says to try again once the scene is approved (`UNDONE`). A button that isn't in `sceneButtonActions` does nothing.
- Tests: the exp log posts of an approval and a rejection are written out in `sceneApproval.test.js`. Those texts were also run against the old code, and were the same.
- **The one exception (decision 78):** Assign NPC XP on an entry without the waiting mark, with or without a file, answers that it has expired and to ask Staff. Players need no cutoff date, because the past scenes have all been given RPP already (owner, 2026-12-27).

### Scene 11 — Paired channels

**On `main` since 2027-01-01 (PR 298).** Started 2026-12-31. Includes the old Scene 12 (decision 115). On the shelf: `findSources` and `lock` in `utilities/awards/pipeline.js`, to copy from. §12 and decisions 4, 114, 115 and 116.

**Part 1, finding the partner. Built 2027-01-01; tests pass on Replit.**

- Both configs: `pairChannels`, a list of `{ "NAME", "CHANNELS": [id, id] }`. The owner filled in four. `NAME` is only for people.
- `channelUtils.js`: `getPairedRPChannel(channel)`. `[]` for a thread or a channel without a partner. Throws if the partner can't be read, which part 2 turns into `SOURCE.PAIR_MISSING`.
- Tests: `test/awards/pairedChannels.test.js`, which also checks the pairs in both configs.
- *Done when:* a pair in the config is found from both channels.

**Part 2, one scene in both channels. Built 2027-01-01; tests pass on Replit.**

- **Lock:** `lockAndProcessScene` tests both channels, then locks both, without an `await` in between. Both are unlocked in the `finally`. `findPartner` looks the partner up first: it must award scene exp (not in DEV) and be readable. Otherwise the scene is closed without it, with `SOURCE.PAIR_MISSING`, and the debug channel has the reason.
- **Gather:** `getPairedRoleplayData` in `messageUtils.js` reads both, one after the other, with `scrapeMessages` adding the second to the first. It gives `sources`, the channels with roleplay and the start of each. A channel without a partner still uses `getRoleplayData`, as before.
- **Message menu:** it can close an earlier scene. In the partner, that is the scene around the post closest in time to the chosen message (owner, 2027-01-01; `findClosestScene`). Only posts from during the chosen scene count, so that a partner without any isn't matched
  with an unrelated scene, which could then be awarded twice. As now, no break is posted in either channel.
- **Before posting:** the confirmation only shows the characters of the command's own channel (`findCharactersIn`, from `chan`, the channels each name was used in), and only those players are pinged and asked (120). It doesn't mention the other channel. The private reply of a test or the message menu shows everyone, and a "Channels" field.
- **The partner is closed like an auto-closed scene (121):** `processData` gets the command's channel as `askIn`, and only asks about names that were used there. For the others the bot chooses, as in `autoCloseScene`, with the same notes for the DMs (`PART.LOW_MATCH`, `PART.UNKNOWN_USER`). The partner's summary is the auto-closed one
  (`generateAutoCloseEmbed`). If nobody is counted in the command's own channel, the answer is "No Scene To Close", and the partner stays open.
- **Posting:** approval posts, then the summary in the partner, then the breaks (`sendSceneBreaks`). If one of them fails, everything already sent is deleted, also the approval posts. Otherwise one channel would be closed and the other could be awarded again.
- **File:** `sources` has an entry for each channel (`{ channel, start }`, as now). Only duels read it, so nothing else changes. Issues: `SOURCE.SPLIT` (a note) and `SOURCE.PAIR_MISSING` (a warning).
- Travel stays a single button, for the channel where the scene was closed.
- **Same names (119):** the list of names in `scrapeMessages` keeps more players for a name (`others`), and `processData` makes a character for each. Tupper posts go by their own record (`getTupperPlayers`, one look in the database for all), so it doesn't matter whether two players' Tuppers can look the same to the bot (without a picture, for example).
  A post without a record is taken to be by whoever used that name and picture last, or else by the first player with the name.
- The DEV menu "Conclude (Auto)" stands for archiving, so it only closes its own channel.
- Tests: `test/awards/pairedScene.test.js`.
- *Done when:* a character who wrote in both channels is one entry, both channels get a summary and a break, a second `/scene` in the partner is refused meanwhile, and a channel without a partner works exactly as before.

**Part 3, only one player. Built 2027-01-01; to be run on Replit and in DEV.**

- `attachAwardFiles` and `buildSceneButtons` grey out Approve while the award has `PART.SOLO` (`isSoloScene`). `approveScene` refuses as well, for a click on a post that Discord hasn't refreshed, or from before this rule. An approval that was cut off can still be finished.
- Edit (`updateIssues`) takes `PART.SOLO` away once the post has two players, from the post too. It adds it if an edit leaves one player: after Reset, or when an unknown player turns out to be the same person.
  That only goes for a scene that was closed with one known player at most (`closure.mayBeSolo`), because a long scene has several posts, and one of them can have just one of its players.
- An unknown player counts as another one (decision 122). So a player with a Tupper that nobody could identify can be approved, with the warning "Unknown player".
- Undo keeps it greyed out. Reject, Edit and Note always work.
- *Done when:* a scene with one player can't be approved until Edit gives it a second one, and one player in each of two paired channels can be approved.

### Scene 12 — Part of Scene 11

Closing every paired channel moved into Scene 11 (decision 115). The number isn't used again.

### Scene 13 — Paired channels: a log post per player (dropped)

Dropped (decision 123). A paired scene keeps the one exp log post that every scene has. The number isn't used again.

### Table 1 — Table awards in the debug channel

On the shelf: 0a (see "Finished on the shelf").

§8.1, and decisions 1 and 14.

- **Table type (xp only).** `types/table.js`: `gather` per source, shared `identify` with `!vsheet` preference,
  table exp cap and `MULT.TABLE` (own settings, §16.1), the table DM as an ordinary participant (§16.14),
  NPC/L20 `assign`, `PART.NO_VSHEET` / `PART.MULTI_CHAR`, `closeSource` marks `table.awarded`.
  Shadow = post to the debug channel (there is no old DM post to compare). *Done when:* a closed DEV table posts an
  approval to debug.

### Table 2 — Table awards live

With everything duels and scenes already have: cap record, Undo, RPP, choices, edits, warnings and auto-close.

- **Wire table triggers.** `cmd_Table.closeTable` (Close/Rewards) and the `threadUpdate` table archive path (reusing Scene 9's `triggers.js`) call
  `Awards.close('table', …)` when `TABLE` is `on`. *Done when:* closing and archiving a DEV table both post a DM
  approval.
- **A table line in `/expcap`** (moved here from Duel 6, 2026-12-14), read from the cap record like duels, with the table cap.

### Table 3 — Gold and loot

§8.4. Needs decisions 11 and 19.

- **Table gold and loot.** `rewardKinds:['xp','gp','lp','rpp']`, `CAP.TABLE.GP/LP`, `!coins` / `!loot` footer,
  `AWARD.NO_REWARD_TABLE`. **Blocked on decision §16.11.** *Done when:* fixture tests cover gold and loot by level,
  scaled by the daily cap and recalculated on assign.

### Table 4 — Remove the old table code

- **Delete old table code.** `funcsTable.awardTable` and its ~1000 commented-out lines. Pure deletion PR.

### Finish 1 — Remove the settings and shadow mode

- **Remove flags and shadow mode.** The `FEATURES.AWARDS` flags, shadow runner and tinyurl leftovers. For duels only the unread flag is left (Duel 13), and for scenes the flag and the check in `types/scene/awardCheck.js` (Scene 10).

### Finish 2 — Remove the old cap store

- **Retire `dailyExpSchema`.** After at least one daily reset with everything on `rewardLedger`. Includes the `dailyExp`
  half of `/expcap` (Duel 6) and the clean-up in `levelUtils.PurgeUser`.

### Finish 3 — A check for the cap record

- **`ledger verify [user]`.** Admin command that rebuilds or checks the last `TIME.LEDGER_DAYS` days of
  `rewardLedger` records from the approved `award.json` files in that window (found by `awardId` in the DM approval channel).

### Finish 4 — A guide to the award code

- **`utilities/awards/README.md`.** How to add a type, the stage contract, how to debug an award.

### Finish 5 — A plan for components v2

Only a plan to review. Nothing in it is carried out.

- **Write and review a components v2 plan.** Write a new plan file, `plan_componentsV2.md`, for moving all the
  bot's messages from embeds to Discord components v2: the award pipeline and the other commands. Then review it
  with the owner. **Don't carry out any of it**: no code, config or message changes. Work starts only if the owner
  separately approves the new plan. It should cover at least:
  - An inventory of everything that sends, edits or reads embeds, and whether each one is worth moving.
  - `awardFile.js`: the DEV spike (`/storespike format:v2`, 2026-12-11) showed that a v2 message's `award.json` is not in
    `message.attachments`, so `store.read` fails with `STORE_NO_DATA`. It can be read from the URL in the file
    component. `findAttachment` would need to look there too, and every view would need the file component and the
    `IsComponentsV2` flag (but not the file component after a remove).
  - Rendering: `render.js`, `layout.js` and `confirm.js` page by embed limits, and v2 has its own text and component
    limits. v2 messages also can't have `content` or `embeds`, which the pipeline's status edits and error reports
    set.
  - Existing messages: approved awards that can still be undone or reassigned are embeds, and a message can't go
    back once it is switched to v2. Decide whether to support both formats or convert on edit.
  - Small pieces, with tests, a rollout order, a way back, and open questions for the owner.

  *Files:* `plan_componentsV2.md` only. *Depends on:* all earlier stages. *Done when:* the owner has reviewed the plan
  and their decisions are recorded in it, with nothing implemented.

### Finish 6 — A smaller award file

Every save of an award uploads its whole `award.json` to Discord again, and every click downloads it (§6). The smaller the file, the less of
the bot host's data quota the feature uses (§16.41).

- **Leave out what isn't needed.** Go through every field in §5 and drop what nothing reads, what can be worked out again from other fields
  (such as amounts the rules give back the same), and empty values (nulls, empty lists, `false` defaults), which the reader fills back in.
- **Short keys.** One place (`awardFile.js`) turns the long names the code uses into short ones when saving, and back when reading, so the rest of
  the code keeps its readable names.
- **No indentation.** `createJsonAttachment` lays the file out over several lines today, so that it can be read as it is. Drop that, and give Builders
  another way to read a file, such as the Inspect view (Duel 15).
- **Older files keep working.** A new `version`, and a reader that upgrades files saved before it. Posts can wait months for Undo, so the old
  layout stays readable.
- **Tidier mults** (see the tidy-ups below) fit with this piece if they haven't been done by then.
- *Done when:* every award type's file reads back exactly as it was saved, files saved before it still work, and a typical duel, scene and
  table file are measured before and after.

### Later: name matching for the whole bot

Not an award piece, and not placed yet (decision 105). Don't build any of it with Scene 8 part 5, which only adds its one small function.

**The black box (owner, 2026-12-30).** One way in, in `utilities/charMatchUtils.js`. How names are compared can be replaced behind it with little change to the code that calls it. A proposal (Claude's), to be settled first:

- **In:** the name, a list of characters (`{ name, level, user }`), and options, such as which method to use. The list is given to it, so it needs no database and can be tested with any list.
- **Out:** every character, the closest first, each with a score and a verdict: `sure` (accept), `likely` (accept with a note) or `unsure` (ask). The full list is needed, because Edit and Assign XP let someone pick any character.
- **Callers go by the verdict, never by the score.** Each method has its own scale, so each has its own limits for the verdicts. A limit in the calling code, as 75% and 90% are today, would mean something else after a swap. The score is only shown.
- **A method** is one small function that compares names, with its limits, in a list by name. Today's is the first, so that the first step changes nothing, and each new one can be compared with it.
- **`findClosestMatch`** keeps its job (whose characters, extra NPCs, up to 10 to choose from) and gets the order from the black box. Then its callers move to the verdict one by one: `participants/roleplay.js`, `assignExp.js`, `edit.js`, `menuParseProfile.js` and
  `tableVsheetMsg.js`. That last one accepts 15%, and fails for a player without characters. `admincmd_ParseProfiles.js` has its own matching, which could move too.

**The thorough test (owner, 2026-12-30).** An option of `/testnames` that runs a list of posted names against a list of characters, to judge the methods.

- **Worked out step by step (owner, 2026-12-30).** It starts as a plain list of what each method gives for each name. The owner looks at it, the methods are adjusted, and it is run again. So the output has to be easy to compare from one run to the next, and nothing about the methods
  is fixed beforehand.
- **Put `findBestMatch` back in the file** (owner, 2026-12-30). `names.json` had it as `newBest`, and it was taken out, because it looked like the new rules. It is wanted again when methods are compared, under a name that says which method it is. The function
  stays in `charMatchUtils.js`, and the embed of `/testnames` still shows it.
- **Nicknames and shortened names may need rules of their own** (owner, 2026-12-30). By letters, "Des" is only 40% like "Desdemona", and a nickname can have nothing in common with the name. The real names will show how often that happens and what would help.
- **The posts:** `t` (the name) and `aId` (the player) from `tupperSchema`, each pair once. **The characters:** `name` and `user` from `levelSchema`. Each name is matched with its own player's characters.
- **The command already reads both,** but it compares only one method with today's, logs everything only for two user ids written in the code, and saves to `data/test/`, which isn't in the repository.
- **Proposal (Claude's):** the comparing is a function of its own that takes the two lists, so that it also runs in the tests with made-up names. The command only fetches the lists and shows the result.
- **What it shows, for each method:** how many names are `sure`, `likely` and `unsure`, and the names on which two methods disagree. Those are what someone has to look at. The names that become `sure` matter most, because nobody is asked about them.
- **What it can't show by itself:** which method is right. A name without a character can be an NPC. Names whose right answer is known, written down or taken from scenes a DM approved, would allow counting mistakes.
- **Player ids and names are real,** so the result must not be committed. DEV has its own characters (`levelData_dev`) but the same Tupper names, so a full comparison needs the live characters.

**Revisit `characterMeta` (owner, 2026-12-31).** What it is for, and whether name matching should use it.

- **Today:** Parse Profiles (`admincmd_ParseProfiles.js`) saves one record for each profile post: the player, the character's name, the post's id, and always the NPC level. Nothing reads the records back. All name matching uses `levelData`, which only has
  characters with a level.
- **Unused fields:** `sheetName` and `sheetId` in `charMetaSchema.js` are never filled in, and `tupper`, a list of Tupper names, is commented out.
- **The name is misleading:** `/charmeta` changes `levelData`, not `characterMeta`.
- **To settle (Claude's questions):**
  - Should a name also be compared with the player's profiles? An NPC with a profile could then be recognized, instead of becoming "No close match".
  - Should a character keep the Tupper names and nicknames that were confirmed for them? That would help where the letters have little in common.
  - Should the unused fields be filled in or removed?

**Start fresh (owner, 2026-12-30).** The version that was built and taken out isn't kept. These are only its findings, to try against real names, not decisions:

- The share of letter pairs works better on names without case, accents and punctuation. Letters of every alphabet have to be kept, and no name may become empty.
- A title can be ignored if only one of the names has it. It has to count if they have different ones, or if only a title tells two of the player's characters apart ("Vale", with a "Lord Vale" and a "Lady Vale").
- An order that worked: exactly the same name, 90% or more, whole words that fit only one character, then the score. So "Corin" is "Corin Vale" and not "Morin", which is 75% alike.
- More names were accepted without asking than today, such as "corin vale" (63% today) and "Sir Aldric" (77%). That is why it has to be compared with real names first.

Older ideas are in `plan_nameMatch.md`, `plan_nameMatching.md` and `plan_nameClosestMatch (Claude).md`.

### Finished on the shelf

The old stages that were already built on `_dev_approvalUtils`, with the piece that will use each. They say what the code there does and
what was tested, so read the matching one before copying from it. "Cutover" and "switch" here mean the piece going live. `npm run smoke`
and the golden tests are only on the shelf. The full approve and undo run on a real duel in DEV was never finished.

- **0a (for Table 1, Scene 11) — Fix the broken RP identify + pair stub.** Define or import `SKIP`, `NPC`, `MIN_RP_THRESHOLD`,
  `MATCH_THRESHOLD`, `Debug`, `ERROR_CMD_CANCELED` in `roleplayUtils.js`; import `constructLevelQuery` /
  `assignUnknownUser` or move them in. Add `ChanUtils.getPairedRPChannel` returning `[]`.
  *Files:* `roleplayUtils.js`, `channelUtils.js`. *Done when:* smoke is green and the table Rewards button no longer
  throws on `processRoleplayData`.
- **0b (for Scene 1) — Fixtures + golden tests.** Copy the false-start test data into `data/tests/`. Write `node --test` golden
  tests for the *current* `calculateExp` (duel 1v1), `assignExperience` (scene mult) and `calculateHybridRPMult`.
  *Files:* `data/tests/*`, `test/golden/*.test.js`. *Done when:* the tests pass on Replit.
- **1a (for Duel 5) — Store spike + store.** First, a spike in DEV (one `message.edit({attachments:[], files:[…]})` swaps
  `award.json` cleanly; fetching a freshly fetched URL works after a restart; `interaction.editReply` behaves the
  same). Then `store.js` (create/read/update/delete, pointer helpers; no legacy reader, §16.6).
  *Files:* `store.js`, `test/awards/store.test.js` (stub message). *Done when:* the spike notes are recorded in the PR
  and the round-trip test passes.
- **1b (for Duel 5 on) — Data model.** `constants.js` (CAP, MULT, SHARE, RPP, ROUND, LEVEL, LIMIT, TIME, STAGE; ISSUE/TEXT skeletons),
  `record.js` (factories, `validate`, `effective`, `clone`, `diff`, `migrate`), `time.js` (`dayKey`, `nextReset`),
  `errors.js`. *Done when:* tests cover `effective/validate/migrate` and `dayKey` across the local-midnight boundary (with
  `TZ` set in the test so it doesn't depend on the machine running it).
- **1c (for Duels 6, 22 and 23, Scenes 1 and 5) — Rules.** `rules/caps.js` (+ `rules/round.js`, shared rounding) (mult cap `split` → applied mult, overflow mult, ratio), `rules/exp.js`,
  `rules/mult.js` (`hybrid` with `MULT.SCENE` / `MULT.TABLE` parameters), `rules/reassign.js` (all kinds at the
  target's level), plus duel gold maths (`rules/gold.js`, ported from `_calculateGold`). Pure functions only.
  *Done when:* unit tests cover every cap table lookup, mult↔exp round-trips, the cap scaling xp/gp/lp by the same
  ratio, overflow→RPP at and past the cap, reassign recalculation and the RP-merge difference maths (matching
  today's `handleNPC` on a fixture), `hybrid` matching today's `calculateHybridRPMult`, and gold for a 1v1 win
  and loss at several level gaps.
- **1d (for Duels 6 and 23, Scenes 5 and 6) — Ledger + payout.** `database/rewardLedgerSchema.js` (one record per character), `ledgerStore.js` (Mongo
  reads and writes), `ledger.js`
  (`apply/revert/preview/prune`, `isPending`, `pendingOn(dayKey)`), `payout.js` (dry run only); adds
  `LEDGER.PENDING` to `constants.js`. *Done when:* tests with an in-memory model show
  that apply is idempotent, apply → revert → apply gives the same usage, an award closed yesterday and approved
  today is charged to yesterday, days past `TIME.LEDGER_DAYS` are pruned (and raise `LEDGER.WINDOW`), pending NPC
  and Level 20 entries aren't charged until a choice is made, approval writes a `LEDGER.PENDING` contribution for
  each (NPC on the player's `char: null` record) and **every** scenario's usage totals are unchanged by them,
  prune-on-read keeps a day that still holds a pending contribution, `pendingOn(dayKey)` finds them, a Level 20 Keep is charged to itself and moves to
  the target on a later reassign (and moves again on a re-pick), a Level 20 target can be charged, a merge-assign into a character already in the award is applied
  (per-participant key), and RPP is never paid twice, including on a retry
  after a simulated crash between payout and write.
- **1e (for Duels 4, 5 and 14) — Issues + render.** `issues.js` (full catalog text from §11.2), `render.js` (participant field, issue
  fields, DM embed, player summary, log post; pagination), `layout.js`. *Done when:* snapshot tests render the fixtures,
  including an orange embed with warnings and a paginated large scene.
- **1f (for Duel 4 and shared closing) — Pipeline runner + `_echo`.** `pipeline.js` (stages, locks in `try/finally`, trace, `report()`, DEV
  stepping), `confirm.js`, `report.js`, `types/index.js`, `types/_echo.js`, and a DEV-only test command
  (`/awardecho`). `prompts.js` moved to Scene 1 with the scene code it depends on. *Done when:* `_echo` runs end to end in DEV with `dryRun` and posts a readable
  trace.
- **2a-1 (for Duels 5, 7 and 8) — Lifecycle core.** `approval.js` with `approve`, `reject` (reason menu), `reopen` (§16.17), `undo`; `index.js`
  with `handleComponent(type, interaction)` routing (pointers included); the buttons (`render.dmComponents`);
  full error reports in debug, and nothing there when an action works (§16.10). Payouts still use the dry-run payer. A dry run outside DEV gets no
  buttons. Old pending messages are cleared by DMs before
  each cutover (§16.6), so no legacy code is needed. *Done when:* with `_echo`, approve → undo → approve
  gives the same ledger totals, payouts and final `award.json` (apart from history and log post ids); a double click does nothing;
  a restart between clicks still works; an award left in `applying` resumes on the next click without paying
  twice; an action that doesn't fit the status is refused; reject → reopen → approve works and leaves no reject post.
- **2a-2 (for Duel 23, Scenes 5 and 6) — Real payouts + daily reset job.** The unb-api payer in `payout.js` (DEV keeps the dry run) and the
  local-midnight prune job (`resetJob.js`, started by `handlers/timers/awardReset.js`, also run at start-up). The payer is needed by Duel 23, the job by Scenes 5 and 6 (§16.40). *Done when:* the payer is
  tested against a stubbed client, DEV can never reach the real one, and the job prunes at the next local midnight.
- **2b (for Duels 9, 10 and 15) — Annotation actions.** `note`, `override` (mult or one kind), `calcs`, `inspect`, with diffs in
  `history`. *Done when:* a mult override recalculates every kind, a kind override changes only that kind,
  both show as "Manual override", and both are undone cleanly.

- **D1a (for Duel 13) — Move the parser (no behaviour change).** Move `getDuelData` / `parseInitiative` / `parseDuel` /
  transcript generation unchanged into `types/duel/parse.js`; `funcsDuel.js` re-exports them so the old flow
  still works. *Files:* `types/duel/parse.js`, `funcsDuel.js`. *Done when:* the old `/duel` works unchanged and
  parser tests pass on a made-up message log (`data/tests/duelMessages.json`; the older fixtures hold only finished results).
  `generateTranscriptFromLog` and `undoApproval` were removed before D1 was merged: nothing showed their buttons.
- **D1b (for Duels 14, 19 and 22) — Duel type definition.** `types/duel/index.js` + `calc.js`: `resolveSource`, `gather`, `identify`,
  `validate` (DUEL.* issues), `outcome` (HP rule + winner prompt), `calculate` (today's `getDuelExp` +
  `rules/gold.js`), `closeSource`, `reassignable: () => false` (§16.3). Not wired to any command. *Done when:* a pipeline test on the duel fixtures
  produces the expected award.
  - The winner question is the first one in `awards/prompts.js` (Duel 3); Scene 1 adds the scene ones there.
    It is a select box, so group duels can list every character or team and allow more than one winner.
  - Problems players can fix (active initiative, no or too little RP) stop a normal close and become warnings on a forced or automatic
    one. Anything but two characters with a player each is always refused until group duels.
  - Issues added: `DUEL.INVALID_OUTCOME` (a player picked the winner) and `DUEL.INVALID_CHARS` (combatants left out). Of the false
    start's other codes, `USER_GROUP` and `MANUAL_GROUP` come with group duels; the rest are covered by these, by the refusals or by `DUEL.OUTCOME_UNRESOLVED`.
- **D1c (for Duels 1 and 5) — Feature flag + shadow mode.** Add `config.FEATURES.AWARDS` to both configs and smoke; add the generic
  shadow runner (old flow runs, pipeline builds the award with `dryRun`, diff posted to `config.debug[type]`);
  `cmd_EndDuel.js` + `menuConclude.js` call it when `DUEL` is `shadow`/`on`. Clicks are sent to the pipeline when the message has an
  `award.json` and to the old handler otherwise, whatever the flag says (§14.2). *Done when:* in DEV, `shadow` posts
  diffs, `on` posts a DM approval with `award.json`, and a failure in shadow never disturbs the old flow.
  - **Flag:** `FEATURES.AWARDS.DUEL` is `shadow` in both configs, so duels start in shadow when D1 reaches `main`. Set it to `on` in
    `dev_config.json` for the DEV run. `FEATURES.RP_MINIMUM` is false in DEV (as in the old flow), so test duels need no real RP.
  - **Shadow:** `shadow.js` runs after the old flow has answered, with the old winner and the duel's initiative post. It stops after
    `PREVIEW` (`close`'s `until`) and has its own locks, so it can't hold up the next `/duel`. A refusal counts as a difference. The old
    capped amount isn't shown: the old flow only works it out on approval.
  - **Clicks:** `cmd_EndDuel` ignores clicks on the pipeline's own questions, and its `select` is gone. `menuConclude.js` needed no
    change, because it goes through `/duel`.
- **D1 clean-up (2026-12-13, not run in DEV).** Structure only, no change in behaviour, done before the approve → undo → approve run so
  that run covers it. Meant as three PRs, in this order:
  1. `entry.js` and `format.js`: the helpers every view shares, so views no longer require the ledger or payouts.
  2. `delivery.js`: the DEV and dry-run rules for channels and pings, which were written out in five places.
  3. `dmMessage.js`: one place that builds the DM message and its buttons, used by `pipeline.js` and `approval.js`.


### Only for testing (DEV)

Neither goes to `main` unless the owner asks, because the live bot doesn't use them.

- **Copy button. On hold.** Not to be built until the owner asks for it; nothing depends on it. A button that posts the award again as a new pending one, to test approval repeatedly
  without processing the duel again. It was in the false starts for the same reason.
  - The copy is an award of its own: it takes the new message's id, and starts without history, cap results, notes
    post or log posts. Participants, outcome, overrides and choices are kept.
  - It has its own third button row, in every settled status. It exists only when `config.DEV` is set, where RPP payments are
    only logged; the action is refused in production too. It never goes to `main`.

  *Files:* `approval.js`, `record.js`, `dmMessage.js`, `constants.js`, tests. *Done when:* an approved award can be copied, and the
  copy approved and undone, without changing the first one or its ledger entries; outside DEV there is no button, and a
  made-up click does nothing.


- **Test award tool (`/awardecho`).** Makes up an award, so the buttons can be tried without a real session. It is on the shelf.
  - **Duel test awards.** Useful before Duel 24, so the cap waiver can be tried on duels. Duels and tables use
    parts of the approval post that the scene test never reaches (gold, loot, HP, winners, a cap of 1 mult, whole-number exp),
    which are otherwise only tried by hand (Duel 1 and Table 1; Copy would make that quicker). `/awardecho` gets a `type` option: scene (default)
    or duel; the test award tool adds table.
    - **Duel:** a made-up 1v1 with HP, a winner and a loser, using the real exp and gold maths (`rules/exp.js`, `rules/gold.js`).
      A second option makes the loser Level 20, which earns normally in a duel (§16.3).
    - **Buttons** all start with `awardecho.`, so a click must use the definition that fits the saved `award.type`.
    - Still DEV only and a dry run, with payouts only logged. It doesn't replace Duel 1 and Table 1: made-up characters can't test reading
      an initiative, finding the players or closing a channel.

    *Files:* `types/_echo.js`, `types/index.js`, `testcmd_AwardEcho.js`, `index.js` or `approval.js` (routing), tests. *Done when:*
    the duel goes through approve → undo → approve, reject → reopen, a note, an override and Calcs in DEV with the right amounts
    and cap; the scene test is unchanged.
  - **Table test awards.** After the test award tool. Adds table to the `type` option of `/awardecho`: the scene cast with the table maths
    and cap. Gold and loot are placeholder amounts inside the test type only, until §16.11 is decided. A mult override works them
    out from the real tables, so until Table 3 it shows them as not set. Files and limits as in the test award tool. *Done when:* the table goes
    through the same actions as the duel in the test award tool with the right amounts and cap; the scene and duel tests are unchanged.

### Tidy-ups to make when copying from the shelf

Found in the review before D1 (2026-12-13). None is urgent or changes behaviour. Each goes into a piece that edits the same code
anyway, as its own commit; strike it out here when it lands.

| Tidy-up | With |
|---|---|
| `pipeline.preview` and `approval.updateIssues` both add the ledger's issues and then refresh: let `issues.refresh(award, found)` do both | Duel 10 |
| `cancel: true` is repeated at every throw of the same codes (`CANCELED`, `LOCKED`, `WRONG_STATUS`, …): set it once per code in `errors.js` | Duel 10 |
| Discord's select-menu, row and label limits (100, 25, 5 and 45) are written in `approvalPrompts.js` and `closingPrompts.js`: move them to `LIMIT` | Duel 10 |
| `pick(award, pids)` is in both `ledger.js` and `payout.js`: move it to `entry.js` | Duel 6 |
| ~~The message id pattern is in both `store.js` and `record.js`: keep one~~ Only on the shelf: neither file on `main` has it | Whenever it is copied |
| `ledger.writeResult` repeats the overflow and ratio maths of `caps.split`: share it, still working from the stored contribution | Duel 24 |
| `details.calcLines` writes `1000 ×` instead of using `RPP.PER_MULT` | Duel 24 |
| `types/duel/parse.js` keeps the old code style while the old flow uses it: restyle it | Duel 18 (after Duel 13) |
| **Tidier mults (wanted, 2026-12-14).** `mult` is stored exactly, so some have repeating digits in `award.json` (563 / 750 = 0.7506666…). Kept for now: rounding it changes the daily cap's sums, which could trim the last award of a day by a few exp or leave a sliver of the day unused (decision 21 keeps exact parity exp). The owner would still like a tidier file. A way to do it: round to 4 decimals and let the cap check treat anything within 0.0005 of the cap as reached. Mults are never shown to people (decision 29); where one is, it is rounded there | Duel 6 or later |

**Looked at and left alone:** subfolders for `utilities/awards/` (much churn, little gain); speeding up the ledger's one-at-a-time
writes (two entries can charge the same character, so the order matters); and a shared way for types to report a transcript
(only duels have one; scenes and tables are roleplay without mechanics, so the duel type keeps its own code for it).


### Later: one location menu

Not an award piece. It waits until the awards are finished (decision 117). Nothing of it is built.

**Why.** Discord allows 25 options in a menu, and there are 24 locations (2027-01-01). They won't change soon, but the number shouldn't be limited by Discord. Four commands build this menu separately: `/chanmeta`, `/location`, `/travel` and `/rpthread`.
The first and last switch between public and guild locations with a button. In `/chanmeta`, a choice replaces the whole list, so changing a public location drops the guild ones, and the other way round.

**Settled (owner, 2027-01-01):**

- **No role picker for locations.** Discord's own can't be limited to some roles, so it would show every role on the server.
- **A choice only changes the options that were on the menu.** The other saved locations stay.
- **The code is shared** by the commands that need it.
- **Owners in `/chanmeta` get Discord's user picker,** which adds and removes. It replaces the Owner button, the pop-up for a user id and the menu for removing.
- **Pairing channels moves to `/chanmeta` too** (decision 118), instead of the list in the configs. A first version was built and taken out again: a `pair` option for Builders, the partner in the embed, an Unpair button, and the pair cleared when a channel is
  deleted. The id of the partner was kept in the record of only one of the two, so a pair couldn't be half saved.

**Proposal (Claude's), to be settled first:**

- **One menu while everything fits in 25, otherwise sections:** public and guild, and a section that outgrows 25 is split again.
- **How to switch sections is open.** The owner suggested an entry in the menu itself, whose description says what is selected in that section. Claude suggested a button, because an entry counts as a choice: a channel that may have one location couldn't pick it without
  giving up its location. A button's label has to be short, and it can't hold the list of selections, so the embed shows them.
- **What was on the menu is read from the message,** so it is right even if areas changed since.
- **The most locations allowed counts all sections.** With too many, nothing is saved and the reason is given.
- **`/location` needs a Save button** once there are sections, because the first choice starts the 30 days of waiting. **`/travel`** can be posted for everyone, so switching has to open a private copy. It also keeps its own list of locations. **`/rpthread`** only
  remembers a choice in its menu, so it has to be kept elsewhere.
- **Where:** a small file of its own, or `channelUtils.js`, as the owner suggested.
- **Unused code in `/chanmeta` can go:** `incThread`, `decThread` and `clearOwner` have no buttons, and the smaller view for channel owners is never reached, because only Builders can use the command.

**When it can't wait:** before `/location` has more than 25 options. Its menu stops working then.

## 15. Debuggability and testing

- `award.history` and `closure` live in `award.json`. `inspect` summarises them, and the attachment
  shows the whole life of the award.
- To reproduce a bug: download `award.json`, run it through `record.parse` and feed it to the pure `calculate` / `render` / `rules/caps.split`
  functions in a test.
- Every error is an `AwardError` with a code. `report()` gives the user a short message and posts a full embed
  with the attachment to `config.debug[type]` (reusing `Log.EMBED`). Cancellations aren't logged in full.
- `dryRun` replaces the `testmode` fork: same pipeline, but it posts ephemerally or to debug, and payouts are
  logged instead of sent.
- DEV stepping (`options.debug`) lives only in `pipeline.js`.
- `node --test` covers rules, ledger, store, record and render snapshots, plus a pipeline run with `auto:true` on
  fixtures. (The smoke test is only on the shelf.)

## 16. Decisions

Reviewed with the owner on 2026-12-10. **Open: 11 and 19** (table gold/loot values and loot rounding; both block
only Table 3), and **35** (exp past the daily cap; blocks Duel 22 and Duel 23).

1. **Table maths — decided.** Hybrid RP mult × `getTableExpCap(level)`, daily cap 1 × the table cap, **as separate
   settings** (`CAP.TABLE.*`, `MULT.TABLE`) that can be changed later without touching scene code (§8.1).
2. **Scene cap and overflow — decided.** The scene daily cap stays at 3 × `getRPExpCap`. Overflow RPP = 1000 ×
   excess mult, measured in `getRPExpCap` units (§8.2). **The RPP part is open again (35).**
3. **L20 reassignment for duels — decided: no.** Scenes and tables only; duels set `reassignable: () => false`.
4. **Split scenes — decided.** One DM approval for the whole paired session, and one exp log post (§12). Per-player log posts were planned, and dropped (123).
5. **Pair archive — decided.** Archiving one channel closes its partners in the same run (§12). **No longer happens (2026-12-31):** only threads are archived, and they have no pair (114).
6. **Old pending DM messages — decided.** DMs clear the queue (approve or reject everything pending) before each
   type is switched on (Duel 5, Scene 2). **Revised 2026-12-13:** only before the old code is removed (Duel 13, Scene 10). No legacy reader or converter is built.
7. **Day boundary — decided.** Midnight on the bot's server clock, as today. `time.js` is the only place that computes it.
   **Corrected (2026-12-14, Duel 6):** this said "the host's local midnight", but the old cap doesn't use that. `Utils.getDate()` moves
   every duel time onto a server clock first (the "Logged at (server time)" footers), and the old cap's day follows that clock. The new
   code keeps real times and works the day out on the same clock (`time.getDayKey`, `time.getNextCapReset`), so both caps change day together.
   That clock is UTC−6 when the host doesn't change its clocks, which Replit doesn't, so it is Central Standard Time all year, not New
   York time as `getDate`'s comment says. Changing that is the owner's call, and would change the old cap's day too.
8. **Ledger — decided.** New `rewardLedger` collection with **one record per character**, updated by each award
   (§7). **The cap day is the day the session is closed**, not the day it is approved. To allow for late approvals,
   the record keeps the last `TIME.LEDGER_DAYS` (30, decision 74; 7 at first) close days, and the daily reset prunes older ones.
9. **Duel order — decided.** 1v1 first, teams later (Duels 18-21). **Revised 2026-12-14:** gold comes after everything duels do today and after group duels (Duel 22),
   and features that belong together are built one after the other, so that none waits half finished (Duels 2-4, 5-7, 8-13, 14-17, 18-21, 22-24).
   **Revised 2026-12-16:** Reject reasons and Reopen come before Notes, so a rejected duel gets Reopen right after Undo. They swapped
   numbers: Reject reasons and Reopen is now Duel 8, Notes Duel 9. **Revised 2026-12-22:** scenes come before the rest of the duels (decision 63).
10. **Backup — decided (revised 2026-12-11): none.** `award.json` stays only on the DM message. The debug
    channel gets a report, with the award attached, only when something goes wrong (§6).
11. **Table gold and loot values — OPEN (deferred).** The per-level `CAP.TABLE.GP` and `CAP.TABLE.LP` tables.
    Planned shape: `cap[level] × mult`. Blocks Table 3 only.
12. **Daily caps for gold/loot — decided.** The daily cap is a **mult** budget that caps exp, gold and loot together:
    once it is reached, all three are scaled by the same ratio and the overflow mult is paid as RPP (§8.2). **The RPP part is open again (35).**
13. **What reassignment moves — decided: everything.** The earned mult moves, and exp, gold and loot are recalculated
    at the recipient character's level (§8.3).
14. **Table DM rewards — decided.** The DM earns the same way as players: from their own RP, as their `!vsheet`
    character (§8.4).
15. **Assign after approval — decided.** No DM confirmation: an assignment after approval applies immediately,
    charging the target's cap on the award's **close day** and paying any Take RPP then. A player may reassign an
    entry **once**; staff can reset that to allow another try, and staff assigns are unlimited (§8.3).
16. **Duel outcome presets — decided: removed.** The 👑 💀 ⏸️ 🔀 buttons are not ported. `edit:outcome` sets the
    winning side (recalculating xp and gold), and draws or other adjustments use `override` (§8.4, Duel 10).
17. **Rejected sessions — decided.** A DM **Reopen** action puts a rejected award back to `pending`, recalculated,
    for editing and approval (§9).
18. **Assign targets and Level 20 — decided (revised 2026-12-11).** The server starts at level 3, so level 3–20
    characters are assign targets (Level 20 characters can receive a reassigned award). In scenes and tables, a
    Level 20 entry **stays pending like an NPC entry** until the player chooses: **Keep** the exp, **Assign** it to
    another character, or **Take RPP**. NPC entries choose Assign or Take RPP. Nothing is charged or paid for a
    pending entry, and any player choice uses the one-per-entry turn (§8.3). Duels are unchanged (§16.3).
19. **Loot point rounding — OPEN.** Whole numbers (Rec, `ROUND.LP = 1`) or one decimal? Settle with 11; needed by Table 3.
20. **Undecided NPC / Level 20 entries — decided (2026-12-11).** On **approved** awards only, a pending entry
    converts to **Take RPP** automatically when its close day leaves the ledger window (midnight starting close
    day + `TIME.LEDGER_DAYS`). After that it is **locked completely**: no player or staff assign or reset; only undo
    of the whole award reverses it. Players are pinged once, when the XP log post goes up (changed 2026-12-13), and
    **not** again at the deadline or the conversion; the post shows the deadline as a Discord timestamp. Pending entries are kept in the ledger itself as waiting notes
    (77), so no separate collection is needed (§7, §8.3; Scene 6).
21. **Duel exp rounding — decided (2026-12-11).** Duel exp is **not** rounded to 10 at approval: it keeps today's
    exact parity values (e.g. 563), rounding only to whole exp when the daily cap scales it (`ROUND.DUEL.XP = 1`).
    Scene and table exp still round to 10 (§8.2).
22. **Embeds or components v2 — decided (2026-12-11): embeds only.** Every piece of this plan uses standard embeds.
    Moving to components v2 gets its own plan, written and reviewed at the very end (Finish 5) and not carried out as part
    of this one.
23. **Exp past the daily cap — decided (2026-12-12): a waiver per entry, not a day reset.** Staff (`config.role.Staff`
    only) can waive the cap for one character on one pending award, fully or by an amount of mult. A reset of the cap day
    was rejected: it would also free the cap for the player's other sessions that day, undo couldn't put it back, and it
    wouldn't change excess already paid as RPP. `/expcap` keeps its own reset for today (Duel 6).
24. **Travel button — decided (2026-12-12).** Scene and duel approval posts have the Travel button, and clicking
    it works exactly as today. It stays clickable after approve and reject (today it is greyed out). Tables don't get it. **Changed by 124:** duels don't either.
25. **Scene and table edits — decided (2026-12-12).** DMs keep full control of who an entry belongs to while the award is
    pending: another of the player's characters, merged with an entry already there, NPC, or Skip (Scene 7). This is separate
    from `assign` (§8.3), which is the player's choice of where an NPC or Level 20 award goes.
26. **Un-merge and the false starts' edits — decided (2026-12-12).** Merged characters can be split again (Scene 7). Ported from the
    false starts: adding and leaving out participants (Duel 25), recalculating after Raw (not in duels, decision 59), changing and deleting notes, clearing
    all overrides (Duels 9 and 11), the team editor and several winning teams (Duel 21). Not ported: Draw and the presets (§16.16), the edit
    menu's daily reset (Duel 6 and Duel 24 cover it) and the debug change log (Inspect). Copy is DEV only (§16.28).
27. **Order and merging — decided (2026-12-12).** **Order revised by 63.** Duels, then scenes, then tables, each finished and live before the next
    starts, so the live bot doesn't carry unused code. The cap waiver (Duel 24)
    and Travel button (Duel 16, dropped since, 124) therefore come after duels go live, instead of before. ~~RPP for exp past the cap **is** on when duels go
    live (§8.2).~~ Open again (35). The duel exp caps stay as they are, so that shadow mode can match today's results.
28. **Copy — decided (2026-12-12): DEV only.** It was a testing tool and never meant for the live bot. On hold since 2026-12-12 (see "Only for testing" in §14).
29. **Mult in duels — decided (2026-12-12): not shown or changed by hand.** The DM post leaves out the "`0.75x` cap" of each duelist
    and shows their share of the reward pool instead ("Projected (75%): …" for the winner, 25% for the loser, before caps). Calcs shows
    the exp and gold pools, then pool × share = amount, and the daily cap in exp for every type, not as a mult;
    and Override has no Mult for duels, only the single amounts. The mult is still worked out, because the daily cap needs it.
    A better way to adjust a whole duel award can be added later.
30. **Trace and Calcs steps — decided (2026-12-12): not in `award.json`.** The trace only showed how long closing took, and error
    reports have their own. The steps can be worked out again when a DM clicks Calcs. The amounts stay saved, because they are what was
    approved; if the rules give other amounts by then, Calcs says so.
31. **Old cap usage — decided (2026-12-13): not carried over.** When a type is switched on, the ledger starts empty instead of
    from `dailyExp`. A character can use that type's cap twice on that one day, which is fine. It replaces the seeding planned before.
32. **Removing notes — decided (2026-12-13).** A DM can remove their own notes; a Builder or Moderator can remove any (Duel 9). This narrows
    26, under which the plan let any DM change or delete any note. **Replaced for notes by 47 (2026-12-18):** one note, which any DM
    can add, edit or remove. What 33 says about overrides still stands.
33. **Reversing overrides — decided (2026-12-13).** The Override menu gets "Reverse a change", which puts back what the amount was before
    (Duel 11). Who may is the same as for notes (32): your own, or anyone's for a Builder or Moderator.
    Overriding an amount again, emptying it and Clear all stay open to any DM, whoever set it. Only a Builder or Moderator can remove
    the record of an override from the notes post.
34. **Picking the winner — decided (2026-12-14): a select menu.** It replaces typing a number in the channel, on the live bot, before the
    other approval changes (Duel 3). The same kind of menu is used when a DM changes the winner (Duel 10) and for several winners (Duel 21).
    **Revised the same day:** Abort Duel is an option in that menu for anyone who may answer, not a button for staff only. It ends the duel
    without a winner, an award, a transcript or an approval post.
35. **Exp past the daily cap as RPP — OPEN again (2026-12-14).** The owner is reconsidering R3 and the RPP part of 2, 12 and 27, because
    it may be exploitable. To be settled together with gold, before Duel 22 is built. Until then exp past the cap is lost, as today.
    **For scenes, it is paid (92).** Duels and tables still wait for gold.
36. **Closing works from the interaction — decided (2026-12-14).** The code that closes a session gets the interaction, not a channel, and
    asks and answers through it. So a private command stays private all the way. Only what has to stay in the channels is posted there (Duel 2).
37. **Officially or as a test — decided (2026-12-14).** When staff conclude a duel from the message menu, the last question is whether to close it
    for real or only as a test, which posts nothing and leaves the duel open. On live and in DEV (Duel 4). Scenes: yes, decision 65.
    **Added the same day:** in DEV a third choice, Test with Approval, also sends the DMs' post (Duel 5). Became Send Approval for duels, on live too (decision 101).
38. **Levelling up mid-day — decided (2026-12-14).** The daily cap counts the share of a day used (mult), not exp. What a character has already used
    stays the same share, and what is left is worth exp at the level of the next award. Example: level 5 (cap 500) earns 375, so 75% of the day is
    used; at level 6 (cap 600) the rest is worth 150. Each award uses the level from when it was closed. Unlike today's `dailyExp`, the order of
    approvals doesn't matter (Duel 6, Scene 3).
39. **Reject reasons through a menu — decided (2026-12-14).** Duels stop asking for a reason in the channel. Reject gets the scenes'
    choices (Explain with a pop-up, None, Silent, Cancel), asked privately through the interaction, built once in `approvalPrompts.js` so that scenes and
    tables use the same code (Duel 8, Scene 2). The presets' reason goes with the presets (Duel 10).

40. **Nightly clean-up — decided (2026-12-14): moved from Duel 6 to Scene 5.** Duels have no pending NPC or Level 20 entries, which
    the job is really for. Duel 6 clears old days whenever it saves a character's record, so caps are right without it; the only
    cost is a few small old days left on characters who stop duelling (Duel 6, Scene 5, §7).

41. **A small award file — decided (2026-12-14).** `award.json` is sent to Discord on every save and fetched on every click, which counts
    against the bot host's data quota. In the end it is made as small as it can be: nothing that isn't needed, short keys, no indentation,
    and older files still readable (Finish 6). Until then, a piece adds to the file only what something reads.

42. **A fixed reset, then UTC — decided (2026-12-14).** The new code's day stops depending on the host's clock: `time.js` uses a fixed
    `TIME.OFFSET` of UTC−6 (Duel 6, part 3), the same midnight the old cap uses on Replit today. Players are around the world, so the reset
    moves to midnight UTC (`TIME.OFFSET` 0), but only once scenes are on the cap record too (Scene 3), so that duels and scenes keep
    resetting together. The day of that switch is 6 hours shorter, and nothing is counted twice. The old cap (`dailyExp`) keeps reading
    the host through `Utils.getDate` until it is removed (Finish 2). This narrows 7.

43. **A reset message — decided (2026-12-14; settled 2026-12-24).** At each reset the bot posts a message that the daily caps have reset. It comes with Scene 3 instead of
    Scene 5, once duels and scenes reset together. It goes to `chan.xpLog` on live and `debug.xpLog` in DEV, and pings nobody.

44. **Forgiving one session — decided (2026-12-14): no, the `/expcap` reset stays "reset all".** Choosing one duel to forgive was
    considered once the record kept each duel apart. It was left out because Undo (Duel 7) already takes one wrongly counted session
    off the cap, with its history, and the cap waiver (Duel 24, §16.23) gives one award exp past the cap. Forgiving an earlier session
    also wouldn't give back exp that later sessions lost to the cap, so it would promise more than it does. See also 23.

45. **An action's progress in Mongo — decided (2026-12-16): `rewardStatus`.** While an approve, reject or undo runs, what it has
    done so far (the first click's action, who and when, and the log posts sent with their reason) is kept in a small `rewardStatus`
    record, one per approval post, instead of in `award.json`. The file is edited once, at the end, and the record is then deleted.
    A click after a restart carries the action on from the record; if the file already shows the result, the file wins and the
    record is cleared. A record left by a failure isn't expired: it stays until a DM finishes the action (§7.1).
    - **Why:** each action sends the file once instead of once per step, which matters more as scenes grow (41); and a restart
      between the exp log post and the last edit no longer posts the log twice (Duel 7).
    - **What it replaces:** the file's `applying` / `reverting` write-ahead (§5, §7, §9). The file is still the only full copy of the
      award and is replaced on every change (§1, 10); the record holds only the click and message ids, and only while an action runs.
    - **Built in:** Duel 7, part 4 (chosen 2026-12-16), for approve and reject. Undo gets none (75).

46. **Room for notes — replaced by 47 (2026-12-18).** Kept for the record: A duel's exp log post is one message (6000 characters), and every
    note is shown in it. All notes together may take up `LIMIT.NOTES` (4000); a note past that is refused, and the DM who wrote it
    gets the text back to copy. Showing only what fits, or more exp log posts, were the other choices. The notes post then fits in
    one message too, and has no pages (§9, Duel 9). DM-only reasons (Duel 10) may need the notes post to grow; that is decided there.
    **Safe for 1v1 only:** group duels (Duel 18) measure the room on the real exp log post, and give notes that don't fit a message of
    their own, instead of this fixed limit. Or, to consider first: notes kept in Mongo and shown privately by a Notes button (Duel 18).
47. **One note — decided (2026-12-18).** An award has one note, for DMs and players. Any DM who can click its buttons can add it,
    edit it or remove it (by sending it empty), whoever wrote it. It shows as a field on the DM approval post and in the exp log post.
    Chosen because several notes, with a notes post, a menu, writer-only removal, history and a shared limit, were getting too
    complicated. Replaces 32 for notes, and 46; the notes-in-Mongo idea went with it. Built in Duel 9.
48. **A rejection's reason is the note — decided (2026-12-18).** Reject's Explain (39) writes the award's one note (47) instead of a
    comment of its own, so there is one text to show, edit and remove. It starts with the note there is, and replaces it. None and
    Silent leave the note alone, and Reopen keeps it. Built in Duel 9.
49. **A correction's reason is only in the file — decided (2026-12-19).** The owner is concerned about the room corrections would take in
    the embeds. The reason is saved in `award.json` and shown in Inspect (Duel 15). The posts only say that the duel was manually
    updated, without the reason. Replaces the notes post for the reasons of overrides and edits (§9, 33).
    **The reason and the note stay separate,** unlike a rejection's reason (48): staff decide what players see. A DM who wants to tell
    the players why writes it in the note. Making the reason the note was considered and turned down.
50. **Raw is for Builders only — decided (2026-12-19).** Only `config.role.Builder` may use Raw, not Staff, Moderators or
    Helpers without that role. Duels have no Raw (59), so this only counts if scenes get it.
51. **Edits are for Staff, Moderators and Builders — decided (2026-12-19).** Everything in the Edit menu, except Raw (50), needs
    `config.role.Staff`, `Moderator` or `Builder`, checked on the click. Where an older part says any DM can edit or override, this
    replaces it. Approve, Reject, Undo, Reopen and Note stay open to everyone who can see the approval post. So Helpers without one of
    those roles can't correct a duel once the presets are gone (Duel 10, part 3), which is intended.
52. **The cap counts exp set by hand — decided (2026-12-19).** In a duel, the daily cap goes by the exp a DM sets, not by the calculated
    exp. So a character set to 0 keeps their cap for the day, and setting exp by hand can't go past the cap: that stays with the
    waiver (23, Duel 24). Replaces the rule in §8.2 for duels.
53. **A new winner clears exp set by hand — decided (2026-12-19).** Changing who won a duel works out everyone's exp from the start. An amount
    set by hand was meant for the result as it was. The log keeps what was cleared. Replaces "overrides stay on top" for a change of
    outcome; Raw, if scenes get it (59), still keeps them.
54. **Draw is an outcome — decided (2026-12-19).** Change Outcome offers a Draw next to the characters, so a draw isn't made by typing both
    amounts. It gives what ⏸️ gives: half of the limit for the loser's level to each, held to their own limit (**changed by 125, 129 and 131:** half of the limit for the other side's level). Replaces 16 for draws;
    the old buttons themselves still go.
55. **Recalculate — decided (2026-12-19).** Both of Edit's menus offer it: the winner by the standard rule (the only one standing), and
    everyone's exp worked out from that, with exp set by hand cleared.
56. **Reversing corrections in duels — decided (2026-12-19).** Clear all stays, next to Recalculate. Reversed changes are deleted from the
    file instead of marked. "Manually updated" goes when no changes are left. Staff can't reverse someone else's change; Builders and
    Moderators can. How it works: Duel 11.
57. **Skip waits for group duels — decided (2026-12-21).** Leaving a character out moves from Duel 12 to Duel 25, after group duels (18-21).
    Every duel has exactly two characters until then, so skipping one would only leave a duel that can't be approved. Adding a character
    goes with it, because the maths refuses three.
58. **Level Correction — decided (2026-12-21).** Edit gets an option of its own for a character's level, because players often ask for that
    after the duel was closed. It is for everyone who may edit (51), not only Builders. **It clears exp set by hand,** for both
    characters: that was meant for the old level and its limits, so both amounts are worked out again from the new one. Staff can set exp
    again if it is still needed. How it works: Duel 12.
59. **No Raw in duels — decided (2026-12-21).** HP, players and names can't be edited in duels. Change Outcome, Set Exp and Level Correction
    cover what goes wrong there, so Raw would add more complication than value. A duel with the wrong player or name is rejected and
    sorted out by hand. Scenes get Change Player instead (90).
60. **The right player for a shared name — decided (2026-12-21).** Raw stays out of duels: a duel whose players aren't found is refused at
    closing, before there is a post to edit. Instead, the bot finds the player better when closing: from their turn, then from who wrote the
    roleplay, then by asking. Built in Duel 18, where characters without a turn and shared names are more likely.
61. **A duel that can't be awarded stays open — decided (2026-12-21).** Once Duel 13 removes the old approval posts, a duel the new code
    refuses or fails on isn't closed: nothing is posted, whoever closed it is told why, and the debug channel gets the reason and the data
    gathered so far. It can be closed again later. Until group duels, staff can't force-close anything but a 1v1.
62. **A duel that can't be closed can be aborted — decided (2026-12-21).** Otherwise a group duel, or one that can't be awarded, would block the
    channel. Its players (with `/duel`) and staff are told why, and can end it with no winner and no exp, or leave it open.
63. **Scenes before the rest of the duels — decided (2026-12-22).** Scenes pay RPP and use up caps while a post is being built, and Undo gives
    neither back. That matters more than what the remaining duel pieces add, and it shows early which parts of the approval code need to be
    shared. **Order (Scene 7 changed by 86):** Scenes 1-6, Scene 7 part 1, Duel 14 with Scene 8 (warnings for both), Scenes 9-10, Duels 15-25, then tables. Not at
    Scene 4, as first suggested: Assign NPC XP and Edit would still be on the old code then. Scenes 11-13 come after
    Scene 10 (decision 104). No piece is dropped or renumbered.
64. **A scene that can't be posted stays open — decided (2026-12-23).** If the DMs' approval post can't be sent, the scene gets no summary and no scene break,
    so it can be closed again later. The debug channel gets the reason, a link to the channel, and a link to the scene's last message if possible. An
    auto-closed thread stays archived, so someone has to close that scene by hand (Scene 2, part 4).
65. **Scenes get the test features duels have — decided (2026-12-23).** From the message menu: officially or as a test. In DEV: Send Approval (called Test with Approval until 2026-12-30), the `private`
    option, and the Break button (Scene 2), and the Day Back button (Scene 3).
66. **No scene break from the message menu — decided (2026-12-23).** Only the staff member sees it, on purpose: staff use the menu to close an earlier scene that
    was never closed properly, and a break in the channel would interrupt the scene going on after it. Don't "fix" this.
67. **Scenes have a Note button — decided (2026-12-23).** The same single note as duels (47, 48): any DM can add, change or remove it, in every status. It shows
    above the Scene field on the approval post and in the exp log post. A rejection's reason is that note, so the "DM Note" footer goes.
68. **`/expcap` shows totals, not sessions — decided (2026-12-24).** It shows each type's total for the day and the one reset they share. This replaces the list with links to
    the exp log posts, asked for on 2026-12-14, so the cap record doesn't keep those links either.
69. **Staff's reset by type — decided (2026-12-24).** After picking a character, Staff choose to reset the day's duels, scenes or both, or cancel. The character menu has a
    Cancel too. This narrows 44: the reset no longer always frees everything, but one session still can't be picked.
70. **A scene's file keeps the exp that was given — decided (2026-12-24).** `applied`, the exp after the daily cap, is saved on approval, as for duels.
71. **`/expcap` shows at most 24 characters, and Remove asks first — decided (2026-12-25).** The limit for players is 15, so 24 leaves room to clean up old records.
72. **Staff's reset uses menus — decided (2026-12-25).** Two menus replace the row of buttons of 69, as tables will be added. Several characters can be reset at once, and
    characters and types with nothing to reset are left out.
73. **Undo after the cap record is cleared — decided (2026-12-25).** Undo has no time limit: any DM can undo a scene at any age, and the bot takes its RPP back. The award file says how much was paid,
    the database keeps track of whose RPP was taken back, and the file is saved once, at the end. (This replaces a first version, where a Builder took the RPP back by hand.)
74. **30 days instead of 7 — decided (2026-12-25).** `LEDGER.DAYS_KEPT` is 30, for duels and scenes. That one number is how long the cap record keeps a day (8), how far back Staff can look in `/expcap`, and, from Scene 6 on, how long players can choose for an NPC or Level 20 entry (20). The owner wants
    the players' limit to stay the same as the rest, so it gets no setting of its own.
75. **Undo deletes a scene's exp log post first — decided (2026-12-25).** This replaces the "being undone" mark that was planned for Scene 5. Once the post is gone nobody can click Assign on it, and a choice
    that was already open checks that the post still exists. Scene 6's job must also leave a half-undone award alone; how is settled there.
76. **No Assign button on the approval post — decided (2026-12-25).** Edit can already give an entry to another character, and Staff can choose on the exp log post right after approving. Giving RPP through
    Edit was reviewed as Scene 7 part 3, and dropped (88).
77. **Undecided entries are noted in the cap record from Scene 5 on — decided (2026-12-25).** The note uses none of the cap. Scene 6's job finds expiring entries by it, instead of opening every award file. It is written
    a piece early so that every scene approved after Scene 5 gets the deadline. If the approval post was deleted, the job deletes the note and reports it (Scene 6; replaced by 84).
78. **Old Assign NPC XP buttons work as before until Scene 10 — decided (2026-12-25).** Only how they find an NPC was corrected (2026-12-26, Scene 5 part 3). Old posts aren't converted. They only offer entries that still say "Pending". Known effect: Undo on a post without a file gives
    back neither exp nor RPP, so approving it again can give an NPC's reward twice. DMs should not undo those.
    **No cutoff date for players (owner, 2026-12-27):** the past scenes have all been given RPP already, so nobody has to be told before Scene 10.
79. **No answer to Assign changes nothing — decided (2026-12-25).** The entry keeps waiting, and the player's turn isn't used. The Default button stays, because the question says what it picks.
80. **A choice by Staff is final for the player — decided (2026-12-25).** It counts as if the player had made it, so the player can't choose after it. Staff can re-assign the entry any number of times, whoever chose
    first. This replaces the older rule that a Staff choice doesn't use up the player's turn (§8.3).
81. **A reset takes the choice back completely — decided (2026-12-26).** The exp or RPP goes, `reassign` is null again, and the exp log post shows the NPC as pending. Before, what was given stayed until the player chose
    again. There is no `playerUsed` any more: a filled-in `reassign` means that the one choice was made.
82. **DMs see and clear a kept choice with Edit — decided (2026-12-26).** The waiting approval post shows `Assigned:`. Any edit of that NPC forgets the choice. Reset in Edit puts an entry back as it was when the scene was
    closed, and splits what Edit merged.
83. **A missing exp log post at the deadline: pay nothing, tell nobody — decided (2026-12-26, simplified 2026-12-27).** If a scene's exp log post is gone when the 30 days are up, because an Undo was cut off or someone deleted the post,
    the job only removes the waiting note. Staff know already: they deleted it, or were told to click Undo again. The entry stays pending in the file, so if the scene is undone and approved again, it becomes RPP at once (Scene 6).
84. **A deleted approval post: still pay the RPP — decided (2026-12-27).** The waiting note keeps the amount (`rppDue`) and the exp log post (`log`), so the job pays without the award file and changes the exp log post. The debug channel isn't
    told, as there is nothing to do. This replaces the part of 77 that paid nothing. If the exp log post is gone as well, nothing is paid and nobody is told, as in 83.
85. **Edit on scenes asks in private, without a reason — decided (2026-12-27).** Only the DM who clicked sees the questions, as for duels. A message in the DMs' channel then says who changed what. No reason is asked for: the note is there for
    explanations. Scene 7 part 1 has no exp set by hand, and no RPP through Edit (76). Exp set by hand is still to be reviewed (part 6). RPP through Edit was dropped (88).
86. **Scene 7 in six parts — decided (2026-12-27).** Part 2 is only splitting merged characters. The rest gets parts of its own, so that the owner can review and consider each properly: RPP through Edit (3), reversing single changes (4), Raw (5), and any other
    loose ends (6). None of those is decided yet. Part 2 comes right after part 1, before Duel 14 with Scene 8, because a DM can't put a wrong merge right until then. This changes the order of 63.
    **Parts 3 to 6 come next too (owner, 2026-12-27):** they aren't skipped or left for later. Each is reviewed, then built or dropped, before Duel 14 with Scene 8.
87. **Split Merged — decided (2026-12-27).** The option in Edit is called "Split Merged". After a split, Reset works on each half by itself, and halves that are the same character again are merged.
88. **No RPP through Edit — decided (2026-12-27).** Scene 7 part 3 is dropped. Staff can give RPP for an NPC or a Level 20 on the exp log post right after approving, so it would only save one step.
89. **No reversing of single changes on scenes — decided (2026-12-27).** Scene 7 part 4 is dropped. An edit of a scene is one pick from a menu, so a wrong one is put right by picking again, or with Reset or Split Merged. If part 6 adds exp set by hand, how to take
    that back is planned there.
90. **Change Player instead of Raw — decided (2026-12-27).** Scene 7 part 5 gives Edit a "Change Player" option, and `/scene` then asks for an unknown player with the same member menu. Two steps, Edit first. Scenes get no Raw, so nobody has it (50, 59).
    Anyone in the channel may answer in `/scene`, as today (confirmed by the owner). The 2 minutes are as proposed.
91. **No exp set by hand on scenes — decided (2026-12-27).** Edit already puts the player, the character, the level and merged names right. An amount set by hand would also need rules for the cap, for choices, and for taking it back (89).
92. **RPP for scene exp over the daily cap — decided (2026-12-27).** All of it is paid, without a daily limit, also for exp that a player gives to a capped character. It is what is left of Scene 7 part 6, and comes before Duel 14 with Scene 8. This answers 35 for scenes. Duels and tables still wait (Duel 23).
93. **Buttons in Edit on scenes — decided (2026-12-27).** The options that aren't characters leave the menu and become buttons. A piece of its own, Scene 7 part 7, because it only changes how Edit looks. `types/scene/edit.js` may go over 400 lines for it.
94. **Closing from the message menu isn't a warning — decided (2026-12-28).** Staff close sessions that way as part of their work, so the approval post only has a note with who did it, and doesn't turn orange for it. For duels and scenes. "Closed by someone who didn't take part" is only a warning for the commands.
95. **No notes about the daily cap or about long scenes — decided (2026-12-28).** `AWARD.CAPPED` and `SOURCE.LONG_SPAN` are dropped from the approval posts of every type: they are irrelevant to the DMs.
96. **Replaced by 116.** **Scenes with only one player are refused — decided (2026-12-28), to be built with split-channel scenes (Scene 11).** Not before, because a player who is alone in one channel may be playing with someone in its paired channel.
97. **"Only one participant" is a warning, not a note — decided (2026-12-28).** Until 96 is built.
98. **What a name match gives — decided (2026-12-28).** 90% or more: that character. 75% to 90%, or whole words that match just one character: that character, with a note. Less: the player's only character, with a note, or an NPC with a note if they have several. The same with
    and without Tupperbox. An NPC whose player has none of `npcRoles` and `legacyRoles` gets a warning. Part 5 of the warnings (Scene 8).
99. **An unknown player only gets a warning — decided (2026-12-28).** They are rare, and Edit can set the player afterwards. No automatic Tupper lookup when a scene is closed.
100. **Name matching goes in a reusable utility, not in the award code — decided (2026-12-28).** More robust matching for the whole bot may get its own plan after the award pieces. The existing `utilities/charMatchUtils.js` is the place for it (Claude's proposal).
101. **Send Approval and Cancel — decided (2026-12-28).** `/duel` can't close an older duel while a newer one is going on. Staff can send one for approval again from the message menu, on live too, without closing or interrupting anything. The DEV button
    Test with Approval became Send Approval for this, and the question got a Cancel button. For scenes only Cancel is new, because closing one from the message menu already posts nothing in its channel (decision 66; Claude's proposal).
102. **One answer confirms a scene — decided (2026-12-29).** After `/scene`, the first 👍 or 👎 counts, from any player, whoever ran the command, Staff or a Moderator. A scene can have many players, and they don't all have to be there. Duels keep both players' 👍,
    and whoever ran `/duel` can't answer for them. (`awaitConfirmation` in `funcsScene.js`)
103. **Anyone may close a scene — decided (2026-12-29).** `/scene` checks neither roles nor who took part, on purpose. The DMs' post still warns with `CLOSE.UNINVOLVED`. Someone who neither took part nor ran the command can't answer the confirmation, unless
    they are Staff or a Moderator, so that a bystander can't cancel it.
104. **Paired channels come right after Scene 10 — decided (2026-12-29).** Scenes 11-13 are built before Duels 15-25. This completes the order in decision 63. Scene 13 was dropped later (123). Scene 11 needs the owner's `getPairedRPChannel`.
105. **The whole bot's name matching waits — decided (2026-12-30).** It was built early, also in `findClosestMatch`, and taken out again the same day, so as not to hold up Scene 8 part 5. Decision 100 stands. When it is built, the matching is a black box: the methods
    inside can be swapped with little change to the code that calls it. `/testnames` gets a thorough test that compares methods. See [Later: name matching for the whole bot](#later-name-matching-for-the-whole-bot) in §14.
106. **Edit's Default goes by the new name matching — decided (2026-12-30).** From Scene 8 part 5 step 2 on, by the rules of decision 98. A name that is less alike gets no Default if the player has several characters. Until then it is the closest name from 15% on.
107. **Omitted characters can be brought back into a duel — decided (2026-12-30).** The owner's idea: like skipped characters in a scene. In Duel 25, after group duels, because a duel between two can't be closed if one of them has no level. They stay a short list on the
    post instead of a field each, because most are companions and monsters (Claude's proposal).
108. **Whole words that match are sure — decided (2026-12-31).** Changes decision 98: a name like "Corin" is "Corin Vale" without a question, if just one of the player's characters has those words. `/testnames` showed many such names as unsure, only
    because of their percentage. If a title is all they share ("Lady" and "Lady Vale"), it stays unsure (Claude's proposal). The words count in both directions, so "Corin Vale the Red" is "Corin Vale". Part of a word, such as "Des" or "Mona" for "Desdemona",
    gives that character with a note (owner). It needs at least 3 letters, and only the posted name can be the short one, so "Brann's Wolf" isn't "Brann" (both Claude's proposal). Nicknames that aren't part of the name wait for the later plan.
    A sure match by words has the note "Partial Match" (`PART.PARTIAL_MATCH`), and is in `closure.guesses` with `isPartial`, so that an edit takes the note away and Reset brings it back. If several characters fit, by whole words or by a part, the highest
    percentage decides (owner). Such a match isn't sure, so `/scene` still asks. In a draw, such as "Vale" with "Corin Vale" and "Elena Vale", or if they only share a title, the rule is passed over (Claude's proposal).
    The rest of the later plan for name matching (decision 105) still waits.
109. **Fewer wrong matches, but not more NPCs — decided (2026-12-31).** With an NPC, the player can give the exp to any of their characters with Assign XP, which can be abused. So a doubtful match stays a match, and is asked about and noted instead:
    - More titles count as titles, such as Captain and King (`TITLE_WORDS` in `charMatchUtils.js`). "Captain" alone is only an unsure match for "Captain Vale".
    - A character with a single word as their name isn't sure if the posted name has more words, titles aside: "Ash Golem" may not be "Ash" (`hasExtraWords`).
    - If only the percentage decided between several, the note names the next one: "Unsure match: `Des` (or `Desdemona`)" (`other` in `closure.guesses`).
    - Part of a word only counts at its start or end, so "Ash" isn't "Natasha". Only this one, and a title as part of a word ("King" and "Kingsley"), can make a name an NPC that was a match before.
110. **Only the live bot closes archived threads — decided (2026-12-31).** DEV is on the same server (the same `GUILDID`), so both bots would close each archived scene. DEV only has the menu command "Conclude Scene (Auto)" to try it. Changes §10, which dropped the
    `config.PRODUCTION` check.
111. **Avrae's `!br` doesn't close a scene — decided (2026-12-31).** The break is deleted, and the players are told to use `/scene`. Closing the scene instead was considered: but a break doesn't say that everyone is finished, and closing by itself asks nobody who is who
    or whether the levels are right. Scene 9 part 2.
112. **Scene 10 doesn't wait for a week after Scene 9 — decided (2026-12-31).** Old code goes a week after its replacement is live. Award files replaced the old scene code, and are on for the live bot since 2026-12-24.
113. **A scene without an award file stays open — decided (2026-12-31).** As for duels (61). The old buttons, which worked without a file, are gone. Nothing is posted, the reason is in the debug channel, and the scene can be closed again.
114. **Paired channels are fixed pairs — decided (2026-12-31).** Listed in the configs for now (118). Linking two channels for just one scene was offered and not chosen. Threads have no pair, because nothing says which thread belongs to which (Claude's reading, as this was part of the choice).
115. **Scene 12 is part of Scene 11 — decided (2026-12-31).** Otherwise the partner channel would have had no scene break in between, and its roleplay could have been awarded twice. Scene 13 kept its number, and was dropped later (123).
116. **A scene with only one player is closed, but can't be approved — decided (2026-12-31).** Approve is greyed out, and the warning says why. Players in paired channels are counted together. Archived threads are closed with the warning. The same for `/scene` and the message menu. Replaces 96.
117. **The location menus wait until the awards are finished — decided (2027-01-01).** They came up with `/chanmeta` in Scene 11, but are out of its scope and not urgent. See "Later: one location menu" in §14.
118. **Paired channels are listed in the configs for now — decided (2027-01-01).** `pairChannels`, like `duelChannels`. Setting them in `/chanmeta` waits for the location menus (117), so that the command is changed once.
119. **Characters with the same name are kept apart by their player — decided (2027-01-01).** Before, two players with the same name kept a scene from being closed, and if the bot couldn't tell their Tuppers apart by name and picture, all posts would have gone to the first one. Tupper posts are looked up all at once, one lookup per channel, and name and picture are only used for posts without a record.
120. **In paired channels, each summary only shows the characters of its own channel — decided (2027-01-01).** So nobody sees there who was in the other one. Only the players in the command's own channel are asked to confirm (Claude's reading, as a ping shows who it is).
121. **In paired channels, the other channel is closed like an auto-closed scene — decided (2027-01-01).** Whoever closes the scene may not know what went on there. So its names aren't asked about, it gets the auto-closed summary and a scene break, and neither channel's summary mentions the other. The DMs still get one approval post for both.
122. **An unknown player counts as a second player — decided (2027-01-01).** So a scene with one known and one unknown player can be approved. The DMs see the warning "Unknown player", and can set the player with Edit. If that turns out to be the same person, Approve is greyed out after all, with the warning "Only one participant" (owner, 2027-01-01).
   Claude's reading: a scene can't be closed from the channel where nobody wrote, and the DMs' post has no extra warning that one half wasn't confirmed, only the note about the paired channels and the notes about names.
123. **No separate exp log post for each player of a paired scene — decided (2027-01-01).** Scene 13 is dropped. The one exp log post lists and pings everyone and links to both channels, so it shows who was in the other one. The channel summaries still don't (120, 121). Changes 4. Claude's reading: this goes for tables too.
124. **No Travel button on duels — decided (2027-01-01).** Duel 16 is dropped. Scenes keep theirs. Changes 24.
125. **A draw shares the average of both levels' limits — decided (2027-01-01).** For exp and gold, half to each, held to their own limit. Before, it was the limit for the level of whoever was marked as the loser, so the same draw could pay differently. Built with Duel 15.
    The rule is `DRAW.POOL` in `constants.js`: `'average'`, `'lower'`, `'higher'` or `'loser'` (the rule before), worked out in `rules/pool.js`. If half isn't whole exp, both are rounded up. A draw that was made before a change keeps its amounts, and Calcs says that the rules changed.
    With levels far apart, the higher level gets more from a draw than from a win (level 20 against 5: 1550, not 375). The owner knows and keeps the average, as only staff can declare a draw. **Changed by 129:** `'lower'`, and by **131:** `'opponent'`.
126. **An archived duel that is still going on, or isn't a 1v1, is posted in the debug channel — decided (2027-01-01).** It stays open, and staff clean it up. Duels that aren't 1v1 must close properly once group duels are supported (Duel 19).
127. **Edit keeps its roles for a duel without a winner — decided (2027-01-01).** Only Staff, Moderators and Builders set the winner of an auto-closed duel that has none. Helpers can't approve it until then.
128. **A duel where both fell can be a draw — decided (2027-01-01).** The menu that asks who won offers a draw, only if both are at 0 HP. Picking a winner stays 75% and 25%. An archived one is a draw without asking. Built with Duel 18.
129. **A draw shares the limit for the lower level — decided (2027-01-01), changed by 131.** Changes 125, because players can now pick a draw themselves. A draw then never gives more than a win.
130. **Duel 19: who won, and partial victory — decided (2027-01-01).**
    - **Closing** a duel with more than two characters always asks for the winning side, with a menu where several can be picked. Everyone else lost.
    - **Archived,** it goes by HP: whoever is standing won, with a warning. If everyone or nobody is standing, it is undecided. Edit has to take several winners for that, so this moves from Duel 21 to Duel 19.
    - **Partial victory** is as in the older attempt, for more than two characters only. A winner at 0 HP gets 50% instead of 75% for their part. If the limits of the knocked-out winners add up to at least the losers' own, the losing side shares 50% of those instead of 25% of its own.
      One setting turns it off. Its comment says what each choice does to the award.
131. **In a draw, each side gets half of the other side's limit — decided (2027-01-02).** The owner's idea, for 1v1 and for teams, where the limits of a side are added up. Held to everyone's own limit. Changes 129, which stays as the setting `'lower'`.
    A draw still never gives more than a win, and with everyone down it gives the same as partial victory. A side whose opponent has at least twice its limit gets its full limit, as for a win. The owner knows.

## 17. Risks

| Risk | Mitigation |
|---|---|
| Large or split scenes overflow embed limits | `render` paginates (`layout.paginate`, which keeps the channel and approval fields together on the last page; `EmbedPaginator` can't); JSON and buttons go on the last page; pages are recorded |
| DM message deleted → award data lost | Recent cap usage (last `TIME.LEDGER_DAYS` days) survives in the ledger; there is no other copy of the award (§16.10); restrict Manage Messages in the DM channel |
| Edit races on one message | Per-message mutex (single process) |
| Attachment fetch fails or URL expired | Always re-fetch the message; retry once; `report()` with UI restored |
| Crash between ledger/payout and `store.write` | Write-ahead `rewardStatus` record (§7.1), so a retry resumes the action and reuses posts already sent; `ledger.apply` is idempotent per (award, participant); payout checks the ledger contribution's `rppPaid` before paying (§7) |
| unb-api or Mongo outage mid-approve | Fail loudly, keep the buttons enabled, retry safely (idempotent apply) |
| Award approved or undone more than `TIME.LEDGER_DAYS` after its session closed | Its day's usage was pruned, so the cap isn't checked/undone exactly; `LEDGER.WINDOW` warns the DM; raise `LEDGER_DAYS` if this happens often |
| Host timezone changes (Replit) | The reset follows the host clock by decision (§16.7); `awardReset.js` logs the resolved zone at startup so a shift is visible |
| Rate limits from pair fan-out and per-player posts | Post sequentially; one summary per source |
| Behaviour drift while porting | Shadow mode + amount diff before each flag flip |
| A type has to be switched back after going live | The way back (§14.2), tried in DEV before each switch; old code is deleted only after a week `on` |
| Scope creep returns | One small piece at a time, under the rules in `plan_awards.md`; no unrelated file edits |

## 18. Where the old stages went

| Old stage | Now |
|---|---|
| 0a–2b, D1 clean-up (finished) | "Finished on the shelf" in §14 lists the piece that uses each |
| D1a | Duel 13 (moving the parser) |
| D1b | Duel 22 (gold) and Duel 14 (warnings). The exp maths is in Duel 1 |
| D1c | Duel 1 |
| D2a · D2b, D2c · D2d | Duel 6 · Duel 10 · Duel 5 |
| D3a | Duel 13 |
| D4a · D4b · D4c · D4d | Duel 18 · Duel 19 · Duel 20 · Duel 21 |
| D5a · D5b · D5c · D5d · D5f | Duel 14 · Duel 17 · Duels 12 and 25 · Duels 9 and 11 · Duel 24 |
| S0a, S0b, S1a, S1b | Scene 1 |
| S2a · S2b · S2c · S2d | Scene 5 · Scene 6 · Scene 2 (Duel 16 was dropped) · Scene 7 |
| S2e, S2f · S2g · S2h | Scene 8 · Scene 9 · Scene 2 |
| S3a | Scene 10 |
| S4a, S4d · S4b · S4c | Scene 11 · Scene 12 · Scene 13 (dropped) |
| T1a · T2b · T2c · T3a | Table 1 · Table 3 · Table 2 · Table 4 |
| Za · Zb · Zc · Zd · Ze | Finish 1 · 2 · 3 · 4 · 5 |
| D5e, T2a, Copy (2k) | DEV testing only (end of §14) |

The history of the old plan's versions is in §18 of `plan_approvalPipeline.md` on `_dev_approvalUtils`.
