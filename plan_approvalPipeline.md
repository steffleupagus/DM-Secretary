# Plan: Shared Approval & Reward Pipeline (Duel → Scene → Table)

**Updated:** 2026-12-13 · **Branch:** `_dev_approvalUtils` · **Status:** merged plan v2.21 (§16.11 and §16.19 open; both block only T2b); stages 0a–2b done. Copy is on hold at the owner's request.
**Now working towards:** merge point **D1**, duels in shadow mode (§14.2). Nothing is on `main` yet.
This plan replaces the earlier version of this file and every earlier approval plan. It merges two drafts that were
written separately: §18 says where each part came from.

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
| R3 | For all three types, anything past the daily cap is paid as RPP: `1000 × mult`, where mult is the excess multiplier. The cap is a mult budget that limits exp, gold and loot together (§16.12) | §8.2 |
| R4 | Level 20 entries wait for the player's choice, like NPC entries: keep the exp, assign it to another of the player's characters (level 3–20), or take RPP (every reward kind is recalculated at the target's level; scenes and tables only) | §8.3 |
| R5 | Scene and Table get an issue list for DMs like the duel's. It includes "auto-closed by archive" and "closed manually by someone who was not involved" | §11 |
| R6 | Paired RP channels or threads come from `ChanUtils.getPairedRPChannel`. `/scene` or `/table` in one runs in all of them. A split scene posts rewards per player instead of one combined post | §12 |
| R7 | Rewards include **gold for duels** and **gold and loot points for tables** (as well as exp and RPP) | §8.4 |
| NF | Modular, debuggable, maintainable, reusable; Scene and Table need only small edits | §4, §15 |

---

## 3. Background

### 3.1 Current bot (`DM Secretary - Current`)

| Area | File | State |
|---|---|---|
| Duel | `utilities/funcsDuel.js` (997 lines) | Old 1v1 flow. State is JSON in a URL (`tinyurl.com/tjson?input=`) in a "Data" field. Buttons: Approve / Reject / 👑 / ⏸️ / 💀 / 🔀. Not auto-closed on archive. |
| Scene | `utilities/funcsScene.js` (1411 lines) | One data URL per character, with a "short encode" hack that truncates `daily`. **The cap is applied and NPC RPP is paid inside `generatePlayerXPField`, a render function.** `handleUndoExp` is commented out, so Undo never reverts the cap or the RPP. |
| Scene auto-close | `autoCloseScene` + `handlers/events/threadUpdate.js` | Production only. Skips owned channels. Re-archives after posting. |
| Table | `funcsTable.js` + `cmd_Table.js` | `awardTable` gathers RP and stops; there is no DM post. About 1000 lines of commented-out copy of the scene code. |
| RP identify | `utilities/roleplayUtils.js` | Half-extracted copy of the scene code. `SKIP`, `NPC`, `MIN_RP_THRESHOLD`, `MATCH_THRESHOLD`, `Debug`, `ERROR_CMD_CANCELED`, `constructLevelQuery` and `assignUnknownUser` are undefined, so **table awarding throws today**. |
| Exp math | `utilities/expUtils.js` | Caps, `calculateHybridRPMult`, `updateDailyExp`. |
| Cap store | `database/dailyExpSchema.js` | `{name,user,type,exp,cap,reset}`, a single cumulative number. Reset uses host-local `setHours(24)`. |
| Channels | `utilities/channelUtils.js` | Duel pairs come from config. **There is no `getPairedRPChannel` yet.** |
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
- The gold maths in `_calculateGold` (`goldPerLevel` table + pool split; used from D1b, see §8.4) and the team
  maths in `_calculateExp` (D4).
- Fixtures: `data/duelData.json`, `data/sceneData.json`, and `data/test/*` from the false starts.

---

## 4. Target architecture

```
utilities/awards/
  index.js          public surface: close(type, ctx), handleComponent(interaction), registerType(def)
  constants.js      structured constants (CAP, MULT, SHARE, RPP, ROUND, LEVEL, TIME, LIMIT, STAGE, TEXT, ISSUE)
  pipeline.js       stage runner: lock(s) → stages → trace → error harness → unlock (finally)
  errors.js         AwardError(code, {cause, cancel, userMessage}), wrap, describe
  report.js         report(ctx, err): one line to the user, full details + award.json to config.debug[type]
  record.js         Award/Participant factories, validate, clone, diff, effective(), migrate(schemaVersion)
  entry.js          reading one entry: placeFor (charged, pending or free), earnedMult, owed (pure; views, ledger and payouts use it)
  store.js          award.json attachment CRUD + pointer helpers
  issues.js         add/group/render issue codes (catalog in constants ISSUE)
  time.js           dayKey(ts) / nextReset(ts) at the host's local midnight (all timestamps ms)
  rules/
    caps.js         unitCap(type, level), split(earnedMult, usedToday, dayMultCap) → {appliedMult, overflowMult, ratio, rpp}
    exp.js          expFromMult(type, level, mult), multFromExp(...)
    mult.js         hybrid(len, days, MULT.<TYPE>): per-type RP mult settings
    gold.js         duel gold (purse split) and table gp/lp from mult
    reassign.js     NPC / Level-20 reassignment maths (all kinds at the target's level)
  ledger.js         apply / revert / preview / prune (per-character cap usage by close day)
  ledgerStore.js    Mongo reads and writes for the ledger (tests swap in an in-memory store)
  payout.js         RPP via unb-api: pay / reverse, idempotent; only production pays, DEV logs
  resetJob.js       daily ledger clean-up at local midnight and at start-up (handlers/timers/awardReset.js)
  confirm.js        player confirmation stage (skipped when auto or no interaction)
  prompts.js        the only player prompts: (duel) winner; unknown user and character pick from S1a
  delivery.js       which channels messages go to and who they may ping: the live bot, DEV and dry runs
  render.js         participant field, issues, DM embed(s), player summary, log post(s); paginated
  dmMessage.js      the DM approval message as a whole: render's pages plus the buttons; closing and every action build it here
  format.js         how single things are written: links, times, names, headings, mults
  shadow.js         compares the old flow's result with the pipeline's while a type is in shadow (removed in Za)
  layout.js         fitting text into embeds: clip, split lines into fields, paginate (pure)
  approval.js       DM actions: approve, reject, reopen, note, override, edit:<id>, assign (+ assignReset), calcs, undo, inspect, raw
  notes.js          the notes post, and the award's other messages: earlier pages, XP log posts (post, update, delete)
  ask.js            what the actions ask first: private menus and pop-ups (reject reason, note, override)
  edits.js          overrides: which amounts can change, typed amounts, recalculate (calculate + mult overrides on top)
  details.js        the two private views: Calcs breakdown and Inspect
  triggers.js       command / context menu / archive / table-close entry → sources (pairs) → close()
  participants/
    roleplay.js     shared identify for Scene/Table (fixed processRoleplayData + consolidateData)
  types/
    index.js        registry
    _echo.js        throwaway test type (1f)
    duel/  index.js · parse.js (moved Avrae parser) · calc.js · (later) teams.js
    scene.js
    table.js
database/
  rewardLedgerSchema.js   one record per character (mult used per recent close day); old days pruned at the reset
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
`pipeline, approval → dmMessage → render → entry, format`. Views never require `ledger.js` or `payout.js`.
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
  identify(ctx),          // raw → participants; prompts via prompts.js, or auto defaults (§10)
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
  travelChannel?(award),                  // scene, duel: id of the channel the Travel button leads to (S2c)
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
| `POST_DM` | pipeline | `status:'pending'`; DM embed + buttons, including Travel for scenes and duels (S2c) **with `award.json` in the same send**. The DM message id becomes the award id. Its text pings Helper and Staff (`<~&id>` instead of `<@&id>` in DEV and dry runs, so nobody is pinged). `ctx.dryRun` → ephemeral or debug channel |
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
  status: 'pending'|'applying'|'approved'|'reverting'|'rejected'|'void',   // applying/reverting = write-ahead (§9)
  loggedAt /* ms */, dayKey /* host-local day of loggedAt (session close) = the cap day */,
  closure: { mode: 'command'|'context'|'archive'|'tableClose', by /* uid|null */, at, involved /* bool */ },
  sources: [ { channel, start /* msg id */, end /* msg id */,
               roleplay /* duel: RP channel id */, rpStart /* duel: msg id in it */, transcript /* msg id, if posted */, truncated } ],  // >1 = paired (§12)
  meta: { /* rounds, tableId… */ },      // who won is each participant's `win`; a duel's matchup ("2 v 1") is worked out from the teams
  participants: [{
    user, char, aliases: [/* "RP as" names */], level,
    npc: false,             // no level / chose NPC
    skipped: false,         // a DM left this entry out: kept on the post, but no maths, pay or cap charge (D5c)
    parts: [{ name, rp }],  // scene/table: each RP name merged into this entry, with its own RP, so it can be un-merged (S2d)
    team /* number */, win, hp: { cur, max },    // duel only. All views show HP; Team and Defeated lists only above 1v1
    rp: { posts, length, days, dates /* distinct days posted, for merging RP on assign (§8.3) */ },
    mult, multOverride,     // earned mult (normalised earning); a DM can override it, recalculating every kind
    reassign: { to /* char|'rpp'|'keep' */, toLevel, mult /* mult that moved (§8.3) */, at, by, playerUsed /* one player choice per entry */,
                auto /* true = converted to RPP at the deadline; locked (§8.3) */ } | null,
    capWaiver: null,        // Staff let this entry past the daily cap: null | 'all' | extra mult (§8.2, D5f)
    cap: { prevMult, dayCap, appliedMult, waivedMult, overflowMult, ratio },   // written by ledger.apply (§8.2)
    reward: {
      xp:  { calc, override, applied },
      rpp: { calc /* NPC/L20-as-RPP */, overflow /* §8.2 */, override, paid },
      gp:  { calc, override, applied },   // duel, table (§8.4)
      lp:  { calc, override, applied },   // table (§8.4)
    },
  }],
  issues: [{ code, data }],          // text lives in constants ISSUE (§11)
  comments: [{ user, text, at, reject? /* a rejection's reason */, dm? /* only DMs see it */ }],
  messages: { dm: {channel,id}, pages: [{channel,id}], notes: [{channel,id}], log: [{channel,id,user?}], player: [{channel,id}] },
  history: [{ at, user, action, diff }],
}
```

Rules
- **Effective amount** = `override ?? calc` (`record.effective(p, kind)`). Ledger and payout read only this.
- `cap`, `applied`, `rpp.overflow` and `rpp.paid` are written **only** by `ledger.apply` / `payout.pay`, and
  cleared by `revert` / `reverse`. `applied = roundTo(effective × cap.ratio, roundStep(type, kind))` for xp, gp and lp alike (§8.2).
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
- Debugging: every `report()` embed in `config.debug[type]` attaches the current `award.json`.
- **No copies (§16.10):** `award.json` lives only on the DM message, and an action that works posts nothing to debug.
  Only error reports attach the award, because the failed state may never be saved.

## 7. Ledger: cap usage by close day, one record per character (§16.8)

Daily caps need "how much has this character earned on day D", so a small cap record stays in Mongo, one per
character. **The cap day is the day the session was closed** (`award.dayKey`, from `loggedAt`), not the day a DM
approves it (§16.8). Because approval can come days later, the record keeps usage for the last
`TIME.LEDGER_DAYS` (7) close days, and the daily reset prunes anything older. The award's `award.json` remains the
full, permanent record of what was earned and paid.

```js
// database/rewardLedgerSchema.js  (collection rewardLedger / rewardLedger_dev)
{ user, char, rev,                                       // rev goes up on every write (stale writes are refused)
  days: {                                                // keyed by close dayKey, at most TIME.LEDGER_DAYS entries
    '2026-12-10': { awards: [{ awardId, pid, ledger, appliedMult, waivedMult, prevMult, rppPaid, at }] },
  } }                                                    // pid = source participant key (user:char) in that award
// unique: { user, char }    char: null = the player's "unassigned" record, which holds pending NPC entries
// appliedMult: LEDGER.PENDING (-1) = a pending entry waiting for a choice (§8.3); never counted as usage
// waivedMult: earned past the cap by a Staff waiver (§8.2); never counted as usage either
```

- `apply(award, pids?)`: for each participant that is **charged** (below), load (or create) the target character's
  record and its `days[award.dayKey]` entry. The idempotency key is **(awardId, pid)**, not the award alone: if
  that contribution already exists, change nothing. Otherwise run `rules/caps.split` (§8.2) against
  that day's usage and push the contribution. `pids` limits the call to some participants (used by a
  post-approval assign, §8.3). If the contribution exists but doesn't match the entry's current choice, it
  refuses (`LEDGER_MISMATCH`): the caller forgot to revert first.
