# Award pipeline: file and method reference

What each file changed for merge point **D1 (duels in shadow)** does, and what every function and variable in it is for.
It compares `_dev_approvalUtils` with `main` as of 2026-12-13 (plan v2.19).

- **Diagrams:** [flowcharts.md](flowcharts.md)
- **Why it works this way:** [plan_approvalPipeline.md](../../../plan_approvalPipeline.md). References like §8.2 are sections of it.
- **Keep it current:** when a stage adds, renames or removes a function, update its row here in the same PR.
- **Folded tables:** from §4 on, each file has its own heading and its table is folded. Click the line under the heading to open it.
  The browser's page search may skip folded tables, so search the raw file for a function name.

## Contents

1. [The short version](#1-the-short-version)
2. [Words and shared objects](#2-words-and-shared-objects)
3. [Files at a glance](#3-files-at-a-glance)
4. [Entry points](#4-entry-points): `index.js`, `cmd_EndDuel.js`, `testcmd_AwardEcho.js`
5. [Closing a session](#5-closing-a-session): `pipeline.js`, `confirm.js`, `prompts.js`, `shadow.js`
6. [The duel type](#6-the-duel-type): `types/`
7. [The DMs' buttons](#7-the-dms-buttons): `approval.js`, `dmMessage.js`, `ask.js`, `edits.js`, `notes.js`
8. [Saving and paying](#8-saving-and-paying): `record.js`, `entry.js`, `store.js`, `ledger.js`, `ledgerStore.js`, `payout.js`, the schema
9. [Reward maths](#9-reward-maths): `rules/`
10. [What people see](#10-what-people-see): `render.js`, `format.js`, `details.js`, `issues.js`, `layout.js`
11. [Shared basics](#11-shared-basics): `constants.js`, `delivery.js`, `errors.js`, `report.js`, `time.js`
12. [The midnight clean-up](#12-the-midnight-clean-up): `resetJob.js`, `awardReset.js`
13. [Changes to existing files](#13-changes-to-existing-files)
14. [Checks and tests](#14-checks-and-tests)
15. [Left out of the merge](#15-left-out-of-the-merge)
16. [Not used yet](#16-not-used-yet)

---

## 1. The short version

Closing a duel turns it into an **award**: one plain object with who took part, what they earned and what DMs should know.
The award is saved as `award.json` on its DM approval message. Every button on that message reads the file, changes the
award and saves it again, so nothing is lost when the bot restarts.

The same code will close scenes and tables later. What differs per session type (reading a duel, picking a winner, duel
maths) is in a **type definition** under `types/`.

A flag decides how much of this is live: `config.FEATURES.AWARDS.DUEL`.

| Setting | What `/duel` does |
|---|---|
| `off` | Only the old flow (`funcsDuel.js`) |
| `shadow` | The old flow, as before. Then the pipeline works the same duel out and posts a comparison in the duel debug channel. **This is what the merge switches on.** |
| `on` | Only the pipeline |

In `shadow`, players and DMs see only the old flow. The pipeline asks nothing, posts only to the debug channel, and neither
charges caps nor pays RPP.

## 2. Words and shared objects
<details>

| Word | Meaning |
|---|---|
| **Mult** | The unit all rewards are measured in. 1 mult = the exp a character's level earns at most from one duel (or one "unit" of a scene) |
| **Daily cap** | How much mult a character can earn per type per day: 1 for duels, 3 for scenes, 1 for tables |
| **Overflow** | What an award earns past the daily cap. It is paid as RPP instead, 1000 per mult |
| **Cap day** (`dayKey`) | The day the session was *closed*, not approved, as `YYYY-MM-DD` in the host's time zone |
| **Entry / participant** | One character in an award |
| **pid** | An entry's key: `user:char` |
| **Contribution** | One entry's line in the ledger: how much of a character's daily cap it used |
| **Pending entry** | An NPC or Level 20 entry waiting for the player to choose who gets it. Scenes and tables only, so it can't happen in a duel |
| **Projected** | Amounts as they would be if the award were approved now. Shown, never saved |
| **Dry run** | A test run: posts to the debug channel, pings nobody and leaves the session's channel alone |
| **Soft** | A step whose failure is reported to the debug channel but doesn't stop the rest |

**The award** (made by `record.createAward`):

| Field | Holds |
|---|---|
| `schemaVersion`, `id`, `type`, `status` | File format version, DM message id, `duel`/`scene`/`table`, and where it is in its life (`pending`, `approved`, …) |
| `loggedAt`, `dayKey`, `closure` | When it was closed (ms), its cap day, and who closed it and how |
| `sources`, `meta` | Channels the RP came from (more than one = paired channels, which get one XP log post per player), and type-specific extras (duels: `rounds`). A duel's source is its mechanics channel, with the RP channel as `roleplay` and where the RP starts as `rpStart` |
| `participants` | The entries (below) |
| `issues`, `comments`, `history` | Warnings and notes as `{ code, data }`, DMs' notes, and every DM action with what it changed |
| `messages` | Ids of every message that shows this award: `dm`, `pages`, `notes`, `log`, `player` |

**An entry** (made by `record.createParticipant`):

| Field | Holds |
|---|---|
| `user`, `char`, `aliases`, `level`, `npc` | Who it is |
| `team`, `win`, `hp` | Duels only |
| `rp` | `{ posts, length, days }` |
| `mult`, `multOverride` | Earned mult, and a DM's replacement for it |
| `reassign` | Who an NPC or Level 20 entry was given to |
| `cap` | `{ prevMult, dayCap, appliedMult, overflowMult, ratio }`, filled in by the ledger. `prevMult` is the mult the character had already used that day, before this award |
| `reward.xp` / `.gp` / `.lp` | `{ calc, override, applied }`: worked out, changed by a DM, and what is left after the cap |
| `reward.rpp` | `{ calc, override, overflow, paid }` |

**`ctx`** is the state of one run, passed between the functions of a file. `pipeline.js` and `approval.js` each describe
theirs at the top of the file.

**Two variables appear in most files** and aren't repeated below: `mod` (the `mod` environment variable, `""` or `"dev"`)
and `config` (the matching `config/<mod>_config.json`). Names that only hold a `require()` aren't listed either.

</details>

## 3. Files at a glance

<details>

### New

| File | Job |
|---|---|
| `utilities/awards/index.js` | The only file commands need: closing, buttons, shadow mode, the flag |
| `utilities/awards/pipeline.js` | Runs the stages from command to DM post |
| `utilities/awards/confirm.js`, `prompts.js` | What players are asked while closing |
| `utilities/awards/shadow.js` | Compares the pipeline with the old flow |
| `utilities/awards/approval.js` | Runs the DMs' buttons |
| `utilities/awards/dmMessage.js` | Builds the DM approval message: pages and buttons |
| `utilities/awards/ask.js`, `edits.js`, `notes.js` | What DMs are asked, changing amounts, and the award's other messages |
| `utilities/awards/record.js`, `store.js` | The award object, and saving it on the DM message |
| `utilities/awards/entry.js` | Reading one entry: where it counts, what it earns, the RPP it is owed |
| `utilities/awards/ledger.js`, `ledgerStore.js`, `payout.js` | Daily caps, their database storage, and paying RPP |
| `utilities/awards/render.js`, `format.js`, `details.js`, `issues.js`, `layout.js` | Embeds, how names and links are written, the Calcs and Inspect views, warnings, and fitting text in Discord's limits |
| `utilities/awards/constants.js`, `errors.js`, `report.js`, `time.js` | Numbers and texts, the error type, error reports, and day boundaries |
| `utilities/awards/delivery.js` | Which channels messages go to, and who they may ping |
| `utilities/awards/resetJob.js`, `handlers/timers/awardReset.js` | The midnight clean-up of the ledger |
| `utilities/awards/rules/*.js` | Reward maths |
| `utilities/awards/types/*` | The type registry, the duel type, and a dummy type for DEV |
| `database/rewardLedgerSchema.js` | The `rewardLedger` collection |
| `utilities/errorUtils.js` | Readable text for errors thrown by discord.js |
| `handlers/commands/testcmd_AwardEcho.js` | `/awardecho`, DEV only |
| `scripts/smoke.js`, `test/**`, `data/tests/**` | Checks and tests |

### Changed

`cmd_EndDuel.js` ([§4](#4-entry-points)). Everything else is in [§13](#13-changes-to-existing-files): both configs, `funcsDuel.js`,
`cmd_DuelStart.js`, `interactionCreate.js`, `expLevelMsg.js`, `mutexUtils.js`, `channelUtils.js`, `expUtils.js`,
`funcsScene.js`, `utilFuncs.js`, `package.json`, `package-lock.json` and `.replit`.

</details>

---

## 4. Entry points

<details>

### `utilities/awards/index.js`

The public surface. Commands require this file instead of the ones behind it, so those can change freely.

<details>
<summary>Functions and values</summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `featureOf(type)` | The type's flag: `'off'`, `'shadow'` or `'on'` | `cmd_EndDuel.execute` | Anything misspelled counts as `off`, so a typo can't switch the pipeline on |
| `close` | `pipeline.close` | `cmd_EndDuel`, `testcmd_AwardEcho` | Closes a session |
| `handleComponent` | `approval.handle` | `cmd_EndDuel.button`, `testcmd_AwardEcho.button` | Runs a click on an award's button |
| `shadow` | `shadow.shadow` | `cmd_EndDuel.compareDuel` | Runs the comparison |
| `hasAward` | `store.hasAward` | `cmd_EndDuel.button` | Tells an award's message from one the old flow posted |
| `registerType` | `types.register` | Tests | Adds a session type |

</details>

### `handlers/commands/cmd_EndDuel.js` (changed)

`/duel` (`/dueldev` in DEV), and every click on a duel message.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `execute(interaction, message)` | Defers the reply, reads the flag, then runs the pipeline (`on`), or the old flow and perhaps the comparison | `interactionCreate` for `/duel`; `menuConclude` with the picked `message` | The one place where the flag decides. A picked message means a moderator is forcing it, so the minimums are skipped |
| ↳ `feature` | The flag's value for this run | `execute` | |
| ↳ `closed` | The old flow's finished duel, or `null` if it never reached the DMs | `execute` | Without one there is nothing to compare |
| `explainError(error, message)` | What the user is told when the old flow throws | `execute` | Refusals are shown as they are. Faults also say which duel it was and what failed, and the log gets everything |
| `compareDuel(interaction, message, closed)` | Translates the old flow's result and calls `Awards.shadow` | `execute` in `shadow` | The duel is already closed by then, so it passes the duel's start message and the winner that was chosen |
| `button(interaction)` | Sends a click to the right place: start a new duel, the pipeline, or the old flow | `interactionCreate` | It looks at the message, not the flag, so awards posted before a flag change keep working. |
| `data`, `requiredRoles` | The slash command, and who may use it in DEV | Discord, `interactionCreate` | Unchanged |

</details>

`select()` was removed: every select box on a duel belongs to a question that waits for its own answer. `run()`, the old
text-command version, was removed too: `messageCreate` answers text commands with "use the slash command".

### `handlers/commands/testcmd_AwardEcho.js` (DEV only)

`/awardecho` runs the pipeline on made-up characters. Its `build` setting keeps it out of production.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `stageChoices` | Every stage name as a command option | `data` | For `stop_at` and `fail_at` |
| `data` | The command: `characters`, `auto`, `step`, `stop_at`, `fail_at` | Discord | Tries large awards, automatic closing, stepping, and failures |
| `execute(interaction)` | Runs `Awards.close('_echo', …)` as a dry run | `interactionCreate` | Tests the stages without a real session |
| `button(interaction)` | Runs the clicks on the test award | `interactionCreate` | The buttons work there too, with DEV caps and logged payments |

</details>
</details>

---

## 5. Closing a session

<details>

### `utilities/awards/pipeline.js`

Runs the stages from the command to the DM post. It always releases its locks, reports its own errors, and never pays or
charges anything.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `STATUS_INTERVAL` | 1 second between updates of the reply | `showStatus` | Discord limits edits |
| `STEP_TIME` | 5 minutes to click Next | `checkpoint` | A forgotten test run must not keep its locks |
| `resolve(ctx)` | Checks the channel and creates the award | Stage `RESOLVE` | Refuses early, before anything is read |
| `findSources(ctx)` | Lists the channel and its paired channels | Stage `SOURCES` | One scene can span channels (S4). Duels have none |
| `lock(ctx)` | Locks every channel, or refuses | Stage `LOCK` | The same session can't be closed twice at once |
| `holdLock(ctx, key)` | Takes one lock and remembers it | `lock`, `postDM` | So `close` can release all of them |
| `gather(ctx)` | Runs the type's `gather`, then saves which messages the RP came from | Stage `GATHER` | The links on the DM post |
| `validate(ctx)` | Notes how it was closed, then runs the type's checks | Stage `VALIDATE` | DMs see if it was closed automatically, by an outsider, or forced |
| `calculate(ctx)` | Runs the type's maths, then checks the whole award | Stage `CALCULATE` | Broken data never reaches the DMs |
| `preview(ctx)` | Makes a copy with today's caps applied | Stage `PREVIEW` | The DM post shows projected amounts. Nothing is charged |
| `postDM(ctx)` | Posts the award with `award.json` and its buttons, and pings Helper and Staff | Stage `POST_DM` | From here the award is safe. In DEV and dry runs the ping uses `~` instead of `@`, so nobody is notified |
| `postPlayer(ctx)` | Posts the "pending review" summary in the session's channel | Stage `POST_PLAYER` | Players know it was sent |
| `closeSources(ctx)` | Runs the type's ending for each channel | Stage `CLOSE` | For duels: transcript, scene break, next-duel button |
| `STAGES` | The stages in order. Exported as a list of names | `close`; `/awardecho`'s options | One list, so the order is in one place. `soft` stages run after the post exists and can't stop the run |
| `showStatus(ctx, key)` | Shows the current stage in the reply | `runStage` | So the person waiting sees progress |
| `checkpoint(ctx, key)` | Stops, fails or pauses before a stage if the debug options say so | `runStage` | Testing only |
| `runStage(ctx, stage)` | Runs one stage, times it, and handles its errors | `close` | Each error report has a trace of what ran |
| `finish(ctx)` | Saves the ids of the summaries and tells the user it worked | `close` | The award was posted before those messages existed |
| `close(name, options, deps)` | Closes a session: builds `ctx`, runs the stages, reports errors, releases the locks | `index.js`, `shadow.js` | The way in. `options.until` stops after a stage (shadow mode); `deps` lets tests replace the database and prompts |

</details>

### `utilities/awards/confirm.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `confirm(ctx, ask)` | Shows the players the summary and waits for 👍 from all of them. One 👎 cancels; no answer in 30 seconds counts as yes | Stage `CONFIRM` | Players catch a wrong level before the DMs see it. Skipped for automatic and forced closes |

</details>

### `utilities/awards/prompts.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `STAFF` | Staff and Moderator roles | `askWinner` | They may answer for the players |
| `askWinner(ctx)` | A select box asking who won. → `{ p, user }`; Cancel or no answer stops the close | The duel type's `outcome` | Used when the remaining HP doesn't show a winner. A select box has room for group duels later |

</details>

### `utilities/awards/shadow.js`

Removed when the flags are (stage Za).

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `compare(old, award)` | Compares exp and level per character. → `{ same, fields }` | `shadow`, tests | Exp is compared *before* the daily cap, because the old flow applies its cap only on approval. Gold has no old amount, so it is only shown |
| `shadow(name, options, deps)` | Runs the pipeline up to `PREVIEW`, then posts the comparison in the debug channel. → `true`, `false`, or `null` if it failed | `index.js` | Proves the new maths on real duels. It never throws and uses locks of its own, so it can't disturb the old flow |

</details>

</details>

---

## 6. The duel type

<details>

### `utilities/awards/types/index.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `types` | Name → definition | `register`, `get` | |
| `register(name, def)` | Adds a type and checks its required parts | This file (`duel`, and `_echo` in DEV), tests | A mistake shows at start-up instead of when a session is closed |
| `get(name)` | A type's definition, or throws | `pipeline.close`, `approval.handle`, `shadow` | |

</details>

### What a type definition can have

<details>
<summary><b>Parts</b></summary>

| Part | Required | Meaning |
|---|---|---|
| `type`, `command` | Yes | The award type, and the command its buttons belong to |
| `gather`, `identify`, `calculate` | Yes | Read the RP, find the characters, work out rewards |
| `resolveSource`, `sources`, `lockKeys`, `validate`, `outcome`, `closeSource`, `isInvolved` | No | Extra work at the matching stage |
| `steps`, `calcSummary` | No | Text for the Calcs view |
| `pingRoles` | No | More roles to ping on the DM post |
| `render.sourceLines`, `.poolShare`, `.participantExtras`, `.extraComponents` | No | Extra lines and buttons in the embeds |
| `reassignable` | No | Whether entries can move to another character. Nothing reads it yet (S2) |

</details>

### `utilities/awards/types/duel/index.js`

1v1 duels only. A duel has two channels: the initiative is in the mechanics channel, where `/duel` is run, and the roleplay is
in its paired RP channel.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `BREAK` | The scene break message | `closeSource` | The next `/duel` searches back to it, so it can't find this duel again |
| `refusal(code, details)` | An error players can fix themselves | The stages below | They are told what to do, and no debug report is sent |
| `lenient(ctx)` | True for automatic and forced closes | `resolveSource`, `gather`, `validate` | Problems become warnings for the DMs instead of stopping |
| `resolveSource(ctx, channel)` | Checks this is a mechanics channel whose initiative has ended | Stage `RESOLVE` | |
| `gather(ctx)` | Reads the initiative log and the RP | Stage `GATHER` | `args.startId` finds a duel that is already closed, for shadow mode |
| `identify(ctx)` | Turns combatants with a level on record into entries | Stage `IDENTIFY` | The rest are companions, summons or monsters. Anything but two characters with a player each is refused |
| `validate(ctx)` | Adds warnings, and refuses too little RP | Stage `VALIDATE` | `config.FEATURES.RP_MINIMUM` turns the minimum off in DEV |
| `outcome(ctx)` | Sets the winner: the one given, the only one standing, or whoever is picked | Stage `OUTCOME` | With nobody to ask, the award goes to the DMs with Approve disabled |
| `closeSource(ctx, source)` | Transcript, scene break, summary in the RP channel, and the next-duel button | Stage `CLOSE` | Each part is tried even if another fails. The break matters most |
| `sourceLines(award)` | The RP channel with a link to where the RP starts | `render.sourceFields` | |
| `definition` | All of the above as a type | `types/index.js` | |

</details>

### `utilities/awards/types/duel/calc.js`

Reads only the award, so the same award always gives the same amounts.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `describe(p, loserLevel, xp, gold)` | One character's sums as text: `600 × 75% = 450` | `work` | The Calcs view. It shows both numbers where the exp table doesn't match the sum (loser at level 19) |
| `work(award)` | Everyone's mult, exp, gold and steps, without changing the award | `calculate`, `steps` | One calculation for both, so they can't disagree |
| `calculate(award)` | Writes the mult, exp and gold into the award | Stage `CALCULATE`, `edits.recalculate` | Can be run again at any time |
| `steps(award)` | Everyone's steps | `edits.explain` | Worked out when a DM asks, so they aren't stored |
| `calcSummary(award)` | The exp and gold pools, and whose level they come from | `edits.explain` | The top of the Calcs view |
| `poolShare(p)` | 0.75 for the winner, 0.25 for the loser | `describe`, `render.participantField` | The `(75%)` on the DM post |

</details>

### `utilities/awards/types/duel/parse.js`

Moved out of `funcsDuel.js` unchanged, except that it also reads max HP. The old flow still uses it.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `PLAYER_MATCH` | Reads a turn message: round, character, player | `parseDuel` | Links characters to players |
| `CHAR_MATCH` | Reads a combatant line: name, HP, max HP | `parseInitiative` | |
| `ROUND_MATCH`, `INIT_MATCH` | The round number, and "COMBAT ENDED" | `parseInitiative` | Only a finished initiative counts |
| `INIT_REGEX`, `GROUP_REGEX` | Messages to leave out of the transcript | `parseDuel` | `GROUP_REGEX` can miss the second of two in a row. That is an old bug, left for stage D4a |
| `getDuelData(mechChan, message)` | Finds a duel and reads it, or `null` | The duel type's `gather`, `funcsDuel`, `generateTranscript` | With a message it finds that duel, otherwise the latest |
| `parseInitiative(message)` | Rounds and combatants from the initiative post | `getDuelData`, `parseDuel` | |
| `parseDuel(messages)` | Adds who played whom, and what happened each round | `getDuelData` | |
| `generateTranscript(channel, message)` | Finds a duel and makes its transcript | Only tests | The old Transcript button used it |
| `generateTranscriptFromData(duelData)` | Makes the transcript embeds | The duel type's `closeSource`, `funcsDuel` | |

</details>

### `utilities/awards/types/_echo.js` (DEV only)

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `CAST` | Three made-up characters: normal, NPC, Level 20 | `gather` | One of each way an entry can behave |
| `gather`, `identify`, `validate`, `calculate` | A type with the least possible in it | The pipeline, through `/awardecho` and tests | Tests the shared stages without a real session |

</details>

</details>

---

## 7. The DMs' buttons

<details>

### `utilities/awards/approval.js`

Every action that changes an award goes the same way: lock the message, read a fresh `award.json`, check the action still fits,
do the work, save. That is what makes a double click harmless.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `markSources(ctx, approved)` | Adds or removes ✅ where the RP starts | `approve`, `undo` | Shows in the channel that it was approved. Soft |
| `updateIssues(award, found)` | Adds the ledger's warnings and rebuilds the ones about caps | `projected`, `approve`, `undo`, `reopen` | |
| `projected(ctx)` | The award with projected caps while it is pending | `save`, `calcs` | Never saved, or it would look like it already happened |
| `showPrivately(ctx, embeds)` | Shows embeds only to the DM who clicked | `calcs`, `inspect` | |
| `approve(ctx)` | Charges the caps, pays the RPP, posts in the XP log, adds ✅ | Approve button | The caps come first, because that is where payments are marked |
| `undo(ctx)` | Takes all of that back: the RPP first, then the caps | Undo button | The ledger won't drop an entry that is still marked as paid. Manual changes are kept for approving again |
| `reject(ctx)` | Records the rejection, and tells the players unless it is silent | Reject button | |
| `reopen(ctx)` | Puts a rejected award back up, with its rewards worked out again | Reopen button | A rejection can be a mistake |
| `note(ctx)` | Adds a note to the notes post and the XP log | Note button | |
| `change(ctx)` | Applies an override and notes it for the DMs | Override button | |
| `calcs(ctx)`, `inspect(ctx)` | Show how the amounts came about, and the award's history | Calcs and Inspect buttons | Private, and they change nothing |
| `SETTLED` | Pending, approved and rejected | `ACTIONS` | The statuses in which nothing is half done |
| `ACTIONS` | Per button: when it is allowed, what it asks, and what it runs | `handle` | A new button is one row here |
| `save(ctx)` | Saves the award and redraws its messages | `runLocked`, `recover` | The embed and the data always change together |
| `checkAllowed(award, action, name)` | Refuses an action that no longer fits | `load` | The button a DM sees may be out of date |
| `recover(ctx, marker, before)` | Cleans up after a failure | `handle` | A half-done approval is saved as it is, so clicking again continues it |
| `load(ctx, action)` | Reads a fresh award and checks it | `handle`, `runLocked` | The click carries the message as it was then |
| `runLocked(ctx, action)` | Lock, read, mark, do, save | `handle` | Approve and undo first save `applying` or `reverting`, so a crash halfway can be resumed |
| `handle(name, interaction, deps)` | Runs a click from start to finish, errors included | `index.js` | The way in |

</details>

### `utilities/awards/dmMessage.js`

The DM approval message as a whole. Closing and every action build it here.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `BUTTONS` | Which buttons each status has | `dmComponents` | |
| `dmComponents(award, command)` | The buttons, with Approve disabled if something blocks it | `dmMessage`, `approval.runLocked` | |
| `dmMessage(ctx, shown, { buttons })` | The earlier pages, and the last one with the buttons. → `{ earlier, view }` | `pipeline.postDM`, `approval.save` | A new button only has to be added once |

</details>

### `utilities/awards/ask.js`

What a button asks before it does anything. Nothing is locked while a DM is typing.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `ASK_TIME` | 4 minutes per question | `pick`, `popUp` | Three questions must fit in Discord's 15 minutes |
| `TEXT_MAX` | 850 characters for a note or reason | `textBox` | It has to fit in one embed field |
| `OPTIONS_MAX`, `ROWS_MAX`, `LABEL_MAX` | Discord's limits: 25, 5 and 45 | `askOverride`, `popUp` | |
| `withMenu(interaction, payload, use)` | Shows a private menu and always removes it | `askReason`, `askOverride` | |
| `pick(menu)` | Waits for a choice | `askReason`, `askOverride` | No answer counts as Cancel |
| `popUp(from, title, inputs)` | Shows a pop-up and waits for it | All three questions | Its id is unique, so an abandoned pop-up can't answer for a new one |
| `textBox(customId, label)` | A required text box | All three questions | |
| `askReason(ctx)` | → `{ reason, silent }` | Reject | |
| `askNote(ctx)` | → `{ text }` | Note | |
| `askOverride(ctx)` | → `{ pid, field, value, reason }` | Override | |

</details>

### `utilities/awards/edits.js`

An override is stored *next to* the calculated amount, so it can always be removed again. The daily cap still applies to it.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `fieldsFor(award, p)` | What can be changed on an entry | `ask.askOverride`, `override` | Duels have no mult to change: the result decides the reward |
| `parseAmount(field, text)` | Reads `1.5x` or `1,200`; empty means "as calculated" | `ask.askOverride` | Refuses anything unclear instead of guessing |
| `recalculate(def, award)` | Works out every amount again, with mult overrides on top | `override`, `explain`, `approval.reopen` | Starting over is what makes removing an override exact |
| `explain(def, award)` | The steps for the Calcs view, and whether the rules have changed since. → `{ summary, entries }` | `approval.calcs` | The steps aren't stored in `award.json` |
| `override(ctx)` | Sets or removes an override and notes the reason | `approval.change` | |

</details>

### `utilities/awards/notes.js`

The award's messages other than the DM post itself.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `GONE` | Discord's "already deleted" errors | `deleteMessage` | Deleting something twice isn't a problem |
| `soft(ctx, run)` | Runs something and only reports a failure | This file, `approval.js` | A missing message shouldn't block an approval |
| `deleteMessage(client, ref)` | Deletes one of our messages | `deleteLog`, `updatePosts` | |
| `logEntries(ctx)` | The XP log posts as they should look now, and whom each one pings | `postLog`, `updateLog` | |
| `postLog(ctx)` | Posts the result in the XP log, and pings the players who got a reward or have a choice to make | `approve`, `reject` | A resumed approval skips what was already sent |
| `deleteLog(ctx)` | Deletes those posts | `undo`, `reopen`, `recover` | |
| `updatePosts(ctx, refs, posts, channel)` | Edits, adds or deletes messages until they match | `updateLog`, `updateNotes`, `approval.save` | The number of pages can change |
| `updateLog(ctx)` | Shows a new note in the XP log | `approval.note` | |
| `updateNotes(ctx, source)` | Writes the notes post below the DM post | `approval.note`, `change`, `recover` | Notes can grow without making the approval post longer |

</details>

</details>

---

## 8. Saving and paying

<details>

### `utilities/awards/record.js`

The shape of an award. No Discord or database.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `SCHEMA_VERSION`, `MIGRATIONS` | The file format's version, and how to upgrade older ones | `createAward`, `check`, `migrate` | Old messages stay readable when the format changes. No upgrades exist yet |
| `createAward(…)` | A new pending award | Stage `RESOLVE` | One place that knows every field |
| `createReward(kind)` | An empty reward | `createParticipant` | |
| `createParticipant(type, …)` | A new entry with the type's reward kinds | The types' `identify` | |
| `pid(p)` | `user:char` | `ledger`, `payout`, `ask`, `edits` | Identifies an entry in the ledger |
| `effective(p, kind)` | The override if there is one, else the calculated amount | `ledger`, `payout`, `render` | An override of 0 counts too |
| `effectiveMult(p)` | The same for the mult | `ledger` | |
| `clone(award)` | A deep copy | `approval`, `edits`, `ledger`, `sparse` | |
| `diff(before, after)` | What changed, as `{ path, from, to }` | `approval.runLocked` | The history in Inspect |
| `isNum`, `isAmount`, `isId`, `oneOf`, `TYPES`, `STATUSES`, `MODES` | Small checks and allowed values | `check`, `checkParticipant` | |
| `checkParticipant(…)`, `check(award)` | Every problem with an entry, or with the whole award | `validate` | All at once, so one report shows everything |
| `validate(award)` | Throws if there is any problem | Stage `CALCULATE`, `parse`, `edits.override`, `approval.reopen` | Bad data is never saved |
| `NULLABLE` | The fields that may be `null` | `eachNullable` | |
| `eachNullable(award, visit)` | Visits each of them | `sparse`, `fillNulls` | |
| `sparse(award)` | A copy without the nulls | `store.toFile` | Keeps `award.json` short |
| `fillNulls(award)` | Puts them back | `parse` | The code can always test `=== null` |
| `migrate(award)` | Upgrades an older award | `parse` | Refuses one from a newer bot |
| `parse(json)` | Upgrade, put back the nulls, check | `approval.load`, through `store.read` | |

</details>

### `utilities/awards/entry.js`

Reading one entry. Apart from the ledger and payouts, so that the views don't depend on them.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `placeFor(award, p)` | Whether an entry is charged, pending or free, and to whom | `ledger`, `issues`, `render`, `details`, `edits` | The one place that decides it |
| `earnedMult(p)` | The mult an entry earns, reassigned or not | `ledger`, `render`, `details` | |
| `owed(p)` | The entry's own RPP plus overflow | `payout.pay`, `render.rewardLines`, `needsPing` | |
| `needsPing(award, p)` | Whether to ping the player about an approved entry: it got something, or it's an NPC or Level 20 waiting for their choice | `render.logPosts` | Players have to know there is a choice to make |

</details>

### `utilities/awards/store.js`

`award.json` on the DM message is the only copy of an award.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `FILE` | `award.json` | This file | |
| `SNOWFLAKE` | What a Discord id looks like | `pointer` | |
| `RETRY_STATUS` | Responses that mean a link expired | `read` | Discord's file links expire |
| `storeError(code, cause)` | An error with the ids involved | This file | |
| `findAttachment(message)` | The `award.json` on a message | `hasAward`, `read` | |
| `hasAward(message)` | Whether there is one | `index.js` | Decides who handles a click |
| `toFile(award)` | The award as a file | `create`, `write`, `report`, `shadow` | Made in memory; nothing is written to disk |
| `refresh(message)` | Fetches a message again | `read`, `approval.load` | Gives fresh file links |
| `download(att)` | Downloads the file | `read` | |
| `read(message, { parse })` | The award on a message | `approval.load` | Tries once more if the link had expired |
| `create(channel, award, view)` | Posts a new award | Stage `POST_DM` | The post and its data go out in one send |
| `write(message, award, view)` | Replaces the post and its data in one edit | `pipeline.finish`, `approval` | They can't get out of step |
| `remove(message, view)` | Removes the file | `testcmd_StoreSpike` and tests only | |
| `pointer` | Turns a message into `channel-message` text and back: `encode`, `fromIds`, `decode`, `fromCustomId`, `resolve` | `approval`, `notes` | `resolve` fetches saved messages. Buttons away from the DM post (S2) will carry one in their id |

</details>

### `utilities/awards/ledger.js`

How much of each daily cap a character has used. Charging or undoing the same entry twice does nothing the second time.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `isPending(contribution)` | Whether it still waits for a choice | This file, `payout.pay` | Its mult is a marker (-1) that must never be added up |
| `usedOn(day, type)` | Mult used on a day | `applyOne` | Always added up from the contributions, so there is no total that can drift |
| `locate(records, award, pid)` | Finds an entry's contribution | `applyOne`, `revert`, `find`, `markPaid` | |
| `pruneRecord(rec, now, keep)` | Drops days older than 7 days | `applyOne`, `prune` | Days with a pending entry stay |
| `writeResult(…)`, `clearResult(…)` | Write the cap result into an entry, or remove it | `apply`, `revert` | |
| `createLedger({ store, clock })` | Builds the functions below | `pipeline`, `approval`, `awardReset`, tests | Tests use a store in memory and a fixed clock |
| ↳ `update(user, change)` | Read, change, save; starts over if someone else saved first | The functions below | Two awards for one character can be approved at the same moment |
| ↳ `pick(award, pids)` | All entries, or some of them | `apply`, `revert` | |
| ↳ `isExpired(award)` | Whether its day is too old to check | `issuesFor`, `payout.reverse` | |
| ↳ `issuesFor(award)` | The warning for that | `apply`, `revert` | |
| ↳ `applyOne(award, p)` | Charges one entry | `apply` | |
| ↳ `apply(award, pids)` | Charges the award and writes the results into it | `approve`, `preview` | |
| ↳ `revert(award, pids)` | Takes it back | `undo` | Refuses while RPP is still marked as paid |
| ↳ `preview(award)` | `apply` on a copy, saving nothing | Stage `PREVIEW`, `approval.projected` | The projection uses the real code |
| ↳ `find(award, p)` | An entry's contribution | `payout` | |
| ↳ `markPaid(award, p, amount)` | Records the RPP paid | `payout` | Stops a second payment |
| ↳ `pendingIn(rec, test)`, `pendingOn(dayKey)` | Entries still waiting | `prune`; `pendingOn` only in tests | For the choices in S2 |
| ↳ `prune()` | Drops old days and empty records. → `{ overdue }` | `resetJob` | |

</details>

### `utilities/awards/ledgerStore.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `DUPLICATE_KEY` | Mongo's "already exists" error | `put` | |
| `mongoStore()` | The functions below | `createLedger` | Apart from the rules, so tests can swap it |
| ↳ `model`, `toRecord` | Load the collection on first use; make a plain record | The functions below | The file can be loaded without a database |
| ↳ `forUser(user)`, `all()` | A player's records, or everyone's | The ledger | |
| ↳ `put(rec)`, `remove(rec)` | Save or delete, only if nobody changed it since | The ledger | |

</details>

### `utilities/awards/payout.js`

The bot pays only RPP. Players record exp and gold themselves.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `dryRunPayer(log)` | Only logs the payment | `payerFor`, `createPayout` by default | DEV shares the real server, so it must never pay |
| `connectUnb()` | The UnbelievaBoat client | `unbPayer` | Made on the first payment, because it needs a token |
| `unbPayer(connect)` | Pays real RPP | `payerFor` | |
| `payerFor(config)` | The real one only if `PRODUCTION` is true and `DEV` is false | `approval.handle` | Any other config only logs |
| `createPayout({ ledger, payer })` | Builds `pay` and `reverse` | `approval.handle` | |
| ↳ `pick(award, pids)` | All entries, or some | `pay`, `reverse` | |
| ↳ `send(award, p, amount)` | One payment, with a clear error if it fails | `pay`, `reverse` | |
| ↳ `pay(award, pids)` | Pays each entry once | `approve` | Each payment is marked in the ledger straight away, so a retry doesn't pay again |
| ↳ `reverse(award, pids)` | Takes back exactly what was paid | `undo` | Runs before `ledger.revert`, which deletes the marks |

</details>

### `database/rewardLedgerSchema.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `schemaName` | `rewardLedger`, or `rewardLedger_dev` | The model | DEV has its own data |
| `reqString` | A required text field | The schemas | |
| `contribution` | One entry's share of a day | `day` | |
| `day` | A day's contributions | `schema` | |
| `schema` | One record per character, with a revision number | The model | A unique index stops two first writes from making two records |

</details>

</details>

---

## 9. Reward maths

Only numbers: no Discord, database or config.

<details>

### `rules/round.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `roundTo(value, step)` | Rounds to the nearest step | The other rules | Same formula as `utilFuncs.mround` |
| `floorTo(value, places)` | Rounds down | `gold`, `mult`, `reassign` | Same formula as `utilFuncs.precise` |
| `tidy(value)` | Removes noise like `0.30000000000000004` | `caps`, `ledger`, `details` | |

</details>

### `rules/caps.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `capsFor(type)` | A type's cap group | `unitCap`, `dayMultCap` | An unknown type throws, so a typo can't read as 0 |
| `unitCap(type, level)` | Exp per mult at a level | `exp`, `calc`, `ledger`, `details` | |
| `dayMultCap(type)` | The daily cap in mult | `ledger` | |
| `split(earned, used, dayCap)` | What fits under the cap, and what goes past it | `ledger.applyOne` | |
| `roundStep(type, kind)` | What to round to | `scale`, `exp` | Duel exp keeps exact values like 563 |
| `scale(type, kind, amount, ratio)` | Shrinks an amount to what fits | `ledger.writeResult` | Exp and gold shrink together |
| `rppFromMult(mult)` | 1000 per mult | `split`, `ledger`, `details`, `reassign` | |

</details>

### `rules/exp.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `expFromMult(type, level, mult)` | Mult → exp | `details`, `reassign`, `_echo` | |
| `multFromExp(type, level, xp)` | Exp → mult | `duelParity` | A duel's exp comes from a table, but the cap is in mult |
| `duelParity(winnerLevel, loserLevel)` | Both sides' exp, each held to their own cap | The duel type's `calc` | The same numbers as the old flow |

</details>

### `rules/gold.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `duelGoldCap(level)` | Gold cap at a level | This file, the duel type | |
| `capSum(chars, filter)` | Adds up several characters' caps | `duelGold` | |
| `duelGold(chars)` | Everyone's gold: a share of the losing side's caps | The duel type's `calc` | Already handles teams (D4) |
| `tableReward(kind, level, mult)` | Table gold or loot; `null` until the values are decided | `reassign.rewardsAt` | §16.11 |

</details>

### `rules/mult.js` and `rules/reassign.js`

For scenes and tables. They are merged because the shared code and its tests use them (§14.2).

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `singleDay`, `multiDay` | The two curves from RP length to mult | `hybrid` | |
| `hybrid(total, days, settings)` | Picks the curve and limits the result to 1 mult per day | `_echo`, `mergeMult` | The same results as `expUtils` today |
| `assertRp(rp, which)` | Throws if RP data is incomplete | `mergeRp`, `mergeMult` | |
| `mergeRp(a, b)` | Two entries' RP together | `mergeMult` | |
| `mergeMult(sourceRp, targetRp, settings)` | The extra mult a target gets | `toCharacter` | Adding two mults would overpay |
| `rewardsAt(type, level, mult)` | Every reward at a level | `edits.recalculate`, `toCharacter` | |
| `toCharacter(…)`, `takeRpp(mult)` | Give an entry to a character, or take RPP | Tests only, until S2 | |

</details>

</details>

---

## 10. What people see

<details>

### `utilities/awards/render.js`

Only reads the award and returns embeds. Nothing is paid or saved while drawing.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `UNIT` | Icon and name per reward kind | `amountText` | |
| `nameList(names, separator)` | Names in code formatting | `teamLines`, `participantField` | |
| `matchupOf(award)` | `2 v 1` for the title | `baseEmbed` | |
| `teamLines(award, p)` | Team and Defeated lines | `participantField` | Only for more than two characters (D4) |
| `amountText(kind, amount)` | Icon, amount and unit | `rewardLines`, `overrideLines` | |
| `rewardLines(award, p, pool)` | `Projected (75%): …` or `Reward (75%): …`, and the daily cap | `participantField` | |
| `overrideLines(award, p)` | What a DM changed, and from what | `participantField` | |
| `choiceLine(award, p)` | An NPC or Level 20 choice | `participantField` | Scenes and tables |
| `participantField(award, p, options)` | One character's field | The views below | |
| `sourceFields(award, hooks)` | The channels and their links | `dmPages`, `logPosts` | |
| `noteText(note)`, `notesOf(award)` | One note as text; all notes but the rejection reason | `noteFields`, `notePages`, `logPosts`, `approval.recover` | |
| `noteFields(award)` | The number of notes with a link, and the rejection reason | `dmPages` | |
| `approvalFields(award)` | Status, who decided, and the XP log link | `dmPages` | |
| `baseEmbed(award, footer)` | Title, picture, footer and time | The views | |
| `dmPages(award, hooks)` | The DM approval post | `dmMessage`, the duel type | Problems come first, "Omitted" and similar notes after the characters |
| `notePages(award, approvalUrl)` | The notes post | `notes.updateNotes` | |
| `playerPages(award, hooks)` | The "pending review" summary, without amounts | `confirm`, `pipeline`, the duel type | Amounts can still change before approval |
| `logPosts(award, hooks)` | The XP log posts | `notes.logEntries` | One per player if the session had several channels. Also lists whom to ping |

</details>

### `utilities/awards/format.js`

How single things are written.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `link(channelId, messageId)` | A Discord link | `render`, `pipeline`, `notes`, `report`, the duel type | Links are built when needed; the award keeps only ids |
| `timeText(ms)` | A time in each reader's own time zone | `render`, `details` | |
| `codeText(text)` | Text in code formatting | `render`, `details` | A backtick inside would end it early |
| `nameOf(p)` | The character's name, or `Unnamed` | This file, `render`, `issues`, `ask`, `edits` | An NPC may have no name |
| `headingOf(award, p)` | `👑 Win: Aria (10)` | `render`, `ask`, `prompts`, `details` | |
| `multText(mult)` | `0.837x` | `render`, `details`, `ask`, `edits` | |

</details>

### `utilities/awards/details.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `HISTORY_MAX`, `CHANGES_MAX` | 15 actions, 6 changes each | `inspectPages`, `historyLine` | `award.json` has them all |
| `SKIP` | Parts of the award Inspect leaves out | `historyLine` | Bookkeeping that would only be noise |
| `NO_CHANGES` | Approve and Undo, whose changes Inspect doesn't list | `historyLine` | They change many cap and payment values at once; the post and Calcs show the result |
| `capUsage(award, p)` | Daily cap used and total, in exp | `calcLines`, `render.rewardLines` | Players think in exp, not mult |
| `calcLines(award, p, explained)` | One character's steps | `calcPages` | |
| `calcPages(award, explained)` | The Calcs view | `approval.calcs` | |
| `valueText(value)`, `historyLine(award, entry)` | A changed value, and one action, as text | `inspectPages` | |
| `inspectPages(award)` | The Inspect view | `approval.inspect` | |

</details>

### `utilities/awards/issues.js`

An award stores only a code and its data. The wording is in `constants.ISSUE`, so fixing a text fixes old awards too.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `ORDER`, `CODES` | Display order by severity, then by catalog | `has`, `sorted`, `fields` | |
| `DERIVED` | Issues that follow from the award's current state | `refresh`, `linesFor` | Rebuilt instead of added, so they can't go stale |
| `add(award, code, data)` | Adds an issue once | `pipeline`, `approval`, the types | An unknown code throws |
| `clear(award, ...codes)` | Removes issues | `refresh` | |
| `has(award, severity)` | Whether there is one at least that serious | `render`, `dmMessage`, `approval.checkAllowed` | Orange embed; disabled Approve |
| `refresh(award)` | Rebuilds the derived ones | `pipeline.preview`, `approval`, `edits` | |
| `ownerOf(award, issue)` | The character it is about | `linesFor`, `fields` | |
| `visible(code, audience)` | Whether players may see it | `linesFor`, `fields` | |
| `sorted(award)` | Issues in display order | `linesFor`, `fields` | |
| `linesFor(award, p, audience)` | One character's issues | `render.participantField` | |
| `fields(award, audience, severities)` | All the others, grouped | `render` | `severities` keeps problems and notes apart |

</details>

### `utilities/awards/layout.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `FIELDS_MAX` | Discord's limit: 25 fields per embed | This file | |
| `clip(text, max)` | Shortens text, ending in … | Most views, `ask`, `prompts`, `report` | |
| `fieldsFrom(name, lines)` | Lines → as many fields as needed | `issues`, `render`, `details` | |
| `paginate(base, fields, tail)` | Fields → as many embeds as needed | `render`, `details`, `shadow` | Keeps the channel and approval state on the last page, where the buttons are |

</details>

</details>

---

## 11. Shared basics

<details>

### `utilities/awards/constants.js`

All frozen, so nothing can change a cap by accident.

<details>
<summary><b>Constants</b></summary>

| Name | Holds | Used by |
|---|---|---|
| `TYPE` | `duel`, `scene`, `table` | Everywhere |
| `STATUS` | An award's life: `pending`, `applying`, `approved`, `reverting`, `rejected`, `void` (not used yet) | `record`, `approval`, `render`, `dmMessage`, `details` |
| `KIND` | `xp`, `rpp`, `gp`, `lp` | `record`, `ledger`, `render`, `edits`, … |
| `CLOSURE` | How it was closed: `command`, `context`, `archive`, `tableClose` (tables, later) | `pipeline`, `record`, `render`, `/awardecho` |
| `CAP` | Per type and level: `EXP`, `GP`, `PARITY` (duel exp for winner and loser) and `DAY_MULT` (daily cap). Table `GP` and `LP` are `null` until decided | `rules/*`, the duel type's `calc` |
| `MULT_SETTINGS`, `MULT` | The numbers behind RP length → mult, one copy per type | `rules/mult` (passed in), `_echo` |
| `SHARE` | Duel shares: winner 75%, partial 50%, loser 25% | `gold`, the duel type's `calc` |
| `RPP` | RPP per mult: 1000 | `caps.rppFromMult` |
| `ROUND` | What each kind is rounded to. Duel exp has its own | `caps`, `gold` |
| `LEVEL` | Level 20, which levels can be given an award, and markers for NPC and skipped users | `entry`, `record`, `reassign` |
| `ASSIGN` | The choices `keep` and `rpp` | `entry`, `render` |
| `RP` | The RP minimum: 750 characters, 3 posts | The duel type's `validate` |
| `LIMIT` | Discord's text limits. `CUSTOM_ID`, `MODAL`, `MATCH` and `SPAN_DAYS` are for later stages | `layout`, `format`, `render`, `details`, `report` |
| `TIME` | 7 days in the ledger, and 30 seconds for a player prompt. `ZONE` only documents that days are local | `ledger`, `prompts` |
| `LEDGER` | The pending marker (-1), and 5 tries to save | `ledger`, the schema |
| `STAGE` | Status text per stage | `pipeline.showStatus` |
| `TEXT` | Every text people see: errors, views, instructions, menus | Most files |
| `SEVERITY` | `info`, `warn`, `block` | `issues`, `render`, `dmMessage`, `approval` |
| `ALL`, `RP_TYPES`, `issue()`, `INFO`/`WARN`/`BLOCK` | Shorthands for writing the catalog | `ISSUE` |
| `ISSUE` | Every warning and note: severity, who sees it, name, text, what to do | `issues`, `issueDef` |
| `EMBED` | Colours, severity icons and pictures | `render`, `issues`, `report`, `shadow` |
| `issueDef(code)` | `'GROUP.NAME'` → its catalog entry | `issues`, `record.check` |
| `REWARD_KINDS` | Which kinds each type gives. Duels: exp, gold, RPP | Most files |
| `deepFreeze(obj)` | Freezes everything inside an object | The export |

</details>

### `utilities/awards/delivery.js`

Where messages go and who they may ping. DEV shares the real server, so these rules are in one place.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `LOG_CHANNEL` | The XP log, or its DEV version | `notes` | |
| `dmChannelId(ctx)` | The approval channel: the real one, DEV's, or the debug channel for a dry run | `pipeline.postDM` | |
| `isQuiet(ctx)` | True in DEV and dry runs | `allowedMentions`, `pingMark` | Nobody may be pinged then |
| `allowedMentions(ctx, users)` | Which users a message may ping | `confirm`, `prompts` | The names still show |
| `pingMark(ctx)` | `@`, or `~` in a quiet run | `rolePing`, `userPing` | The text looks the same but notifies nobody |
| `rolePing(ctx, roles)` | Text that pings roles | `pipeline.postDM` | |
| `userPing(ctx, users)` | Text that pings players | `notes.postLog` | |
| `hasButtons(ctx)` | False for a dry run outside DEV | `pipeline.postDM` | Its buttons would charge and pay for real |

</details>

### `utilities/awards/errors.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `AwardError` | An error with a `code`, a `cause` for the debug report, a text for the user, and `cancel` for "nothing is broken" | Everywhere | One type, so it is handled in one place |
| `isAwardError(err)` | Whether it is one of ours | `wrap` | |
| `wrap(err, code, cause)` | Makes any error an `AwardError` | `pipeline.runStage`, `report` | |
| `describe(err)` | The error as text for the log | `report` | |

</details>

### `utilities/awards/report.js`

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `traceText(trace)` | The stages that ran, one per line | `report`, `pipeline.finish` | |
| `report(ctx, err, { quiet })` | One line to the user, and the details with `award.json` to the debug channel | `pipeline`, `approval`, `notes.soft`, `awardReset` | Never throws. A cancel isn't reported to the debug channel |

</details>

### `utilities/awards/time.js`

The only place that works out days. All times are in ms.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `DAY_KEY`, `pad`, `assertMs`, `parseKey` | Reading and checking days and times | This file | `assertMs` catches seconds passed as ms |
| `dayKey(ts)` | The day as `YYYY-MM-DD` | `record`, `ledger` | |
| `isDayKey(key)` | Whether it looks like one | `record.check` | |
| `nextReset(ts)` | The next local midnight | `resetJob`, `ledger`, `awardReset` | Correct when the clocks change |
| `daysBetween(a, b)` | Days from one to the other | `inWindow` | |
| `inWindow(key, days, now)` | Whether a day is recent enough to keep | `ledger` | |
| `dayStart(key)`, `addDays(key, n)` | Start of a day; days later | Tests only, until S2 | For choice deadlines |

</details>

</details>

---

## 12. The midnight clean-up

<details>

### `utilities/awards/resetJob.js`

Caps don't depend on it: usage is stored per day, so a new day starts at zero even if this never runs.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `createResetJob({ ledger, onError, … })` | Builds the job | `awardReset`, tests | Free of Discord, so it can be tested |
| ↳ `timer` | The waiting timeout | `plan`, `stop` | |
| ↳ `run()` | Cleans up now | `plan`, `start`, `triggerTimer` | Never throws |
| ↳ `plan()` | Plans the next midnight | `start`, and itself | A fixed 24 hours would drift when the clocks change |
| ↳ `start()` | Runs now, then every midnight | `startTimer` | Catches up on a night the bot was down |
| ↳ `stop()` | Cancels the timer | `start`, `stopTimer` | |

</details>

### `handlers/timers/awardReset.js`

**Runs in production as soon as this is merged**, whatever the flag says. While duels are in `shadow` the collection is empty,
so it finds nothing to delete.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does | Used by | Why it's needed |
|---|---|---|---|
| `job` | The running job | This file | |
| `startTimer(client)` | Starts it, and logs the next reset and the host's time zone | `bot.js` | |
| `stopTimer()` | Stops it | `startTimer` | |
| `triggerTimer()` | Cleans up now | Nothing yet | To run it by hand, as `activityUpdate` can be |

</details>

</details>

---

## 13. Changes to existing files

Only what changed is listed.

<details>

<details>
<summary><b>Changed files</b></summary>

| File | Change | Why |
|---|---|---|
| `utilities/funcsDuel.js` | The parser moved to `types/duel/parse.js`: `getDuelData`, `parseInitiative`, `parseDuel`, `generateTranscript`, `generateTranscriptFromData` and their patterns | Both flows read duels with the same code |
| ↳ `processDuel(…, onClosed)` | Calls `onClosed` with the finished duel, and always unlocks the channel | Shadow mode needs the result. Before, a crash kept the channel locked until a restart |
| ↳ `undoApproval`, `generateTranscriptFromLog` | Removed, with `DELETE_ON_UNDO` | Their buttons haven't been shown since 2022 |
| ↳ `PROMPT_REACTS`, `promptWinnerReact`, commented-out code | Removed, with `promptUserReaction` in `promptUtils.js` | Reactions were switched off, so none of it ran |
| ↳ `promptWinnerInput(…)` | `s` and `skip` cancel, and it is exported for a test | The prompt accepted them but read them as numbers, which crashed `/duel` |
| ↳ `processLockedDuel(…)` | The rest of the old `processDuel` | So the unlock can wrap all of it |
| ↳ `describeMissingPCs(duelData)` | Explains which combatants have no level, or returns `null` | Two known characters are needed even in a forced close, which could crash without them |
| ↳ `calculateExp` exported | | `test/golden` pins today's exp |
| `utilities/errorUtils.js` (new) | `describeError(error)` gives the message, each nested reason, and where in the bot it happened. Helpers: `ROOT`, `MAX`, `clip`, `describeValue`, `listReasons`, `listFrames` | discord.js errors often say only "Received one or more errors". Used by `cmd_EndDuel` |
| `utilities/mutexUtils.js` | Exports `MutexException` | `cmd_EndDuel` can tell a refusal from a fault |
| `utilities/channelUtils.js` | `getPairedRPChannel(channel)`, which returns `[]` for now | The pipeline asks it for paired channels (S4d) |
| `utilities/expUtils.js` | Exports `getTableExpCap` | Tests check that the copied cap tables still match |
| `utilities/funcsScene.js` | Exports `assignExperience` | `test/golden` pins today's scene mults |
| `utilities/utilFuncs.js` | Requires `./enums.js` relative to itself | It failed when started from another folder |
| `handlers/commands/cmd_DuelStart.js` | Counts the threads in `threadCount` | `threadcount` was never defined, so starting a duel without a thread crashed |
| `handlers/events/interactionCreate.js` | Reads `command.botPermissions` for the bot's check | It read `userPermissions`. **This affects live commands:** `/location`, `/rpthread` and the channel and area admin commands are now refused where the *bot* lacks a permission they list |
| `handlers/message/expLevelMsg.js` | Also runs in DEV | DEV needs levels to test duels |
| `config/_config.json`, `config/dev_config.json` | `FEATURES.AWARDS` (a flag per type) and `FEATURES.RP_MINIMUM` (off in DEV) | Both files need the same keys |
| `package.json`, `package-lock.json` | `test`, `smoke` and `prestart` scripts. `luxon` added | `npm start` runs the smoke check first. Nothing requires `luxon` at the moment |
| `.replit` | A "Smoke Test" workflow | Runs the smoke check and the tests with one click |

</details>

`menuConclude.js` has **no** changes. It already passed the picked message to `/duel`.

</details>

## 14. Checks and tests

<details>

### `scripts/smoke.js` (`npm run smoke`)

Loads every module and checks that every `config.x.y` in the code exists in both configs. It never logs in or connects.

<details>
<summary><b>Functions and values</b></summary>

| Name | What it does |
|---|---|
| `ROOT`, `MODULE_DIRS`, `ROOT_FILES`, `IGNORED_KEYS` | Where to look, and what to skip |
| `listFiles(dir)` | Every `.js` file in a folder |
| `blockRootFiles()` | Makes sure nothing can start the bot or deploy commands |
| `checkModules(files)` | Loads each file |
| `stripComments(source)`, `findConfigReads(file)` | Find each `config.x.y` outside comments |
| `findMissingKey(config, keys)`, `checkConfig(files)` | Look each of them up in both configs |
| `main()` | Runs it all and sets the exit code |

</details>

### Tests (`npm test`)

Helpers inside a test file aren't listed.

<details>
<summary><b>Test files</b></summary>

| File | Covers |
|---|---|
| `test/awards/pipeline.test.js` | A whole run, locks, failures, pages and pings |
| `test/awards/approval.test.js` | Every DM button, double clicks, and crashes halfway |
| `test/awards/duel.test.js` | Duel maths against the old flow, whole duels, and shadow mode |
| `test/awards/duelCommand.test.js` | Which flow the flag picks, and who handles a click |
| `test/awards/delivery.test.js` | Channels and pings of the live bot, dry runs and DEV |
| `test/awards/duelParse.test.js` | Reading Avrae's messages, and the transcript |
| `test/awards/edits.test.js` | Overrides, typed amounts, Calcs and Inspect |
| `test/awards/record.test.js`, `store.test.js` | The award's shape, and saving it |
| `test/awards/ledger.test.js`, `payout.test.js` | Daily caps, and paying exactly once |
| `test/awards/render.test.js`, `issues.test.js`, `layout.test.js` | The embeds, warnings and page breaks |
| `test/awards/constants.test.js`, `time.test.js`, `resetJob.test.js` | Cap tables match `expUtils`, day boundaries, and the midnight job |
| `test/awards/rules/*.test.js` | Each rules file |
| `test/golden/*.test.js` | The *old* code's exp and mults, so the new code can be compared with them |
| `test/errorUtils.test.js` | Error descriptions |
| `test/awards/helpers/duelHelpers.js` | The sample duel as messages: `BOT`, `log`, `urlOf`, `makeMessage`, `makeMessages`, `sceneBreak`, `makeChannel` |
| `test/awards/helpers/ledgerHelpers.js` | `memoryStore` (a ledger in memory), `makeAward`, `assign` |
| `data/tests/*.json` | Sample duels and scenes with made-up names |

</details>

</details>

## 15. Left out of the merge

These stay on `_dev_approvalUtils`.

| File | Why |
|---|---|
| `handlers/commands/testcmd_StoreSpike.js` | A test of saving awards on real messages |
| `handlers/commands/testcmd_AwardPreview.js`, `test/awards/preview.test.js` | Shows sample embeds |
| `handlers/commands/testcmd_Demo.js` (changes only) | Demo of Discord features |
| `data/duelData.json`, `data/sceneData.json` | Only the demo uses them, and the duel one has real names and ids |
| `utilities/roleplayUtils.js` (changes only) | Fixes for the table Rewards button, which waits for S1 |

## 16. Not used yet

In the code, but nothing live calls it. Kept for a later stage, or because tested shared code depends on it.

| What | For |
|---|---|
| `STATUS.VOID`, `CLOSURE.TABLE_CLOSE`, `LEVEL.SKIP`, `RP.MIN.SCENE_CHARS`, most of `LIMIT` | Scenes and tables |
| `ledger.pendingOn`, `time.dayStart`, `time.addDays` | Deadlines for NPC and Level 20 choices (S2) |
| `reassign.toCharacter`, `takeRpp`, `gold.tableReward`, the `reassignable` hook | Choices (S2) and tables (T2) |
| `render.teamLines`, the partial share in `duelGold` | Group duels (D4) |
| `store.remove` | Only the spike command and tests use it |
| `channelUtils.getPairedRPChannel` | Returns nothing until S4d |
| Issues like `SOURCE.LONG_SPAN`, `PART.*`, `CHAN.OWNED` | Scenes and tables |