- **Usage is never stored.** `usedOn(day, type)` adds up the contributions, so there is no running total to
  drift or to repair.
- **Simultaneous approvals.** Each award has its own lock, so two awards can write one character's record at once.
  A write succeeds only if `rev` is unchanged since the read; otherwise it re-reads and tries again
  (`LEDGER.RETRIES`, then `LEDGER_BUSY`).
- **Who is charged:** every participant with a character and a level, *except* pending entries: NPC and (scene/
  table) Level 20 entries with no choice yet (§8.3). A pending entry is charged when the choice is made, on the
  award's close day: **Keep** charges the Level 20 character itself, an assign charges the target's record. A later
  re-pick moves the charge: the current contribution is reverted and the new one is charged. "Take RPP" charges
  no cap.
- **Pending entries are recorded, not charged (§16.20).** On approval, `apply` writes a pending contribution for
  each undecided entry, `appliedMult: LEDGER.PENDING` (-1): on the Level 20 character's own record, or for an NPC
  on the player's `char: null` record, under the award's close day. A choice is the usual revert → apply: `revert`
  removes the pending contribution (same (awardId, pid) key) and `apply` writes the real one. Undo removes pending
  contributions with everything else.
  - **`-1` must never reach the maths.** Code uses `LEDGER.PENDING` and `isPending(c)`, never a bare `-1`, and
    every usage total goes through `usedOn`, which skips pending contributions. The schema sets `min: -1`.
- `revert(award, pids?)`: remove the matching contributions from that day, whichever of the player's characters
  they are on. Exact, with no guessing. It refuses (`LEDGER_PAID`) while `rppPaid` is set, because the marker would
  be lost: always `payout.reverse` first.
- `preview(award)`: the same maths, read-only, for the `PREVIEW` stage and the Calcs view.
- **Daily reset:** at `time.nextReset()` (the host's local midnight, §16.7) a job removes `days` entries older than
  `TIME.LEDGER_DAYS` and deletes records left empty (`ledger.prune`, which also returns the `overdue` pending
  entries of every expired day). `apply` also prunes on read, so a missed job does no harm.
  - **Auto RPP first (§16.20).** Before removing a day, the job converts every pending contribution on it: it
    fetches the award by `awardId` from the DM approval channel (`config.chan.dmPing`; every approval message lives
    there) and runs the `assign` action as a **system** Take RPP (`reassign.auto = true`; it doesn't use the
    player's turn). Same lock, write-ahead and idempotent payout as any assign. Then the day is removed.
  - **Prune-on-read never drops a day that still holds a pending contribution.** Only the job converts and then
    prunes, so a missed job converts late but never loses an entry. If the bot was down at midnight, the job runs
    at start-up as well as at the next reset.
- **Older than the window:** approving or undoing an award whose close day has already been pruned finds no usage
  for that day. Approve then treats the day as unused, and undo has nothing to remove; both add `LEDGER.WINDOW`
  for the DM. RPP is still paid or reversed from `award.json`. Pending entries on such an award are past their
  deadline, so approval converts them to RPP immediately (`reassign.auto`).
- Undo is exact for the award being undone. Awards approved after it keep the split they got at the time.
- **Payouts** (`payout.js`): pays `effective(rpp.calc) + rpp.overflow` through unb-api. Immediately after each
  successful call it sets `rppPaid` on that participant's ledger contribution (Mongo), *then* `rpp.paid` in
  `award.json`. Before paying it checks both, so a retry after a crash never pays twice. `reverse` pays the
  negative and clears both. Take-RPP payouts with no cap contribution get a zero-mult contribution so they have a
  `rppPaid` marker too. DEV is a dry run that logs instead of sending. One gap remains: a crash in the instant
  between the unb-api call and its marker, or a lost reply to a payment that did go through, can't be detected, and the
  retry would pay again.
- **Write-ahead:** approve first saves `award.json` with `status:'applying'`, undo with `status:'reverting'`, before
  any side effect. If an action finds the award in one of those states (a crash mid-action), it resumes the same
  action; every step is idempotent, so resuming is safe.
- **Gold and loot** (`gp`, `lp`) are *logged* kinds: the bot does not pay them. Players record them with
  `!coins <#>` / `!loot <#>` (log footer). They need no ledger fields of their own: the shared mult cap (§8.2)
  scales them with exp.
- Cutover can happen at any time. The ledger starts empty, so on the switch-on day a character can use that type's cap a
  second time (§16.31). The pipeline never reads `dailyExp`. The reset stays at the host's local midnight, as today.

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

Inside `ledger.apply`, for each participant (`rules/caps.split`):

```
earned       = reassign.mult ?? effectiveMult(p)        // the mult that moved, else multOverride ?? mult
remaining    = max(0, DAY_MULT − usedOn(day, type))
appliedMult  = min(earned, remaining)
waivedMult   = min(earned − appliedMult, capWaiver)     // 0 without a waiver; 'all' = no limit (D5f)
overflowMult = earned − appliedMult − waivedMult
ratio        = earned > 0 ? (appliedMult + waivedMult) / earned : 1
applied[k]   = roundTo(effective(p, k) × ratio, roundStep(type, k))   // k = xp, gp, lp: one cap for all three kinds
rpp.overflow = roundTo(RPP.PER_MULT × overflowMult, ROUND.RPP)   // RPP.PER_MULT = 1000
```

Rounding is per kind (`ROUND = { XP: 10, RPP: 10, GP: 1, LP: 1, DUEL: { XP: 1 } }`), matching today's
`mround(…, 10)` for scene and table exp. A type group overrides one kind for that type: **duel exp rounds to whole
exp, not 10**, so today's exact parity values (563, 187, …) are paid unchanged (§16.21). `rules/caps.roundStep(type,
kind)` picks the step. `LP` may change with §16.19.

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
- **Cap waiver (§16.23, stage D5f).** Staff can let one entry of one award earn past the cap, fully or by a set amount
  of mult. Only the excess is waived: the part that fits uses up the day as usual, and `waivedMult` is stored apart from
  `appliedMult`, so `usedOn` never counts it and the player's other sessions that day come out the same as without the
  waiver. Example: a level 10 scene worth 2 mult with 0.5 left gives 600 xp + 1500 RPP normally, 2400 xp and no RPP with
  `'all'`, and 1800 xp + 500 RPP with a waiver of 1.
- Issue `AWARD.CAPPED` (info) whenever `overflowMult > 0`.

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
  - The choice is stored as `reassign.to`: a character name, `'rpp'`, or `'keep'` (Level 20 only).
- A **👥 Assign** button appears for reassignable entries: on the DM message while pending (DMs only), and on the
  xpLog post after approval (`<cmd>.assign:<pointer>`; the owning player or a DM). For Level 20 entries its menu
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
- **Before approval**, a DM's assign just edits the pending award (re-`calculate`).
- **After approval (§16.15):** an assign takes effect **immediately**, with no DM confirmation. Under the
  DM-message mutex: `payout.reverse(award, [pid])` → `ledger.revert(award, [pid])` (removes whatever the entry is currently charged to, if
  anything: the L20 character itself after Keep, or an earlier target) → `ledger.apply(award, [pid])` against the new target, **on the award's
  close day** → `payout.pay(award, [pid])` (Take RPP, overflow) → rewrite
  `award.json` and the log post. The change is recorded in `history` and shown on the DM message
  with issue `AWARD.PLAYER_ASSIGNED` (info), so staff can see it.
- **Players get one choice per entry.** Any player choice (Assign, Take RPP, or Keep for Level 20) sets
  `reassign.playerUsed = true`; after that the Assign
  button refuses that player for that entry ("Already reassigned; ask staff to reset it"). **Staff** (DM roles) are
  not limited: they can assign at any time, which doesn't use up the player's turn, and can **Reset assign**
  (`assignReset`) to clear `playerUsed` so the player can choose again after a mistake.
- Undoing the award reverts any assignment made after approval; the chosen target is kept in `award.json`, so
  re-approving applies it again. `playerUsed` is kept as well.
- **Choice deadline → automatic RPP (§16.20).** A pending entry on an **approved** award can be decided until its
  close day leaves the ledger window: the host-local midnight that starts close day + `TIME.LEDGER_DAYS`
  (`time.choiceDeadline(dayKey)`). Unapproved awards never convert: they have no ledger contributions.
  - **At the deadline** the daily reset converts the entry to **Take RPP** (§7): `reassign = { to: 'rpp', auto:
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
2. Runs `store.read` and checks `status` (`applying` / `reverting` → resume that action, §7).
3. Acts on the in-memory award. While it runs, the lock refuses other clicks.
4. For approve and undo: `store.write` with `status:'applying'` / `'reverting'` (write-ahead), leaving only that action's own
   button, still enabled so it can resume after a restart.
5. Applies side effects in the order ledger → payout → posts, each idempotent.
6. Runs `store.write` with the final state.
7. On error, runs `report()` and tells the DM privately. Without a write-ahead nothing was saved, so the message is
   unchanged. After one, the progress so far is saved, the award stays in `applying` / `reverting`, and clicking again
   resumes it.

**Pending-only edits:** `override`, `cap`, `edit:<id>`, `raw` and DM `assign` work only while `status:'pending'`. To change
an approved award, Undo first. The one exception is `assign` of an NPC or Level 20 entry after approval (§8.3): a
player's one assign per entry, or a staff assign, which applies immediately.

| Action | Effect |
|---|---|
| `approve` | Disabled while any `block` issue exists. `ledger.apply` (mult cap → xp, gp, lp applied + overflow rpp) → `payout.pay` (RPP only) → log post(s) to xpLog (combined, or per player with more than one source; §12), whose text pings every player who got a reward or has an NPC or Level 20 entry waiting for a choice (`<~id>` in DEV; no ping on a rejection or a later edit) → Approval field with a link to the log post + Undo → react ✅ on each source start → `status:'approved'` |
| `reject` | Reason menu (Explain → modal / None / Silent / Cancel) → optional log post, linked from the DM message → `status:'rejected'`. The rejected message keeps a **Reopen** button |
| `reopen` | DM only, on a rejected award (§16.17). Re-`calculate` (existing overrides and edits are kept) → clear the result field and reject reason → delete the reject log post, if any → `status:'pending'` with all buttons back. The RP isn't re-gathered (the scene break is already posted); the DM fixes the award with `override` / `edit` / `assign` and approves |
| `note` | Comment modal → `comments` (max 850 characters), shown in the **notes post** and the log embeds. The notes post is one message (paginated) below the DM message, linking to it and back; the DM message shows only the number of notes, so it can't grow. Also works after approval or rejection: posts already there are edited. Once there are notes, the button offers a new one, or an existing one to change or remove: your own, or for a Builder or Moderator removing anyone's (D5d, §16.32) |
| `override` | Pick a participant → modal for `mult` (not in duels, §16.29) or a single kind → `multOverride` / `reward[kind].override` (shown as "Manual override"; an empty amount removes it; "Clear all" removes every one, and "Reverse a change" puts back what an amount was before its latest override, D5d, §16.33). A reason is required, and is kept in the notes post, which only DMs see. An undecided NPC / Level 20 offers only `mult` |
| `cap` | **`config.role.Staff` only**, checked on the click; anyone else is refused privately. Pick a participant → Normal / Allow all / Allow some (modal: extra mult) → `capWaiver` (§8.2). A reason is required and goes in the notes post. Offered only for entries that are charged to a cap |
| `edit:<id>` | Type edits: duel `outcome` (pick the winning side; a note is required), duel `teams` (D4), scene/table `reassign` (another of the player's characters, NPC or Skip; picking a character already in the award merges the entries, and a merged RP name can be moved out again; replaces `handleEdit`, §16.25), every type `skip` (leave an entry out, or bring it back; D5c) → re-`calculate`. The old 👑 💀 ⏸️ 🔀 preset buttons are not ported (§16.16) |
| `assign` | NPC/L20 reassignment for scenes and tables (§8.3). Before approval: a DM edit. After approval: applied immediately, from the log post; the owning player can do it once per entry, staff any number of times |
| `assignReset` | Staff only: clears an entry's `playerUsed` so the player can reassign again (§8.3) |
| `calcs` | Ephemeral message with each character's steps: the type's own (`def.steps`, worked out on the click, §16.30), exp from mult (not duels), DM changes, daily cap in exp and overflow RPP (projected while pending); takes no lock |
| `undo` | `payout.reverse` → `ledger.revert` → delete log post(s) → remove reactions → `status:'pending'` → re-render |
| `inspect` | Ephemeral summary of history and closure; takes no lock. Approve and Undo show only who and when, not every value they changed. The full data is the `award.json` attachment |
| `raw` (Builder) | Edit one participant's JSON in a modal (4000-character limit), or add a new one; then re-`calculate` and `record.validate` (D5c) |

Every action appends `{at, user, action, diff}` to `history` (`record.diff`). Nothing is posted to
`config.debug[type]` unless something goes wrong; then `report()` posts the error, who clicked, a link to the DM message
and the award as it was at that moment (§16.10).

## 10. Archive auto-close (R2)

- `threadUpdate`: when a thread is archived and is a duel mechanics thread, an exp-eligible RP thread or a table RP
  thread, call `Awards.close(type, { channel, auto:true, closure:{mode:'archive', by:null} })`. Keep the "last
  message is from a user or Tupper" check, and the owned-channel skip (`_shouldSkipAutoClose`) for scenes.
  **Duels are new here.** Drop the `config.PRODUCTION`-only gate in favour of the per-type feature flag (§14).
- With `ctx.auto` set, nobody is prompted. Every interactive step uses its default:

| Decision | Interactive | Auto default |
|---|---|---|
| Unknown proxy user | @ping prompt | skip + `PART.UNKNOWN_USER` |
| Character match < `LIMIT.MATCH.OK` (0.9) | select menu | best match if ≥ `LIMIT.MATCH.MIN` + `PART.LOW_MATCH`; else NPC if Tupper, else skip |
| Duel outcome | winner prompt | auto-detect by HP. If unclear: every `win` stays null + `DUEL.OUTCOME_UNRESOLVED` (**block**: the DM sets it with `edit:outcome`) |
| Duel teams (D4) | team editor | group by user + `DUEL.USER_GROUP` |
| Insufficient RP | blocks the command | warning only; the DM decides |
| Table character | `!vsheet` | vsheet character, else best match + `PART.NO_VSHEET` |
| Player confirmation | 👍/👎 | skipped + `CLOSE.AUTO` |

- Players get the "pending review" summary with an "auto-closed" footer. Sending a message unarchives the thread,
  so `CLOSE` re-archives it (and re-locks tables) afterwards.
- The DM embed shows `⚠️ Auto-closed (thread archived) — players did not confirm` at the top.

## 11. Issues (R5)

Issues are `{code, data}` on the award. `constants.ISSUE.<GROUP>.<NAME>` = `{ name, severity: 'info'|'warn'|'block',
audience: 'dm'|'all', render(data), help, perChar }`. General issues are grouped by code into fields: errors and warnings above the participants, info notes below them.
Issues about one character (`perChar`, data has `{user, char}`) are shown inside that character's field instead. The
embed turns orange when any warning exists, wherever it is shown. `block` disables Approve.

### 11.1 Closure attribution (every type)

`closure.by` is the invoking user (null for archive). `closure.involved` is true when `by` is among the
participants, or is the table DM for tables.

### 11.2 Catalog

| Code | Types | Sev | Meaning |
|---|---|---|---|
| CLOSE.AUTO | all | warn | Closed because the thread was archived; no player confirmation |
| CLOSE.UNINVOLVED | all | warn | Closed by `<@user>`, who did not take part |
| CLOSE.FORCED | all | info | Closed from a context-menu message range (RP checks relaxed) |
| SOURCE.PAIR_MISSING | scene/table | warn | A paired channel couldn't be resolved or read |
| SOURCE.SPLIT | scene/table | info | Combined from N paired channels; rewards posted per player |
| SOURCE.TRUNCATED | all | warn | Hit the message fetch limit; RP may be incomplete |
| SOURCE.LONG_SPAN | scene/table | info | Spans more than `LIMIT.SPAN_DAYS` days |
| SOURCE.ACTIVE_INIT | duel | warn | Initiative still pinned / active |
| PART.UNKNOWN_USER | scene/table | warn | Proxy with no identifiable player (skipped) |
| PART.NO_LEVEL | all | warn | Character not `!setup` (treated as NPC) |
| PART.LOW_MATCH | scene/table | warn | Auto-matched below the match threshold |
| PART.SOLO | scene/table | info | Only one player took part |
| PART.MULTI_CHAR | table | warn | Player RP'd as more than one PC (only one earns) |
| PART.NO_VSHEET | table | warn | Player never ran `!vsheet` in the OOC thread |
| RP.INSUFFICIENT | all | warn | Below the minimum posts or length (blocks the command when interactive, warning on auto/force) |
| AWARD.CAPPED | all | info | Daily mult cap reached; exp, gold and loot scaled down, overflow converted to RPP |
| AWARD.PENDING_NPC | scene/table | info | NPC award awaiting assignment |
| AWARD.PENDING_L20 | scene/table | info | Level 20 award awaiting the player's choice: keep, assign or take RPP |
| AWARD.AUTO_RPP | scene/table | info | No choice was made by the deadline; the NPC / Level 20 entry was converted to RPP and is locked |
| AWARD.PLAYER_ASSIGNED | scene/table | info | A player reassigned an entry after approval (applied; staff can reset to allow another try) |
| AWARD.NO_REWARD_TABLE | duel/table | warn | No gold/loot value defined for a character's level |
| DUEL.* | duel | mixed | Ported from the false start: `USER_GROUP`, `MANUAL_GROUP`, `INVALID_OUTCOME`, `INVALID_CHARS` (the rest weren't needed, see D1b) |
| DUEL.OUTCOME_UNRESOLVED | duel | block | No winner could be determined; the DM must set the outcome |
| CHAN.OWNED | scene | info | Personal channel (auto-close skipped; manual close allowed) |
| LEDGER.WINDOW | all | warn | Close day is older than `TIME.LEDGER_DAYS`: its cap usage was pruned, so the cap couldn't be checked or undone exactly; RPP is still paid/reversed |

## 12. Paired channels and split scenes (R6)

- **Contract:** `ChanUtils.getPairedRPChannel(channel) → Promise<Channel[]>`. It excludes `channel`, returns `[]`
  when unpaired, and accepts a channel or a thread. Until the real one lands, **stage 0a ships a stub that returns
  `[]`**, so the pipeline is pair-ready and unchanged in behaviour.
- `SOURCES` stage: `[channel, ...pairs]`, deduplicated. Pairs that fail to resolve, or that the bot can't read, add
  `SOURCE.PAIR_MISSING` without failing the close. Each pair must pass the same `resolveSource` eligibility.
- **One award per session:** RP from every source is gathered and identified together. Characters are merged
  across sources (`consolidateData`), so each character gets one cap application and one DM approval.
- Locks cover every source id. A second `/scene` in the partner channel gets "already processing".
- `POST_PLAYER` and `CLOSE` run **per source**: summary + scene break in each channel. For an archive trigger
  on one channel of a pair, the others are closed in the same run (§16.5).
- **Split (`sources.length > 1`):** on approve, the XP log posts **one message per player** (their characters,
  xp, RPP and pending assigns, each with a pointer) instead of one combined post. `messages.log` holds every id,
  so undo deletes them all.
- Tables: `sources` = the table's RP thread + any pairs. The OOC thread is used only for `!vsheet` lookup.

## 13. Constants (structured, per the project convention)

```js
// utilities/awards/constants.js
const CAP   = { DUEL:  { EXP: [/* by level */], GP: [/* goldPerLevel */], DAY_MULT: 1 },
                SCENE: { EXP: [...], DAY_MULT: 3 },
                TABLE: { EXP: [...], GP: [/* TBD §16.11 */], LP: [/* TBD §16.11 */], DAY_MULT: 1 } };
const MULT  = { SCENE: { /* today's calculateHybridRPMult numbers */ },
                TABLE: { /* own copy, tuned independently (§16.1) */ } };
const SHARE = { VICTOR: 0.75, PARTIAL: 0.5, DEFEAT: 0.25 };                 // duel gold (D1b) + team xp (D4)
const RPP   = { PER_MULT: 1000 };
const ROUND = { XP: 10, RPP: 10, GP: 1, LP: 1, DUEL: { XP: 1 } };             // per-kind rounding; DUEL overrides (§8.2)
const LEVEL = { MAX: 20, MIN_TARGET: 3, MAX_TARGET: 20, NPC: 0, SKIP: -1 };
const ASSIGN = { KEEP: 'keep', RPP: 'rpp' };                                   // special reassign.to values (§8.3)
const LEDGER = { PENDING: -1, RETRIES: 5 };                                   // pending appliedMult; write retries (§7)
const RP    = { MIN: { CHARS: 750, POSTS: 3, SCENE_CHARS: 100 } };
const LIMIT = { FIELD: 1024, EMBED: 6000, CUSTOM_ID: 100, MATCH: { OK: 0.9, MIN: 0.15 }, SPAN_DAYS: 14 };
const TIME  = { ZONE: 'local', LEDGER_DAYS: 7, PROMPT: 30_000 };           // reset at host-local midnight (§16.7)
const STAGE = { RESOLVE: 'Verifying channels…', SOURCES: 'Finding paired channels…', /* … */ };
const TEXT  = { ERROR: {…}, INSTRUCT: { CONFIRM, REFRESH, PENDING: (url) => …, AUTO_CLOSED, LOG_FOOTER: {…},
                                        CHOICE_DEADLINE: (ms) => … } };
const ISSUE = { CLOSE: { AUTO: {…}, UNINVOLVED: {…} }, PART: {…}, AWARD: {…}, DUEL: {…}, … };
```

DEV overrides (for example `RP.MIN.CHARS = 0`) come from config, not from ternaries spread through the code.

## 14. Stages

Each **stage** (`1a`, `1b`, …) is one PR into `_dev_approvalUtils`, reviewed on its own, and leaves the bot working.
§14.2 has the order they are built in and when they reach `main`, and the sections after §14.4 describe them in that same order.
A stage's name is its merge point plus a letter, in build order: D1a, D1b, D1c, D2a, … The finished stages (0a–2b) keep their
first names. Commits and notes from before 2026-12-12 use older names for the rest; §18 has the list.

The feature flag `config.FEATURES.AWARDS = { DUEL, SCENE, TABLE }` takes `off | shadow | on` (added in D1c). In **shadow**, the old flow runs and the pipeline builds the same award
with `dryRun`, then posts a diff of amounts to `config.debug[type]`.

- **Shadow compares pre-cap amounts.** In shadow the old flow writes `dailyExp` and `rewardLedger` stays empty, so
  capped amounts can't match. The diff compares `calc` (before caps) and leaves out amounts after the cap.
- **Shadow only watches.** It asks nobody anything, posts only to the debug channel and writes nothing to the database. It takes
  the winner the old flow settled on, and compares what is calculated at closing, before any DM changes. Duel gold has no
  old amount to compare with, so it is shown for information.
- **No cap usage is carried over.** When a type switches to `on`, what `dailyExp` counted that day is ignored (§16.31).

### 14.1 PR size rules

- **One concern per PR.** A refactor that moves code doesn't also change behaviour, and a behaviour change doesn't
  also move code.
- **Target ≤ ~400 changed lines** (excluding pure deletions, moved-unchanged code, fixtures and test data) and
  **≤ ~6 non-test files**. If a stage grows past that, split it before review, not after.
- **New-file PRs** (such as 1a–1f) add files nobody calls yet, so they can't break anything. They still need tests.
- **Deletion PRs** are separate from the PR that replaces the code, and land only after the new path has run
  `on` in production (normally one week).
- Each stage lists *Files*, *Depends on* and *Done when*. Stages marked ∥ can be developed in parallel once
  their dependencies have merged.

### 14.2 Order and merge points

Duels first, then scenes, then tables (§16.27). Stage names follow the build order, and so do the
stage descriptions after §14.4.

**Code reaches `main` only when the live bot is about to use it.** Each stage is still one small PR, but it goes into
`_dev_approvalUtils`. That branch is merged to `main` only at the merge points below. Each one leaves the bot with
something that works, and work can stop after any of them.

| Merge point | What the live bot gains | Stages, in order | Ready to merge when |
|---|---|---|---|
| **D1 — Duels in shadow** | Each duel is also worked out by the pipeline, and differences go to the debug channel. Players and DMs see no change | D1a, D1b, D1c | In DEV, a real 1v1 runs from `/duel` to approve → undo → approve with the flag `on`, and shadow shows no exp differences |
| **D2 — Duels live** | 1v1 duels with gold, RPP past the daily cap, notes, overrides, Calcs, Undo and Reopen | D2a, D2b, D2c, then D2d (the flag, as its own PR) | A shadow week without unexplained exp differences, and the way back (§14.4) rehearsed in DEV |
| **D3 — Old duel code gone** | Nothing new; less code | D3a | A week `on` without needing the way back |
| **D4 — Group duels** | Teams, several winners, partial victory | D4a, D4b, D4c, D4d | The 2 v 1 and 1 v 1 v 1 fixtures pass, and a group duel runs in DEV |
| **D5 — Duel extras** | Auto-close on archive, Skip and Raw, better notes, the cap waiver | D5a, D5b, D5c, D5d, D5e, D5f | Each stage's own *Done when* |
| **S1 — Scenes in shadow** | As D1, for scenes | S0a, S0b, S1a, S1b | In DEV, shadow shows only the intended differences |
| **S2 — Scenes live** | Scenes on the pipeline, including archive auto-close and NPC / Level 20 choices | S2a, S2b, S2c, S2d, S2e, S2f, S2g, then S2h (the flag) | A shadow week, and the way back rehearsed for scenes |
| **S3 — Old scene code gone** | Nothing new; less code | S3a | A week `on` |
| **S4 — Paired channels** | One scene across several channels | S4a, S4b, S4c, S4d | A split scene goes through approve → undo in DEV |
| **T1 — Tables in shadow** | Table awards posted to the debug channel only | T1a | A closed DEV table posts its award |
| **T2 — Tables live** | Tables with exp, gold, loot and RPP | T2a, T2b (blocked on §16.11), T2c | The fixtures pass, and closing and archiving both work in DEV |
| **T3 — Old table code gone** | Nothing new; less code | T3a | A week `on` |
| **Z — Cleanup** | No flags, no old cap store | Za, Zb, Zc, Zd, Ze | Every type has been `on` for a week |

- **D4 and D5 can wait.** Scenes need only D5c (Skip) from them. If S1 starts before D5, D5c is built in S2 but keeps its name.
- **S2g must land before S2h.** The bot already closes scenes when a thread is archived. Switched on without S2g, scenes
  closed that way would still go through the old flow and the old cap store.
- **Do only the current merge point's stages.** An idea for a later one is added to its stage here, not built early. For
  shared code, the only question about scenes and tables is whether a choice would block them.

#### Merging to `main`

1. Merge `main` into `_dev_approvalUtils`, and run the smoke check and all tests.
2. Branch off it for the merge, and remove what the live bot doesn't use, in one commit:
   - test tools: `testcmd_StoreSpike.js`, `testcmd_AwardPreview.js` with its test, the `testcmd_Demo.js` changes with
     `data/duelData.json` and `data/sceneData.json` (only the demo uses them), and Copy if it was built
   - before S1: the `roleplayUtils.js` changes from 0a, which only the table Rewards button uses
3. Run the smoke check and the tests again, then open the PR. Production starts with `node bot.js`, which skips the smoke
   check, so run it by hand before publishing too.
4. Review the edits to existing files most closely, because that is where the live bot can break. For D1 those are
   `funcsDuel.js`, `cmd_EndDuel.js`, `interactionCreate.js`, both configs, `package.json`, and the new
   `awardReset.js` timer, which runs in production as soon as it is merged.
5. Squash the PR into `main`, then merge `main` back into `_dev_approvalUtils` straight away. Squashed, the removals don't come
   along, so the tools are still there for the next merge point. After a normal merge commit, revert the removal commit instead.

**What stays although duels don't use it:** `rules/reassign.js`, `rules/mult.js`, the pending-choice branches in
`ledger.js` and `render.js`, and the `_echo` type. The shared code and its tests run through them, so removing them
would mean changing tested code just before a merge and changing it back for scenes. They can't run for a duel.

### 14.3 Dependencies

```
D1a → D1b → D1c                          (D1a needs 2b)
D2a ∥ D2b → D2c → D2d(on) → D3a(delete)  (D2a after 1f; D2c needs D1c + D2b; D2d needs 2a-2 + D2a + D2c)
D4a ∥ D4b ∥ D4c, D4d after D4b           (after D2d)
D5a → D5b                                (D5a after D1c; D5b also needs D2c)
D5c                                      (after D2b)
D5d                                      (any time after 2b)
D5e → D5f                                (D5e after 2b)
S0a → S1a → S1b                          (after the duel stages that S1 waits for, §14.2; S1b also needs S0b)
S2a → S2b                                (S2b also needs 2a-2)
S2c                                      (after S1b)
S2d                                      (after S1b; needs S2a + D5c)
S2e → S2f → S2g                          (S2e after S1b)
S2h(on) → S3a(delete)                    (S2h needs S2a–S2g)
S4a → S4b → S4c → S4d                    (after S2h)
T1a → T2b → T2c → T3a(delete)            (T1a after S1a; T2b needs decision §16.11; T2c after S2b + S2g)
T2a                                      (after D5e)
Za ∥ Zb ∥ Zc ∥ Zd → Ze                   (after the relevant deletes; Ze is planning only)
```

### 14.4 The way back

How to return a type to its old flow after D2d or S2h, for as long as the old code is still there (until D3 or S3).

- **Switch:** set the flag to `off` and restart. New sessions use the old flow from then on.
- **Awards already posted by the pipeline keep working.** A click is sent by what is on the message, not by the flag: with
  an `award.json` it goes to the pipeline, without one to the old handler. Both use the same `duel.` and `scene.` prefixes.
- **Cap usage isn't copied, in either direction** (§16.31). On a day the flag is switched, the worst case is that a character can
  use that type's daily cap a second time. Switching just after the daily reset avoids it.
- **Rehearse it in DEV before D2d and S2h:** switch off with one award pending and one approved, close a new session on the
  old flow, then approve and undo the two awards.

### Finished stages

Built, merged into `_dev_approvalUtils`, and tested. Kept for reference.

- **0a — Fix the broken RP identify + pair stub.** Define or import `SKIP`, `NPC`, `MIN_RP_THRESHOLD`,
  `MATCH_THRESHOLD`, `Debug`, `ERROR_CMD_CANCELED` in `roleplayUtils.js`; import `constructLevelQuery` /
  `assignUnknownUser` or move them in. Add `ChanUtils.getPairedRPChannel` returning `[]`.
  *Files:* `roleplayUtils.js`, `channelUtils.js`. *Done when:* smoke is green and the table Rewards button no longer
  throws on `processRoleplayData`.
- **0b — Fixtures + golden tests.** Copy the false-start test data into `data/tests/`. Write `node --test` golden
  tests for the *current* `calculateExp` (duel 1v1), `assignExperience` (scene mult) and `calculateHybridRPMult`.
  *Files:* `data/tests/*`, `test/golden/*.test.js`. *Done when:* the tests pass on Replit.
- **1a — Store spike + store.** First, a spike in DEV (one `message.edit({attachments:[], files:[…]})` swaps
  `award.json` cleanly; fetching a freshly fetched URL works after a restart; `interaction.editReply` behaves the
  same). Then `store.js` (create/read/update/delete, pointer helpers; no legacy reader, §16.6).
  *Files:* `store.js`, `test/awards/store.test.js` (stub message). *Done when:* the spike notes are recorded in the PR
  and the round-trip test passes.
- **1b — Data model.** `constants.js` (CAP, MULT, SHARE, RPP, ROUND, LEVEL, LIMIT, TIME, STAGE; ISSUE/TEXT skeletons),
  `record.js` (factories, `validate`, `effective`, `clone`, `diff`, `migrate`), `time.js` (`dayKey`, `nextReset`),
  `errors.js`. *Done when:* tests cover `effective/validate/migrate` and `dayKey` across the local-midnight boundary (with
  `TZ` set in the test so it doesn't depend on the machine running it).
- **1c — Rules ∥.** `rules/caps.js` (+ `rules/round.js`, shared rounding) (mult cap `split` → applied mult, overflow mult, ratio), `rules/exp.js`,
  `rules/mult.js` (`hybrid` with `MULT.SCENE` / `MULT.TABLE` parameters), `rules/reassign.js` (all kinds at the
  target's level), plus duel gold maths (`rules/gold.js`, ported from `_calculateGold`). Pure functions only.
  *Done when:* unit tests cover every cap table lookup, mult↔exp round-trips, the cap scaling xp/gp/lp by the same
  ratio, overflow→RPP at and past the cap, reassign recalculation and the RP-merge difference maths (matching
  today's `handleNPC` on a fixture), `hybrid` matching today's `calculateHybridRPMult`, and gold for a 1v1 win
  and loss at several level gaps.
- **1d — Ledger + payout ∥.** `database/rewardLedgerSchema.js` (one record per character), `ledgerStore.js` (Mongo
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
- **1e — Issues + render ∥.** `issues.js` (full catalog text from §11.2), `render.js` (participant field, issue
  fields, DM embed, player summary, log post; pagination), `layout.js`. *Done when:* snapshot tests render the fixtures,
  including an orange embed with warnings and a paginated large scene.
- **1f — Pipeline runner + `_echo`.** `pipeline.js` (stages, locks in `try/finally`, trace, `report()`, DEV
  stepping), `confirm.js`, `report.js`, `types/index.js`, `types/_echo.js`, and a DEV-only test command
  (`/awardecho`). `prompts.js` moved to S1a with the scene code it depends on. *Done when:* `_echo` runs end to end in DEV with `dryRun` and posts a readable
  trace.
- **2a-1 — Lifecycle core.** `approval.js` with `approve`, `reject` (reason menu), `reopen` (§16.17), `undo`; `index.js`
  with `handleComponent(type, interaction)` routing (pointers included); the buttons (`render.dmComponents`);
  full error reports in debug, and nothing there when an action works (§16.10). Payouts still use the dry-run payer. A dry run outside DEV gets no
  buttons. Old pending messages are cleared by DMs before
  each cutover (§16.6), so no legacy code is needed. *Done when:* with `_echo`, approve → undo → approve
  gives the same ledger totals, payouts and final `award.json` (apart from history and log post ids); a double click does nothing;
  a restart between clicks still works; an award left in `applying` resumes on the next click without paying
  twice; an action that doesn't fit the status is refused; reject → reopen → approve works and leaves no reject post.
- **2a-2 — Real payouts + daily reset job.** The unb-api payer in `payout.js` (DEV keeps the dry run) and the
  local-midnight prune job (`resetJob.js`, started by `handlers/timers/awardReset.js`, also run at start-up). Needed by S2b and D2d. *Done when:* the payer is
  tested against a stubbed client, DEV can never reach the real one, and the job prunes at the next local midnight.
- **2b — Annotation actions ∥.** `note`, `override` (mult or one kind), `calcs`, `inspect`, with diffs in
  `history`. *Done when:* a mult override recalculates every kind, a kind override changes only that kind,
  both show as "Manual override", and both are undone cleanly.

### D1 — Duels in shadow (current)

- **D1a — Move the parser (no behaviour change).** Move `getDuelData` / `parseInitiative` / `parseDuel` /
  transcript generation unchanged into `types/duel/parse.js`; `funcsDuel.js` re-exports them so the old flow
  still works. *Files:* `types/duel/parse.js`, `funcsDuel.js`. *Done when:* the old `/duel` works unchanged and
  parser tests pass on a made-up message log (`data/tests/duelMessages.json`; the older fixtures hold only finished results).
  `generateTranscriptFromLog` and `undoApproval` were removed before D1 was merged: nothing showed their buttons.
- **D1b — Duel type definition.** `types/duel/index.js` + `calc.js`: `resolveSource`, `gather`, `identify`,
  `validate` (DUEL.* issues), `outcome` (HP rule + winner prompt), `calculate` (today's `getDuelExp` +
  `rules/gold.js`), `closeSource`, `reassignable: () => false` (§16.3). Not wired to any command. *Done when:* a pipeline test on the duel fixtures
  produces the expected award.
  - The winner question is the first one in `awards/prompts.js`; S1a adds the scene ones there.
    It is a select box, so D4 can list every character or team and allow more than one winner.
  - Problems players can fix (active initiative, no or too little RP) stop a normal close and become warnings on a forced or automatic
    one. Anything but two characters with a player each is always refused until D4.
  - Issues added: `DUEL.INVALID_OUTCOME` (a player picked the winner) and `DUEL.INVALID_CHARS` (combatants left out). Of the false
    start's other codes, `USER_GROUP` and `MANUAL_GROUP` come with D4; the rest are covered by these, by the refusals or by `DUEL.OUTCOME_UNRESOLVED`.
- **D1c — Feature flag + shadow mode.** Add `config.FEATURES.AWARDS` to both configs and smoke; add the generic
  shadow runner (old flow runs, pipeline builds the award with `dryRun`, diff posted to `config.debug[type]`);
  `cmd_EndDuel.js` + `menuConclude.js` call it when `DUEL` is `shadow`/`on`. Clicks are sent to the pipeline when the message has an
  `award.json` and to the old handler otherwise, whatever the flag says (§14.4). *Done when:* in DEV, `shadow` posts
  diffs, `on` posts a DM approval with `award.json`, and a failure in shadow never disturbs the old flow.
  - **Flag:** `FEATURES.AWARDS.DUEL` is `shadow` in both configs, so duels start in shadow when D1 reaches `main`. Set it to `on` in
    `dev_config.json` for the DEV run. `FEATURES.RP_MINIMUM` is false in DEV (as in the old flow), so test duels need no real RP.
  - **Shadow:** `shadow.js` runs after the old flow has answered, with the old winner and the duel's initiative post. It stops after
    `PREVIEW` (`close`'s `until`) and has its own locks, so it can't hold up the next `/duel`. A refusal counts as a difference. The old
    capped amount isn't shown: the old flow only works it out on approval.
  - **Clicks:** `cmd_EndDuel` ignores clicks on the pipeline's own questions, and its `select` is gone. `menuConclude.js` needed no
    change, because it goes through `/duel`.
- **On hold: Copy (DEV only).** Not to be built until the owner asks for it; nothing depends on it. A button that posts the award again as a new pending one, to test approval repeatedly
  without processing the duel again. It was in the false starts for the same reason.
  - The copy is an award of its own: it takes the new message's id, and starts without history, cap results, notes
    post or log posts. Participants, outcome, overrides and choices are kept.
  - It has its own third button row, in every settled status. It exists only when `config.DEV` is set, where RPP payments are
    only logged; the action is refused in production too. It is removed from every merge to `main` (§14.2).

  *Files:* `approval.js`, `record.js`, `dmMessage.js`, `constants.js`, tests. *Done when:* an approved award can be copied, and the
  copy approved and undone, without changing the first one or its ledger entries; outside DEV there is no button, and a
  made-up click does nothing.

- **D1 clean-up (2026-12-13, not run in DEV yet).** Structure only, no change in behaviour, done before the approve → undo → approve run so
  that run covers it. Meant as three PRs, in this order:
  1. `entry.js` and `format.js`: the helpers every view shares, so views no longer require the ledger or payouts.
  2. `delivery.js`: the DEV and dry-run rules for channels and pings, which were written out in five places.
  3. `dmMessage.js`: one place that builds the DM message and its buttons, used by `pipeline.js` and `approval.js`.

### D2 — Duels live

- **D2a — `/expcap` on the ledger ∥.** After 1f; needed by D2d. `/expcap` reads `dailyExp` directly, so once a type is
  switched on it would no longer see that type's new awards.
  - **Reading.** Per type: if its feature flag is `on`, show `usedOn` from today's ledger day, otherwise show `dailyExp` as
    today. This can ship before any cutover. A contribution still counts on its close day, so yesterday's award approved
    today doesn't show up under today.
  - **Display.** Still exp, as players know it: `used × unitCap(type, level)` out of `DAY_MULT × unitCap(type, level)`,
    with the reset from `time.nextReset()`. Tables get a row too. NPC entries (`char: null`) aren't shown.
  - **Staff "Reset Daily Exp" button.** It must not delete contributions: undo needs them, and they hold the `rppPaid`
    marker that stops a double payment. A new `ledger.forgive(user, char)` marks today's as `forgiven: true`, `usedOn`
    skips those. The old `dailyExp` records are still deleted too.

  *Files:* `cmd_ExpCap.js`, `ledger.js`, `ledgerStore.js` (if needed), `rewardLedgerSchema.js`, tests. *Done when:* a
  type that is `off` or `shadow` shows the same numbers as today; one that is `on` shows the ledger's; a reset gives back the full cap, and an award approved before it can still be
  undone with its RPP taken back exactly once.
- **D2b — Edit menu.** After 2b; needed by D2c. Pending awards only. The **Edit** button, which opens a private menu of the
  type's own edits. Nothing else; D5c adds the first shared edits to it.
  - **Buttons.** Discord allows five per row: Approve, Reject, Edit, Assign, Travel, then Note, Override, Cap, Calcs, Inspect.
    Once all of those exist both rows are full, so later edits go in the Edit menu.

  *Files:* `ask.js`, `approval.js`, `dmMessage.js` (the buttons), tests.
- **D2c — Duel outcome edit.** Needs D2b (the Edit menu). `edit:outcome`: pick the winning side (note required) → re-`calculate` xp and gold.
  Required to clear `DUEL.OUTCOME_UNRESOLVED`. The old preset buttons (👑 winOnly, 💀 lossOnly, ⏸️ draw, 🔀 reverse)
  are **not ported** (§16.16): reverse = pick the other winner; draws and one-sided awards = `override`. The old
  `duel.decline` button maps to `reject`. *Done when:* changing the winner on a fixture duel recalculates xp and gold
  for both sides, and an override can reproduce each old preset's xp.
  - **Main use:** the players closed the duel before a character's HP was updated, so the wrong side won. The result can be
    changed whatever the logged HP says. (Correcting the HP itself is Raw, D5.) Single characters and several winners: D4d.
  - **Check:** an xp override of 0 for one side still uses their cap and still pays overflow RPP if their day was full (§8.2).
- **D2d — Turn duel on.** After a week of shadow with no xp differences (except intended overflow RPP), DMs approve or reject every pending old-format duel message (§16.6), then set `DUEL` to `on` in
  production. Config-only PR. Needs 2a-2 (real payouts), D2a (`/expcap`), D2c, and the way back rehearsed in DEV (§14.4).

### D3 — Old duel code gone

- **D3a — Delete old duel approval code.** After a week `on`, remove the
  old approval/encode functions from `funcsDuel.js` and the old customIds from `cmd_EndDuel.js`. Pure
  deletion PR.

### D4 — Group duels

One PR each, ported from the false starts. They can run in parallel after D2d, except D4d, which needs D4b.

- **D4a** The improved `INIT_REGEX`/`EVENT_REGEX` parser, checked against fixtures. Also fixes `GROUP_REGEX`, whose `g` flag can let
  the second of two "added to group" lines in a row into the transcript (found in D1a, which kept it).
- **D4b** Teams/multi-party (including `poolShare`, which is 1v1 only until then) with `SHARE` pool maths and partial victory behind a constant (gold already uses the
  pool split from D1b).
- **D4c** The Calcs breakdown for team maths.
- **D4d** The team editor, after D4b, at closing and as `edit:teams` on the approval post. Move a player (with all their
  characters) to another team or Solo, or reset to the teams first detected; there must always be at least two. Then the
  winner is picked again and everything is recalculated. `edit:outcome` can then name more than one winning team, as long as
  one team lost. Adds `DUEL.MANUAL_GROUP`. *Done when:* a 2 v 1 fixture can be changed to 1 v 1 v 1 with two winners and back,
  with the first amounts restored.

### D5 — Duel extras

- **D5a — Duel closure attribution (manual closes).** After D1c. Record `closure` in `RESOLVE`; add `CLOSE.UNINVOLVED` and
  `CLOSE.FORCED`. No archive changes. *Done when:* a DEV `/duel` run by a non-participant shows the warning.
- **D5b — Duel archive trigger ∥.** New for duels: archive of a mechanics thread runs `Awards.close('duel',
  {auto:true})`; auto outcome or `DUEL.OUTCOME_UNRESOLVED` (block). *Done when:* an unresolved auto-closed duel has
  Approve disabled until `edit:outcome` sets the winner.
- **D5c — Skip and Raw.** After D2b; needed by S2d. Pending awards only. Adds two edits to the Edit menu.
  - **Skip / bring back** (any DM, every type). Sets `skipped`. The entry stays on the post, marked as skipped, and the type's
    `calculate`, the ledger and payouts leave it out. The other entries are worked out as if it weren't there. A duel left
    without two sides gets `DUEL.OUTCOME_UNRESOLVED`, so it can't be approved.
  - **Raw** (Builder; moved here from S2a). Changes one participant's JSON or adds a new one. Afterwards everything is
    recalculated (`edits.recalculate`), so a corrected level or HP changes the amounts; overrides stay on top. Bad JSON, a
    failed `record.validate` or a second entry with the same player and character is refused and nothing is saved.

  *Files:* `record.js`, `edits.js`, `ask.js`, `approval.js`, `render.js`, `ledger.js`, tests. *Done when:* a skipped entry is
  neither charged nor paid and its amounts come back when it is brought back; an added participant is approved and undone like
  the others; changing a level in Raw changes the exp; a non-Builder can't use Raw.
- **D5d — Correct notes and overrides ∥.** After 2b.
  - **Notes.** In any settled status, a DM can change or remove **their own** notes, and a Builder or Moderator can remove
    **anyone's** (§16.32). Nobody can change another person's text.
    - **Asking.** With nothing the clicker may touch, Note opens the pop-up as it does now. Otherwise a private menu offers a new
      note or one of the notes they may touch, then Change (own notes only) or Remove.
    - **Who may.** Checked again after the lock, on the fresh `award.json`: `comments[].user` is the clicker, or they have
      `config.role.Builder` or `config.role.Moderator`. Anyone else is refused privately. A note is found by its writer and time,
      not its place in the list, because the list may have changed while the menu was open.
    - **Reaching the button.** On the live bot the buttons have no role check of their own: whoever can see the approval channel can
      click them. In DEV, `/duel` and `/scene` have a role list that also covers their buttons and has no Moderator, so add it there.
    - **Afterwards.** The notes post and XP log posts are edited. `history` keeps the old text and who changed or removed it, and
      Inspect shows it (it leaves out `comments` today). So a removed note is gone from the posts, not from `award.json`.
    - **Override lines.** A Builder or Moderator can also remove the line an override added, from the same menu. A DM can't, not even
      their own. Only the line goes: the amount stays as it is, and that override can't be reversed any more. Nobody can change its text.
    - **Rejection reasons** can't be changed or removed here; Reopen removes them.
  - **Reverse a change** in the Override menu (§16.33). Puts an amount back to what it was before its latest override: the override
    before that, or the calculated amount. Today a DM can only go back to the calculated one, or retype the old number.
    - **Asking.** A list of the changes that can be reversed ("Aria, Exp: 900 → 1200, by @DM"), then done. It needs no reason.
    - **Which ones.** Only the latest change of each amount that hasn't been reversed; after that, the one before it is offered, so a DM
      can go back step by step. Not offered if the amount is no longer what that change set, its entry is gone (merged, S2d), or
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

  Two PRs: D5d-1 (notes) and D5d-2 (Reverse and Clear all).

  *Files:* `ask.js`, `edits.js`, `approval.js`, `record.js`, `render.js`, `details.js`, `constants.js`, `cmd_EndDuel.js` and `cmd_EndScene.js` (the DEV role list), tests. *Done when:* a
  changed note is right on every post, and removing the only note removes the notes post; a DM can't remove another DM's note, while
  a Builder and a Moderator each can; only those two can remove an override's line, and the amount doesn't change; Clear all gives exactly the calculated amounts;
  after two overrides of one amount, reversing twice gives the first override and then the calculated amount, for a mult too;
  a DM can't reverse another DM's override, while a Builder and a Moderator each can.
- **D5e — Duel test awards.** After 2b; before D5f, so the cap waiver can be tried on duels. Duels and tables use
  parts of the approval post that the scene test never reaches (gold, loot, HP, winners, a cap of 1 mult, whole-number exp),
  which are otherwise only tried by hand (D1c and T1a; Copy would make that quicker). `/awardecho` gets a `type` option: scene (default)
  or duel; T2a adds table.
  - **Duel:** a made-up 1v1 with HP, a winner and a loser, using the real exp and gold maths (`rules/exp.js`, `rules/gold.js`).
    A second option makes the loser Level 20, which earns normally in a duel (§16.3).
  - **Buttons** all start with `awardecho.`, so a click must use the definition that fits the saved `award.type`.
  - Still DEV only and a dry run, with payouts only logged. It doesn't replace D1c and T1a: made-up characters can't test reading
    an initiative, finding the players or closing a channel.

  *Files:* `types/_echo.js`, `types/index.js`, `testcmd_AwardEcho.js`, `index.js` or `approval.js` (routing), tests. *Done when:*
  the duel goes through approve → undo → approve, reject → reopen, a note, an override and Calcs in DEV with the right amounts
  and cap; the scene test is unchanged.
- **D5f — Cap waiver.** After 2b and D5e. Until then, Staff have only the `/expcap` reset, which frees the whole day. Lets Staff give a player the exp
  of one session regardless of the daily cap (§8.2, §16.23).
  - **Maths.** `rules/caps.split` takes the waiver and returns `waivedMult`; `ratio` covers applied + waived, so gold and
    loot follow the exp. An amount larger than the excess waives only the excess.
  - **Ledger.** `waivedMult` is saved on the contribution (default 0, so existing records need no migration), and
    `writeResult` works from it, so a resumed approval gives the same result. `usedOn` still adds up `appliedMult` only.
  - **Action.** `cap` (§9), with its questions in `ask.js` and the change in `edits.js`. ACTIONS gets a `role` option,
    checked before anything is asked. The button joins the second row (Discord allows five per row; this is the fifth).
  - **Views.** DMs see "Cap waived: all" / "Cap waived: up to 1x" on the entry, and Calcs shows the waived mult as its own
    line. Players see only the resulting amounts.
  - **Kept and cleared.** The waiver survives undo, reject and reopen, like an override. It belongs to the character it
    was given for: assigning the entry to someone else (`assign`, S2a) clears it. Whichever of S2a and D5f lands second adds
    that rule.

  *Files:* `rules/caps.js`, `ledger.js`, `rewardLedgerSchema.js`, `record.js`, `ask.js`, `edits.js`, `approval.js`,
  `render.js`, `details.js`, `constants.js`, tests. That is over the six-file limit: split into D5f-1 (maths, ledger, record)
  and D5f-2 (action and views) if it passes ~400 lines. *Done when:* the three results in the §8.2 example come out, projected
  and approved; another session on the same day gets the same split with and without the waiver; with no waiver every
  existing result is unchanged; undo takes it all back and approving again gives the same result; a DM without the Staff
  role is refused and nothing changes; gold scales with exp on a duel.

### S1 — Scenes in shadow

- **S0a — Split `constants.js` (refactor only).** Before S1a, because scenes add a lot of text and issues and the file is near the
  400-line limit. Move `TEXT` to `text.js` and the issue catalog (`SEVERITY`, `ISSUE`, `issueDef`) to `issueCatalog.js`; numbers and enums stay.
  Both stay frozen. *Files:* those three and the `require` lines of every file that uses them, so it is over the six-file limit
  on purpose: nothing else may change in it. *Done when:* smoke and all tests pass with no test changed except its `require` lines.
- **S0b — One fake Discord for the tests.** Before S1b, which would otherwise add a fourth. `approval.test.js`, `pipeline.test.js`
  and `duel.test.js` each have their own stand-ins for channels and messages; move them to `test/awards/helpers/discordHelpers.js`.
  Tests only. *Done when:* the same tests pass, and those three files build no channels or messages of their own.
- **S1a — Extract shared identify (refactor only).** Move `processData` / `processCharData` / `consolidateData` /
  `assignExperience` and the character prompts into `awards/participants/roleplay.js` (+ `prompts.js`).
  `funcsScene.js` calls the moved code; `roleplayUtils.js` becomes a re-export. *Done when:* golden tests and a
  manual `/scene` in DEV give identical results.
- **S1b — Scene type definition + shadow.** `types/scene.js` (`calculate` = `rules/mult.hybrid` with `MULT.SCENE`, NPC rpp, `travelChannel`; merging at closing fills each entry's `parts`, §5);
  `cmd_EndScene.js` uses the flag. *Done when:* shadow diffs show only the intended
  changes (overflow RPP, RPP paid at approval instead of at render).

### S2 — Scenes live

- **S2a — Assign action.** The generic `assign` action using
  `rules/reassign.js` (NPC/L20 → a level 3–20 character or RPP, plus Keep for L20, from the DM message or a
  pointer on another message; every kind recalculated at the target's level), applied immediately after approval
  (charged on the close day), with the one-per-entry player limit and staff `assignReset`. *Done when:* `_echo`
  with an NPC and an L20 participant leaves both pending (uncharged) through approval; each can be assigned both
  ways, and the L20 kept, before and after approval; an L20 Keep followed by a staff reassign moves the charge; a
  player's second choice is refused until staff reset it; a staff assign doesn't use up the
  player's turn; a DM's `multOverride` on an NPC/L20 entry still counts when it is assigned (`rules/reassign.toCharacter`
  works from the RP and ignores it today); `edits.recalculate` (run by override and reopen) keeps an assigned entry's
  amounts at the target's level (today it would put them back to the entry's own); undo reverses it all.
- **S2b — Choice deadline + auto RPP.** Needs 2a-2 (reset job) and S2a (`assign`). `time.choiceDeadline(dayKey)`; the
  reset job converts `ledger.pendingOn(day)` to a system Take RPP before pruning, and also runs at start-up
  (§7); `assign` gains the system choice (`reassign.auto`, no player turn used), refuses everyone (staff included)
  once `auto` is set or the deadline has passed, and `assignReset` refuses `auto` entries; approval converts
  pending entries at once when the close day is already outside the window; `AWARD.AUTO_RPP` and
  `TEXT.INSTRUCT.CHOICE_DEADLINE` on the XP log post (no extra ping). *Files:* `time.js`, `approval.js`, the job,
  `constants.js`, `render.js`, tests. *Done when:* with `_echo` and a mocked clock, an approved award's pending
  NPC and L20 entries convert to RPP at close day + 7 and are paid once (also on a retry after a crash
  mid-conversion), a pending entry on an unapproved award is untouched, a choice made before the deadline is
  never converted, every assign/reset after `auto` (player and staff) is refused, a click after the deadline but
  before the job runs is refused, a missed midnight converts at start-up, undo of the award reverses the RPP and
  re-approve re-applies it, and the XP log post shows the deadline timestamp.
- **S2c — Travel button.** After S1b; before S2h, because scenes have it today. Duels get it here too. Scene and duel approval posts get today's scene Travel button (§16.24); tables don't.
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
- **S2d — Scene edits.** Needs D5c (Skip). `edit:reassign` (replaces `handleEdit`), with everything today's edit can do (§16.25): move an entry
  to another of the player's characters, **merge** it into one already in the award, make it an **NPC**, or **Skip** it (D5c).
  **Un-merge:** the edit lists RP names, not entries. Each name keeps its own RP in `parts`, also when the bot merged them at
  closing, so giving one name of a merged entry another character (or NPC) moves it out with its own RP, and both mults are
  worked out again from what each has left. An entry whose `parts` change loses its overrides, cap waiver and assignment, since
  they were set for a different amount of RP; the notes post says so.
  The Assign button on xpLog posts uses S2a's `assign` (replaces `handleNPC`; now also offered to Level 20 entries, which stay pending until the player keeps,
  assigns or takes RPP). *Done when:* assign and reassign round-trip
  through undo; "Bob (Dragon form)" and "Bob (Human form)" can be merged into one entry, with the mult worked out from the
  combined RP and one cap charge; merging and then un-merging gives back exactly the first
  amounts, also for a merge made at closing.
- **S2e — Scene closure attribution (manual closes).** After S1b. The same as D5a, for scenes. If this comes before D5,
  the shared part is built here. *Done when:* a DEV `/scene` run by a non-participant shows the warning.
- **S2f — Scene validation issues.** Implement the scene `validate` checks from the §11.2 catalog
  (`PART.UNKNOWN_USER` / `NO_LEVEL` / `LOW_MATCH` / `SOLO`, `SOURCE.TRUNCATED`, `SOURCE.LONG_SPAN`,
  `RP.INSUFFICIENT`, `AWARD.*`) in shared `participants/roleplay.js` where Table can reuse them. Table-only issues
  (`PART.NO_VSHEET`, `PART.MULTI_CHAR`) come in T1a. *Done when:* fixture tests trigger each scene issue at least
  once.
- **S2g — Scene archive trigger ∥.** `triggers.js` archive path; `threadUpdate.js` calls `Awards.close('scene',
  {auto:true})` when `SCENE` is `on`; auto defaults for identify (§10); re-archive after posting; `CLOSE.AUTO`.
  Replaces `autoCloseScene`. *Done when:* archiving a DEV thread posts an auto-closed DM approval and the thread
  ends archived.
- **S2h — Turn scene on.** Needs S2g, or scenes closed by archiving would still use the old flow. After a shadow week, DMs clear every pending old-format scene message (§16.6), then the
  flag goes `on`. Config-only PR.

### S3 — Old scene code gone

- **S3a — Delete old scene approval code.** `retrieveData`, `generateDMEmbed`, `generatePlayerXPField`, `handle*`,
  tinyurl constants. Pure deletion PR, after a week `on`.

### S4 — Paired channels

- **S4a — Multi-source gather.** `SOURCES` stage, sorted multi-lock, gather and merge across sources (one award),
  `SOURCE.PAIR_MISSING`. Single-channel behaviour unchanged. *Done when:* a test with a fake `getPairedRPChannel`
  merges one character's RP from two sources into one participant.
- **S4b — Per-source summary and close.** `POST_PLAYER` and `CLOSE` per source; an archive of one channel closes
  its partners (§16.5). *Done when:* both DEV channels get a summary and a scene break.
- **S4c — Split log posts.** More than one source → one xpLog post per player; `messages.log` holds every id;
  undo deletes them all; `SOURCE.SPLIT`. *Done when:* approve → undo on a split award leaves no log posts behind.
- **S4d — Real `getPairedRPChannel`.** Swap the stub for the real implementation (owner-supplied). *Files:*
  `channelUtils.js` only.

### T1 — Tables in shadow

- **T1a — Table type (xp only).** `types/table.js`: `gather` per source, shared `identify` with `!vsheet` preference,
  table exp cap and `MULT.TABLE` (own settings, §16.1), the table DM as an ordinary participant (§16.14),
  NPC/L20 `assign`, `PART.NO_VSHEET` / `PART.MULTI_CHAR`, `closeSource` marks `table.awarded`.
  Shadow = post to the debug channel (there is no old DM post to compare). *Done when:* a closed DEV table posts an
  approval to debug.

### T2 — Tables live

- **T2a — Table test awards.** After D5e. Adds table to the `type` option of `/awardecho`: the scene cast with the table maths
  and cap. Gold and loot are placeholder amounts inside the test type only, until §16.11 is decided. A mult override works them
  out from the real tables, so until T2b it shows them as not set. Files and limits as in D5e. *Done when:* the table goes
  through the same actions as the duel in D5e with the right amounts and cap; the scene and duel tests are unchanged.
- **T2b — Table gold and loot.** `rewardKinds:['xp','gp','lp','rpp']`, `CAP.TABLE.GP/LP`, `!coins` / `!loot` footer,
  `AWARD.NO_REWARD_TABLE`. **Blocked on decision §16.11.** *Done when:* fixture tests cover gold and loot by level,
  scaled by the daily cap and recalculated on assign.
- **T2c — Wire table triggers.** `cmd_Table.closeTable` (Close/Rewards) and the `threadUpdate` table archive path (reusing S2g's `triggers.js`) call
  `Awards.close('table', …)` when `TABLE` is `on`. *Done when:* closing and archiving a DEV table both post a DM
  approval.

### T3 — Old table code gone

- **T3a — Delete old table code.** `funcsTable.awardTable` and its ~1000 commented-out lines. Pure deletion PR.

### Z — Cleanup

Mostly deletions; split so each is easy to verify. Ze is planning only: it starts when every stage above is finished, and it
ends with a reviewed plan, not code.

- **Za ∥ Remove flags and shadow mode.** The `FEATURES.AWARDS` flags, shadow runner and tinyurl leftovers.
- **Zb ∥ Retire `dailyExpSchema`.** After at least one daily reset with everything on `rewardLedger`. Includes the `dailyExp`
  half of `/expcap` (D2a) and the clean-up in `levelUtils.PurgeUser`.
- **Zc ∥ `ledger verify [user]`.** Admin command that rebuilds or checks the last `TIME.LEDGER_DAYS` days of
  `rewardLedger` records from the approved `award.json` files in that window (found by `awardId` in the DM approval channel).
- **Zd ∥ `utilities/awards/README.md`.** How to add a type, the stage contract, how to debug an award.
- **Ze — Write and review a components v2 plan.** Write a new plan file, `plan_componentsV2.md`, for moving all the
  bot's messages from embeds to Discord components v2: the award pipeline and the other commands. Then review it
  with the owner. **Don't carry out any of it**: no code, config or message changes. Work starts only if the owner
  separately approves the new plan. It should cover at least:
  - An inventory of everything that sends, edits or reads embeds, and whether each one is worth moving.
  - `store.js`: the DEV spike (`/storespike format:v2`, 2026-12-11) showed that a v2 message's `award.json` is not in
    `message.attachments`, so `store.read` fails with `STORE_NO_DATA`. It can be read from the URL in the file
    component. `findAttachment` would need to look there too, and every view would need the file component and the
    `IsComponentsV2` flag (but not the file component after a remove).
  - Rendering: `render.js`, `layout.js` and `confirm.js` page by embed limits, and v2 has its own text and component
    limits. v2 messages also can't have `content` or `embeds`, which the pipeline's status edits and error reports
    set.
  - Existing messages: approved awards that can still be undone or reassigned are embeds, and a message can't go
    back once it is switched to v2. Decide whether to support both formats or convert on edit.
  - Stages sized by §14.1, with tests, a rollout order, a way back, and open questions for the owner.

  *Files:* `plan_componentsV2.md` only. *Depends on:* all earlier stages. *Done when:* the owner has reviewed the plan
  and their decisions are recorded in it, with nothing implemented.

### Small tidy-ups, with the stage that takes each

Found in the review before D1 (2026-12-13). None is urgent or changes behaviour. Each goes into a stage that edits the same code
anyway, as its own commit; strike it out here when it lands.

| Tidy-up | With |
|---|---|
| `pipeline.preview` and `approval.updateIssues` both add the ledger's issues and then refresh: let `issues.refresh(award, found)` do both | D2b |
| `cancel: true` is repeated at every throw of the same codes (`CANCELED`, `LOCKED`, `WRONG_STATUS`, …): set it once per code in `errors.js` | D2b |
| Discord's select-menu, row and label limits (100, 25, 5 and 45) are written in `ask.js` and `prompts.js`: move them to `LIMIT` | D2b |
| `pick(award, pids)` is in both `ledger.js` and `payout.js`: move it to `entry.js` | D2a |
| The message id pattern is in both `store.js` and `record.js`: keep one | D5c |
| `ledger.writeResult` repeats the overflow and ratio maths of `caps.split`: share it, still working from the stored contribution | D5f |
| `details.calcLines` writes `1000 ×` instead of using `RPP.PER_MULT` | D5f |
| `types/duel/parse.js` keeps the old code style while the old flow uses it: restyle it | D4a (after D3a) |

**Looked at and left alone:** subfolders for `utilities/awards/` (much churn, little gain); speeding up the ledger's one-at-a-time
writes (two entries can charge the same character, so the order matters); and a shared way for types to report a transcript
(only duels have one; scenes and tables are roleplay without mechanics, so the duel type keeps its own code for it).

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
  fixtures. `npm run smoke` passes at every stage.

## 16. Decisions

Reviewed with the owner on 2026-12-10. **Open: 11 and 19** (table gold/loot values and loot rounding; both block
only stage T2b).

1. **Table maths — decided.** Hybrid RP mult × `getTableExpCap(level)`, daily cap 1 × the table cap, **as separate
   settings** (`CAP.TABLE.*`, `MULT.TABLE`) that can be changed later without touching scene code (§8.1).
2. **Scene cap and overflow — decided.** The scene daily cap stays at 3 × `getRPExpCap`. Overflow RPP = 1000 ×
   excess mult, measured in `getRPExpCap` units (§8.2).
3. **L20 reassignment for duels — decided: no.** Scenes and tables only; duels set `reassignable: () => false`.
4. **Split scenes — decided.** One DM approval for the whole paired session, with per-player log posts (§12).
5. **Pair archive — decided.** Archiving one channel closes its partners in the same run (§12).
6. **Old pending DM messages — decided.** DMs clear the queue (approve or reject everything pending) before each
   type is switched on (D2d, S2h). No legacy reader or converter is built.
7. **Day boundary — decided.** The host's local midnight, as today (`TIME.ZONE = 'local'`). `time.js` is the only
   place that computes it.
8. **Ledger — decided.** New `rewardLedger` collection with **one record per character**, updated by each award
   (§7). **The cap day is the day the session is closed**, not the day it is approved. To allow for late approvals,
   the record keeps the last `TIME.LEDGER_DAYS` (7) close days, and the daily reset prunes older ones.
9. **Duel order — decided.** 1v1 parity plus gold first (D1–D3), teams later (D4).
10. **Backup — decided (revised 2026-12-11): none.** `award.json` stays only on the DM message. The debug
    channel gets a report, with the award attached, only when something goes wrong (§6).
11. **Table gold and loot values — OPEN (deferred).** The per-level `CAP.TABLE.GP` and `CAP.TABLE.LP` tables.
    Planned shape: `cap[level] × mult`. Blocks stage T2b only.
12. **Daily caps for gold/loot — decided.** The daily cap is a **mult** budget that caps exp, gold and loot together:
    once it is reached, all three are scaled by the same ratio and the overflow mult is paid as RPP (§8.2).
13. **What reassignment moves — decided: everything.** The earned mult moves, and exp, gold and loot are recalculated
    at the recipient character's level (§8.3).
14. **Table DM rewards — decided.** The DM earns the same way as players: from their own RP, as their `!vsheet`
    character (§8.4).
15. **Assign after approval — decided.** No DM confirmation: an assignment after approval applies immediately,
    charging the target's cap on the award's **close day** and paying any Take RPP then. A player may reassign an
    entry **once**; staff can reset that to allow another try, and staff assigns are unlimited (§8.3).
16. **Duel outcome presets — decided: removed.** The 👑 💀 ⏸️ 🔀 buttons are not ported. `edit:outcome` sets the
    winning side (recalculating xp and gold), and draws or other adjustments use `override` (§8.4, D2c).
17. **Rejected sessions — decided.** A DM **Reopen** action puts a rejected award back to `pending`, recalculated,
    for editing and approval (§9).
18. **Assign targets and Level 20 — decided (revised 2026-12-11).** The server starts at level 3, so level 3–20
    characters are assign targets (Level 20 characters can receive a reassigned award). In scenes and tables, a
    Level 20 entry **stays pending like an NPC entry** until the player chooses: **Keep** the exp, **Assign** it to
    another character, or **Take RPP**. NPC entries choose Assign or Take RPP. Nothing is charged or paid for a
    pending entry, and any player choice uses the one-per-entry turn (§8.3). Duels are unchanged (§16.3).
19. **Loot point rounding — OPEN.** Whole numbers (Rec, `ROUND.LP = 1`) or one decimal? Settle with 11; needed by T2b.
20. **Undecided NPC / Level 20 entries — decided (2026-12-11).** On **approved** awards only, a pending entry
    converts to **Take RPP** automatically when its close day leaves the ledger window (midnight starting close
    day + `TIME.LEDGER_DAYS`). After that it is **locked completely**: no player or staff assign or reset; only undo
    of the whole award reverses it. Players are pinged once, when the XP log post goes up (changed 2026-12-13), and
    **not** again at the deadline or the conversion; the post shows the deadline as a Discord timestamp. Pending entries are kept in the ledger itself as contributions with `appliedMult: LEDGER.PENDING`
    (-1), so no separate collection is needed (§7, §8.3; stage S2b).
21. **Duel exp rounding — decided (2026-12-11).** Duel exp is **not** rounded to 10 at approval: it keeps today's
    exact parity values (e.g. 563), rounding only to whole exp when the daily cap scales it (`ROUND.DUEL.XP = 1`).
    Scene and table exp still round to 10 (§8.2).
22. **Embeds or components v2 — decided (2026-12-11): embeds only.** Every stage of this plan uses standard embeds.
    Moving to components v2 gets its own plan, written and reviewed at the very end (Ze) and not carried out as part
    of this one.
23. **Exp past the daily cap — decided (2026-12-12): a waiver per entry, not a day reset.** Staff (`config.role.Staff`
    only) can waive the cap for one character on one pending award, fully or by an amount of mult. A reset of the cap day
    was rejected: it would also free the cap for the player's other sessions that day, undo couldn't put it back, and it
    wouldn't change excess already paid as RPP. `/expcap` keeps its own reset for today (D2a).
24. **Travel button — decided (2026-12-12).** Scene and duel approval posts have the Travel button, and clicking
    it works exactly as today. It stays clickable after approve and reject (today it is greyed out). Tables don't get it (S2c).
25. **Scene and table edits — decided (2026-12-12).** DMs keep full control of who an entry belongs to while the award is
    pending: another of the player's characters, merged with an entry already there, NPC, or Skip (S2d). This is separate
    from `assign` (§8.3), which is the player's choice of where an NPC or Level 20 award goes.
26. **Un-merge and the false starts' edits — decided (2026-12-12).** Merged characters can be split again (S2d). Ported from the
    false starts: adding and leaving out participants, recalculating after Raw (D5c), changing and deleting notes, clearing
    all overrides (D5d), the team editor and several winning teams (D4d). Not ported: Draw and the presets (§16.16), the edit
    menu's daily reset (D2a and D5f cover it) and the debug change log (Inspect). Copy is DEV only (§16.28).
27. **Order and merging — decided (2026-12-12).** Duels, then scenes, then tables, each finished and live before the next
    starts, with merges to `main` only at the points in §14.2, so the live bot doesn't carry unused code. The cap waiver (D5f)
    and Travel button (S2c) therefore come after duels go live, instead of before. RPP for exp past the cap **is** on when duels go
    live (§8.2). The duel exp caps stay as they are, so that shadow mode can match today's results.
28. **Copy — decided (2026-12-12): DEV only.** It was a testing tool and never meant for the live bot. On hold since 2026-12-12 (§14, after D1).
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
32. **Removing notes — decided (2026-12-13).** A DM can remove their own notes; a Builder or Moderator can remove any (D5d). This narrows
    26, under which D5d let any DM change or delete any note.
33. **Reversing overrides — decided (2026-12-13).** The Override menu gets "Reverse a change", which puts back what the amount was before
    (D5d). Who may is the same as for notes (32): your own, or anyone's for a Builder or Moderator.
    Overriding an amount again, emptying it and Clear all stay open to any DM, whoever set it. Only a Builder or Moderator can remove
    the record of an override from the notes post.

## 17. Risks

| Risk | Mitigation |
|---|---|
| Large or split scenes overflow embed limits | `render` paginates (`layout.paginate`, which keeps the channel and approval fields together on the last page; `EmbedPaginator` can't); JSON and buttons go on the last page; pages are recorded |
| DM message deleted → award data lost | Recent cap usage (last `TIME.LEDGER_DAYS` days) survives in the ledger; there is no other copy of the award (§16.10); restrict Manage Messages in the DM channel |
| Edit races on one message | Per-message mutex (single process) |
| Attachment fetch fails or URL expired | Always re-fetch the message; retry once; `report()` with UI restored |
| Crash between ledger/payout and `store.write` | Write-ahead `status:'applying'` / `'reverting'`, so a retry resumes the action; `ledger.apply` is idempotent per (award, participant); payout checks the ledger contribution's `rppPaid` before paying (§7) |
| unb-api or Mongo outage mid-approve | Fail loudly, keep the buttons enabled, retry safely (idempotent apply) |
| Award approved or undone more than `TIME.LEDGER_DAYS` after its session closed | Its day's usage was pruned, so the cap isn't checked/undone exactly; `LEDGER.WINDOW` warns the DM; raise `LEDGER_DAYS` if this happens often |
| Host timezone changes (Replit) | The reset follows the host clock by decision (§16.7); `awardReset.js` logs the resolved zone at startup so a shift is visible |
| Rate limits from pair fan-out and per-player posts | Post sequentially; one summary per source |
| Behaviour drift while porting | Shadow mode + amount diff before each flag flip |
| A type has to be switched back after going live | The way back (§14.4), rehearsed in DEV before each cutover; old code is deleted only after a week `on` |
| The development branch drifts from `main` | Merge `main` into it regularly, and at each merge point (§14.2) |
| Scope creep returns | D1–D3 are 1v1 xp parity plus gold and the outcome edit, nothing more (teams wait for D4); every stage is its own PR within the §14.1 size rules; no unrelated file edits in a stage PR |

## 18. Where each part came from

Everything below up to v2.15, and every commit before the rename, uses the old stage names:

| Merge point | New name ← old name |
|---|---|
| Finished | 0a–2b are unchanged |
| D1 | D1a ← 3a, D1b ← 3b, D1c ← 3c; Copy ← 2k (on hold, no name of its own) |
| D2 | D2a ← 2e, D2b ← 2h-1, D2c ← 3d, D2d ← 3e |
| D3 | D3a ← 3f |
| D4 | D4a ← 8.1, D4b ← 8.2, D4c ← 8.3, D4d ← 8.4 |
| D5 | D5a ← 5a (duel), D5b ← 5d, D5c ← 2h-2, D5d ← 2i, D5e ← 2j-1, D5f ← 2f |
| S1 | S1a ← 4a, S1b ← 4b |
| S2 | S2a ← 2c, S2b ← 2d, S2c ← 2g, S2d ← 4c, S2e ← 5a (scene), S2f ← 5b, S2g ← 5c, S2h ← 4d |
| S3 | S3a ← 4e |
| S4 | S4a ← 6a, S4b ← 6b, S4c ← 6c, S4d ← 6d |
| T1 | T1a ← 7a |
| T2 | T2a ← 2j-2, T2b ← 7b, T2c ← 7c |
| T3 | T3a ← 7d |
| Z | Za ← 9a, Zb ← 9b, Zc ← 9c, Zd ← 9d, Ze ← 10a |

- **From the earlier `plan_approvalPipeline.md` draft (kept):** the attachment-as-source-of-truth store design, the `rewardLedger`
  index with exact revert and rebuild, the ms/`dayKey` time rules, the F1–F9 failure table with evidence, the
  Phase 0 baseline and golden tests, shadow-mode flags, duel parity first, customId pointers, the `_echo` type, the
  pure `calculate`, the per-message mutex, the `inspect`/`raw`/diff-to-debug actions, and the risk table.
- **Added in v2.1 (owner request):** R7, gold for duels (Phase 3) and gold + loot for tables (Phase 7), §8.4,
  and decisions 11–14.
- **Decided in v2.2 (owner review, 2026-12-10):** decisions 1–10 and 12–14 (§16). The biggest changes: one daily
  **mult** cap that scales exp, gold and loot together; a per-character ledger record keyed by session close day,
  pruned at the host's local midnight (replacing per-entry ledger rows and the rebuild command); reassignment moves the whole award, recalculated at the
  recipient's level; duels are not reassignable; separate table cap/mult settings; no legacy reader (DMs clear the
  old queue before each cutover); the table DM earns like a player.
- **v2.3 (full-plan review, 2026-12-10):** write-ahead `applying`/`reverting` states and `rppPaid` on ledger
  contributions (no double pay after a crash); per-participant ledger keys and no cap charge for pending NPC/L20
  entries; shadow diffs on pre-cap amounts; cutover seeding from `dailyExp`; per-kind rounding; pending-only edits;
  exact duel preset port; stage dependency fixes (5a, 5b, 7c); open questions 15–19.
- **v2.4 (owner answers, 2026-12-10):** decisions 15–18. Post-approval assigns apply immediately, once per entry
  for players, with a staff reset (revised from DM confirmation); duel preset
  buttons dropped in favour of `edit:outcome` + `override`; DM Reopen action; Level 20 characters earn normally with
  optional reassignment; assign targets limited to levels 3–19. Sanity pass: merge-assign recomputes the mult from
  merged RP (as `handleNPC` does today), reopen keeps overrides, triggers →
  pipeline dependency direction, assorted stale text.
- **v2.5 (owner, 2026-12-11):** decision 18 revised. Level 20 entries in scenes and tables stay pending like NPC
  entries, with a three-way choice (Keep / Assign / Take RPP; `AWARD.PENDING_L20` replaces
  `AWARD.L20_REASSIGNABLE`), and assign targets are levels 3–20.
- **v2.6 (owner, 2026-12-11):** decision 20. Undecided NPC / Level 20 entries on approved awards convert to RPP
  at the ledger window's end and are then locked; the deadline shows on the XP log post (no ping). Pending entries
  live in the ledger as `LEDGER.PENDING` (-1) contributions, guarded by `isPending` and one usage-total helper.
  New stage 2d; 4d and 7c depend on it.
- **v2.7 (owner, 2026-12-11):** decision 21. Duel exp keeps today's exact values (`ROUND.DUEL.XP = 1`, picked by
  `rules/caps.roundStep`); scene and table exp still round to 10. Participant RP gains `dates` for merging (§5).
- **v2.8 (owner, 2026-12-11):** decision 22. The pipeline stays on embeds; new final stage 10a writes and reviews a
  separate components v2 plan without carrying it out.
- **v2.9 (2026-12-11):** 2a split into 2a-1 (actions) and 2a-2 (real payouts and reset job). New stage 2e moves
  `/expcap` and its staff reset to the ledger before duels are switched on (3e).
- **v2.10 (owner, 2026-12-12):** decision 23. New stage 2f: Staff can waive the daily cap for one entry of an award; 3e
  depends on it.
- **v2.11 (owner, 2026-12-12):** decisions 24 and 25. New stage 2g (Travel button, needed by 3e); 4c spells out every
  scene edit (move, merge, NPC, Skip).
- **v2.12 (owner, 2026-12-12):** decision 26. New stages 2h (Skip, Raw; Raw moved from 2c), 2i (change notes, clear overrides)
  and 8.4 (team editor, several winners); un-merge added to 4c.
- **v2.13 (owner, 2026-12-12):** new stage 2j: `/awardecho` can also make up a duel or a table award; built before 2f.
- **v2.14 (owner, 2026-12-12):** decisions 27 and 28. The stages are reordered into duels, scenes and tables with named merge
  points (§14.2) and a way back (§14.4); stage numbers are unchanged. 2h and 2j are split in two, 2f and 2g moved after 3e, 5c is
  required before 4d, shadow mode never prompts, and 2k (Copy, DEV only) is new.
- **v2.15 (owner, 2026-12-12):** the stage descriptions in §14 are sorted into build order under their merge points, instead of by
  phase. Stage names, scope and order are unchanged. 2h, 2j and 5a are written as separate entries for each part.
- **v2.16 (owner, 2026-12-12):** unfinished stages are renamed after their merge point, so the names follow the build order.
  Copy is on hold. Scope and order are unchanged.
- **v2.17 (owner, 2026-12-12):** decisions 29 and 30. Duels no longer show a mult or let a DM override it, and
  `award.json` no longer holds the trace or the Calcs steps.
- **v2.18 (owner, 2026-12-13):** decision 31. Cap usage isn't seeded from `dailyExp`, `/expcap` (D2a) goes by the feature flag
  instead, and `award.json` no longer holds `split`.
- **v2.19 (owner, 2026-12-13):** the structure review before D1. `entry.js`, `format.js`, `delivery.js` and `dmMessage.js` split off without
  changing behaviour; new stages S0a (split `constants.js`) and S0b (shared test stand-ins); the small tidy-ups are listed at the end
  of §14 with the stage that takes each.
- **v2.20 (owner, 2026-12-13):** decision 32. D5d: DMs remove only their own notes, Builders and Moderators any.
- **v2.21 (owner, 2026-12-13):** decision 33. D5d: an override can be reversed to the value before it, by the same people as notes, and only Builders and Moderators remove its line; D5d is now two PRs.
- **From the parallel draft (added):** the brief's requirements R2–R6 (archive auto-close for all three types with
  an auto-decision table, overflow→RPP rule, normalised `mult` with NPC/L20 reassignment, the Scene/Table issue
  catalog with closure attribution, paired channels with one award and per-player split posts, the
  `getPairedRPChannel` contract and stub), RPP payouts as idempotent ledger entries, the `PREVIEW` stage, the
  explicit `delete` store operation, re-archive/re-lock after an auto-close post, F10/F11, and the Phase 5–7
  ordering.
