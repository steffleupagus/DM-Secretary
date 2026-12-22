# Awards code reference: Duels 1 to 13

The files the awards plan has added or changed, with their constants and functions, compared with `main` just before Duel 1 (`b9a7c84`). It
describes the code as of Duel 13, part 3 (2026-12-22).

For what is built next, see [plan_awards.md](../plan_awards.md). For the decisions behind it, see
[plan_awards_details.md](../plan_awards_details.md).

**How to read the tables**

- **Used by** names the function or file that calls it. "This file" means nothing outside the file uses it.
- In files that existed before the plan, **Status** says what the plan did: **New**, **Changed**, or **Same** (listed only to be complete). The
  numbers are the duel pieces that touched it, so "New (3, 4)" came with Duel 3 and was changed in Duel 4.
- "The cap" is the daily exp cap. "The record" is the new cap record, `rewardLedger`.
- Not listed: plain `require` lines, variables inside a function, and the single `test(...)` cases. Nor are `mod` (`process.env.mod`, which picks the
  config file) and `config` (that file), which mean the same wherever they appear.

## Contents

1. [How a duel moves through the code](#how-a-duel-moves-through-the-code)
2. [What each duel added](#what-each-duel-added)
3. [All files at a glance](#all-files-at-a-glance)
4. [New award code](#new-award-code)
5. [Database](#database)
6. [Live files that were changed](#live-files-that-were-changed)
7. [Settings](#settings)
8. [Tests](#tests)
9. [Not used today](#not-used-today)

## How a duel moves through the code

1. **Closing.** `/duel` or the message menu runs `execute` in `cmd_EndDuel.js`, which calls `processDuel` in `funcsDuel.js`. The questions on the
   way come from `prompts.js`.
2. **The award and the approval post.** `awardDuel` (`award.js`) makes the award before anything is posted: it reads the duel (`read.js`),
   checks that it is still what the players confirmed, and works out the amounts (`calc.js`). If that is refused or breaks, the duel stays
   open. Otherwise the transcript is
   posted, `sendApprovalMessage` sends the DMs their post with `award.json` on it, and the scene break closes the duel.
3. **A DM clicks a button.** `button` in `cmd_EndDuel.js` checks for the file, then `fileActions` picks the function below. A post without a file is
   from before Duel 5, and its buttons only say that it is too old.

| Button | Function | File |
|---|---|---|
| Approve, Reject | `decideDuel` | `approval.js` |
| 👑 ⏸️ 💀 🔀 (only on posts from before Duel 10) | `decideDuel`, which only gives the post the new buttons | `approval.js` |
| Edit | `editDuel` | `edit.js` |
| Undo | `undoDuel` | `undo.js` |
| Reopen | `reopenDuel` | `undo.js` |
| Note | `noteClick` | `notes.js` |
| Day Back (DEV only) | `backdateDuel` | `approval.js` |
| Break (DEV only) | `breakDuel` | `approval.js` |

**Where things are kept**

| What | Where | How long |
|---|---|---|
| The award: who, how much, changes made by hand and why, the decision, the note | `award.json` on the approval post | As long as the post |
| How much of the cap each duel used | `rewardLedger` in the database | 7 days; older days go when the record is next saved |
| An approval in progress | `rewardStatus` in the database | Until the approval is finished, or its post is deleted |

## What each duel added

Each piece with what people notice and the code behind it. The tables further down describe the code as it is **now**, so something added in one
piece may have been changed by a later one.

### Duel 1: Shadow mode

**What people notice:** nothing. After a duel is closed, the new code works it out again and posts a comparison in the debug channel.

| Code | What was done |
|---|---|
| `constants.js`, `errors.js`, `record.js`, `report.js`, `shadow.js`, `rules/`, `types/duel/` | New: reading, scoring and comparing a duel |
| `cmd_EndDuel.js`: `runShadow`, `execute` | Starts the comparison once the player has been answered |
| `funcsDuel.js`: `processDuel`, `processLockedDuel` | Hand over the finished duel through `onClosed` |
| Configs: `FEATURES.AWARDS.DUEL` | The setting that turns it on |

### Duel 2: Closing through the interaction

**What people notice:**

- When staff close a duel from the message menu, only they see the questions, and they confirm it alone. Before, everyone saw them.
- When `/duel` asks both players, a 👍 appears beside each one who has approved.
- Cancelling shows a "Duel Canceled" reply that says why.
- In DEV, `/duel` has a `private` option for testing the same duel again and again, and the DMs' post no longer pings.

**How it works:** the code used to pass the channel along and post its questions there, so they could never be private. Now it passes the
interaction (the command someone ran) and asks through that. The questions are as private as the command's own reply.

| Code | What was done |
|---|---|
| `prompts.js`: `ask`, `PING` | New. `ask` posts a question, and works out who sees it and who may answer |
| `cmd_EndDuel.js`: `execute` | Decides whether the reply is private, and passes the interaction on |
| `cmd_EndDuel.js`: `button` | Ignores clicks that don't start with `duel.`, so a 👍 on a question can't be taken for a DM's approval |
| `cmd_EndDuel.js`: `data` | The `private` option, in DEV only |
| `funcsDuel.js`: `processDuel`, `processLockedDuel`, `determineWinner`, `promptWinner`, `promptWinnerInput`, `awaitConfirmation` | Take the interaction instead of the channel and user |
| `funcsDuel.js`: `getCancelReply` | New: the "Duel Canceled" reply |
| `funcsDuel.js`: `sendApprovalMessage` | Breaks the Helper ping in DEV |
| `promptUtils.js`: `promptUserButton` | New `onAnswer` option, which shows who has answered so far |
| Removed | `run` and `select` (the old typed command), `promptWinnerReact`, `PING_PREFIX`, `PROMPT_REACTS` |

### Duel 3: A menu to pick the winner

**What people notice:**

- When the HP doesn't show who won, the bot asks with a menu instead of waiting for someone to type `1`, `2` or `c`. Chatting a number can no
  longer answer by accident.
- The question shows each character's player, level and HP, such as "HP: <12/40>".
- The menu has **Cancel**, which leaves the duel as it was, and **Abort Duel**, which ends it with no winner and no exp.

**Who can answer:** both players, whoever ran the command, and staff. From the message menu, only the moderator who ran it sees the question. The
first answer counts, and no answer in 30 seconds cancels.

| Code | What was done |
|---|---|
| `prompts.js`: `askWinner`, `STAFF` | New: the menu, and the roles that may always answer it |
| `prompts.js`: `ask` | Can put menus and buttons under a question (`components`) |
| `funcsDuel.js`: `promptWinner` | Asks with the menu, and passes on a winner, a cancel or an abort |
| `funcsDuel.js`: `abortDuel` | New: posts only the scene breaks, so the next duel can start |
| `funcsDuel.js`: `processLockedDuel` | Ends the duel there if it was aborted |
| `parse.js`: `CHAR_MATCH`, `parseInitiative` | Also read full HP, to show beside the HP left |
| `funcsDuel.js`: `processDuel` | Reads pinned messages with `fetchPins` instead of `fetchPinned` |
| `funcsDuel.js`: `promptWinnerInput` | The typed version is no longer used. It goes in Duel 13 |

### Duel 4: Player confirmation

**What people notice:**

- The 👍 / 👎 question shows each character's HP, who was left out, and what to do if something is wrong.
- The reply says what the bot is doing: gathering, waiting for an answer, closing.
- Refusals say what was missing: who was found, who has no level, and how much roleplay each player still needs.
- From the message menu there is a last question: close officially, or as a test. A test shows the result and transcript only to the moderator,
  posts nothing and leaves the duel open.
- The summary and the DMs' post show HP, and every duel embed has the duel picture.

| Code | What was done |
|---|---|
| `constants.js`: `STAGE`, `THUMB` | New: the progress texts and the duel picture |
| `prompts.js`: `showProgress` | New: shows a progress text in the reply |
| `prompts.js`: `describeHP`, `describePlayer` | New: HP, and player with HP, written the same everywhere |
| `prompts.js`: `askOfficial` | New: the "officially or as a test" question |
| `funcsDuel.js`: `awaitConfirmation`, `LEFT_OUT_HELP`, `WRONG_WINNER_INSTRUCTIONS` | HP, who was left out, and what to do |
| `funcsDuel.js`: `listCombatants`, `verifyParticipants`, `ERROR_PARTICIPANTS`, `ERROR_SETUP`, `ERROR_DM` | Refusals that list who was found and who wasn't |
| `funcsDuel.js`: `verifyRoleplay` | Says how much roleplay each player is missing |
| `funcsDuel.js`: `showTestResult`, `sendTranscript`, `sendPrivately`, `NOT_OFFICIAL` | New: the private test result, and the reason shown when nobody chose |
| `funcsDuel.js`: `processLockedDuel` | Puts the steps in order: confirm, officially or test, then post |
| `funcsDuel.js`: `sendApprovalMessage`, `closeScene` | Show the HP |

### Duel 5: The award file

**What people notice:** the same buttons and amounts. The DMs' post carries an `award.json` file, and two quick clicks can't count a duel twice. In
DEV, the last question also offers "Test with Approval".

| Code | What was done |
|---|---|
| `store.js` | New: saves and reads the file |
| `approval.js`: `sendWithAward`, `decideDuel`, `toLiveData`, `saveDecision` | New: sends the post with its file, and approves or rejects from it |
| `record.js`: `checkAward`; `constants.js`: `STATUS` | New: checks an award, and says where it stands |
| `shadow.js`: `awardDuel`, `checkDuel`, `addDetails` | New: give the award for the file |
| `funcsDuel.js`: `makeAward`; `cmd_EndDuel.js`: `hasAwardFile` | New: the two places where the live bot meets the file |

### Duel 6: The cap record

**What people notice:** the exp log shows when the cap resets. `/expcap` shows a lock on a full cap, and Staff can look at earlier days.

| Code | What was done |
|---|---|
| `ledger.js`, `ledgerStore.js`, `time.js`, `rewardLedgerSchema.js` | New: the record, its storage and its days |
| `approval.js`: `capSides`, `backdateDuel` | New: count a duel against the record; the DEV Day Back button |
| `cmd_ExpCap.js`: `fromRecord`, `addDuelsFromRecord`, `forgiveDuels`, `dayView` | New: read, reset and step through the record |
| `constants.js`: `LEDGER`, `TIME`, `CAP.DUEL.DAY_MULT`, `LAYOUT` | New: the cap's settings, and the line that makes embeds equally wide |

### Duel 7: Undo

**What people notice:** approved duels have an Undo button. An approval cut off by a restart is finished by the next click.

| Code | What was done |
|---|---|
| `undoDuel` and its helpers, now in `undo.js` and `posts.js` | New: take an approval back |
| `ledger.js`: `release` | New: gives the cap back |
| `statusStore.js`, `rewardStatusSchema.js` | New: remember how far an approval got |
| `approval.js`: `finishDecision`, `finishLeftover` | New: one last edit for the post, and finishing after a restart |
| `funcsDuel.js`: `approvalFooter`, `decisionLabel` | New: shared by approving and undoing |

### Duel 8: Reject reasons and Reopen

**What people notice:** Reject asks privately how to explain it (Explain, None, Silent or Cancel), and rejected duels have a Reopen button.

| Code | What was done |
|---|---|
| `ask.js`; `constants.js`: `ASK`, `LIMIT`, `REJECT` | New: the menu, the pop-up and their words |
| `undo.js`: `reopenDuel`, `takeBack` | New: Undo and Reopen share their steps |
| `cmd_EndDuel.js`: `fileActions`, `runFileAction` | New: one list of what each button does |

### Duel 9: The note

**What people notice:** a 📝 Note button on every post with a file. A rejection's reason is the same note.

| Code | What was done |
|---|---|
| `notes.js`; `constants.js`: `NOTE` | New: show, save and place the note |
| `store.js`: `peekAward` | New: reads the note fast enough for a pop-up |
| `funcsDuel.js`: `getApprovalButtons` | Adds the button |
| `report.js`: `reportFault` | Links to the post whose button failed, colors the call stack, and attaches the live bot's duel when there is no award yet |
| `approval.js`: `breakDuel` | New: the DEV Break button, for trying the error report |

### Duel 10: Corrections

**What people notice:** an ✏️ Edit button on waiting posts, instead of 👑 ⏸️ 💀 🔀. Staff, Moderators and Builders can pick another winner or a draw,
set someone's exp, or recalculate, and have to say why. The posts then say "Manually updated by a DM"; the reason is only in `award.json`.

| Code | What was done |
|---|---|
| `edit.js`: `editDuel`, `changeOutcome`, `setExp`, `placeMark`; `constants.js`: `EDIT` | New: ask, change the award, and mark the posts |
| `ask.js`: `askEdit`, `askWho`, `askMenu`, `popUp` | New: Edit's two menus and pop-up. The menu and pop-up code is shared with Reject and Note |
| `record.js`: `effective`, `checkAward` | An amount set by hand goes before the calculated one. The changes are checked too |
| `calc.js`: `calculate`, `lastStanding`; `exp.js`, `gold.js` | Can work out a draw. Recalculate finds the winner by HP as `read.js` does |
| `funcsDuel.js`: `sideFields`, `sideTitles`, `getApprovalButtons` | The winner's and the loser's fields can be written again, also for a draw. Edit replaces the four buttons |
| `approval.js`: `replaceButtons`, `forgetIfGone`; `approvalPostMsg.js` | Older posts get the new buttons. Deleting a post also deletes its approval in progress |

### Duel 11: Reverse corrections

**What people notice:** "Reverse Last Change" and "Clear All Changes" in Edit's menu, once a duel was changed. Staff can only take back their own
changes. The exp log post pings only players who got exp.

| Code | What was done |
|---|---|
| `reverse.js`; `constants.js`: `EDIT.REVERSE`, `EDIT.UNDO`, `EDIT.CLEAR` | New: take back the latest change, or all of them |
| `edit.js`: `clearByHand` | Keeps the exp it clears, so that Reverse can bring it back |
| `ask.js`: `askEdit` | These two need no second menu and no reason |
| `funcsDuel.js`: `postApprovedExp` | Pings only who got exp |

### Duel 12: Level Correction

**What people notice:** "Level Correction" in Edit's menu. It corrects a level for this duel only and works the exp out again. The exp log post then
reminds the player to run `!xp`.

| Code | What was done |
|---|---|
| `edit.js`: `setLevel`, `parseLevel`, `placeReminder`; `constants.js`: `EDIT.LEVEL`, `EDIT.RUN_XP` | New: the correction and its reminder |
| `reverse.js`: `afterReverse`, `reverseLatest` | Can take a level back too |

**Fixes after Duel 12**

| Code | What was done |
|---|---|
| `posts.js`: `changeReaction` | A failed reaction is only logged, and an archived thread is opened first |
| `approval.js`: `askFirst`, `decideLocked` | Reject asks before it locks the post, so an open pop-up holds up nobody |
| `funcsDuel.js`: `postApprovedExp` | A rejection has no "Log Your Rewards", and "Daily Cap" comes last |
| `edit.js`: `canEarn` | Set Exp is refused for levels that can't earn exp |
| `constants.js`: the exp table | The level 19 loser's exp is 1,225 (Duel 13 replaced the table with a sum) |

### Duel 13: The old code is removed

**What people notice:** a duel that can't be awarded stays open, and can be aborted. The approval post has no Data link any more.

| Code | What was done |
|---|---|
| `parse.js` | The reader, moved out of `funcsDuel.js` |
| `award.js`: `awardDuel`, `checkConfirmed`, `addDetails`, `postRefusal` | Takes over from `shadow.js`, which is gone with the comparison |
| `funcsDuel.js`: `closeMechanics`, `abortInstead`, `getStaysOpenReply`; `prompts.js`: `askAbort` | New: closing in a safe order, and aborting |
| `funcsDuel.js`: `calculateExp`, `approveDuel`, `postApprovedExp`, `getApprovalButtons`, `approvalFooter` | Only for posts with a file. The exp comes from `rules/exp.js` |
| `approval.js`: `decideLocked` | Refuses to finish a decision that was cut off with 👑 ⏸️ 💀 🔀, whose amounts are gone |
| `cmd_ExpCap.js`: `fromRecord` | Duels always come from the cap record |

**Removed:** the old Undo, the Data link and its reader, the typed winner question, the transcript button's code, the "DM Comment" and "Exp
reduced to" lines, the table of exp by the loser's level (now worked out from `CAP.DUEL.EXP` and `SHARE.VICTOR`), the exp tables in
`expUtils.js`, and `promptUserInput`, `promptUserInputOption` and `promptUserReaction`.

## All files at a glance

**New award code** (`utilities/awards/`)

| File | Purpose | Came with |
|---|---|---|
| [constants.js](../utilities/awards/constants.js) | Fixed values: exp and gold tables, cap settings, statuses, wording, layout | Duel 1 |
| [errors.js](../utilities/awards/errors.js) | The error for "this duel breaks a rule", as opposed to "something broke" | Duel 1 |
| [record.js](../utilities/awards/record.js) | What an award looks like, and the check that one is sound | Duel 1 |
| [report.js](../utilities/awards/report.js) | Posts faults to the debug channel | Duel 1 |
| [types/duel/award.js](../utilities/awards/types/duel/award.js) | Makes the award for a duel that is about to be closed | Duel 13, from `shadow.js` |
| [rules/exp.js](../utilities/awards/rules/exp.js) | Duel exp sums | Duel 1 |
| [rules/gold.js](../utilities/awards/rules/gold.js) | Duel gold sums (shown in `award.json` only) | Duel 1 |
| [types/duel/parse.js](../utilities/awards/types/duel/parse.js) | Finds a duel, reads Avrae's messages and makes the transcript | Moved from `funcsDuel.js` in Duel 13 |
| [types/duel/read.js](../utilities/awards/types/duel/read.js) | Reads a finished duel into an award | Duel 1 |
| [types/duel/calc.js](../utilities/awards/types/duel/calc.js) | Fills in what each character earns | Duel 1 |
| [prompts.js](../utilities/awards/prompts.js) | Questions to players and staff while a duel is closed | Duel 2 |
| [store.js](../utilities/awards/store.js) | Saves `award.json` on a post and reads it back | Duel 5 |
| [approval.js](../utilities/awards/approval.js) | Sends the post with its file, and carries out Approve and Reject | Duel 5 |
| [ledger.js](../utilities/awards/ledger.js) | Rules of the cap record: count, take back, forgive | Duel 6 |
| [ledgerStore.js](../utilities/awards/ledgerStore.js) | Loads and saves the cap record | Duel 6 |
| [time.js](../utilities/awards/time.js) | Which day a time falls on, and when the cap resets | Duel 6 |
| [statusStore.js](../utilities/awards/statusStore.js) | Loads and saves approvals in progress | Duel 7 |
| [ask.js](../utilities/awards/ask.js) | Asks DMs privately: the reject menu, Edit's menus and the pop-ups | Duel 8 |
| [undo.js](../utilities/awards/undo.js) | Undo and Reopen | Duel 7, own file in Duel 8 |
| [posts.js](../utilities/awards/posts.js) | Small helpers for finding, deleting and answering on posts | Duel 8 |
| [notes.js](../utilities/awards/notes.js) | The one note on a duel | Duel 9 |
| [edit.js](../utilities/awards/edit.js) | Changing a waiting duel by hand: the outcome, exp or a level | Duel 10 |
| [reverse.js](../utilities/awards/reverse.js) | Taking those changes back | Duel 11 |

**Database, live files and settings**

| File | Purpose | Plan's change |
|---|---|---|
| [rewardLedgerSchema.js](../database/rewardLedgerSchema.js) | Layout of the cap record | New (Duel 6) |
| [rewardStatusSchema.js](../database/rewardStatusSchema.js) | Layout of an approval in progress | New (Duel 7) |
| [funcsDuel.js](../utilities/funcsDuel.js) | Closes and approves duels on the live bot | Changed throughout |
| [cmd_EndDuel.js](../handlers/commands/cmd_EndDuel.js) | `/duel`, and every duel button | Sends each button to its code in `utilities/awards/` |
| [cmd_ExpCap.js](../handlers/commands/cmd_ExpCap.js) | `/expcap` | Reads duels from the cap record; Staff day buttons |
| [approvalPostMsg.js](../handlers/message/approvalPostMsg.js) | Cleans up after a deleted approval post | New (Duel 10) |
| [promptUtils.js](../utilities/promptUtils.js) | Shared menus, buttons and pop-ups | `promptUserButton` changed; three unused prompts removed |
| [_config.json](../config/_config.json), [dev_config.json](../config/dev_config.json) | Settings for live and DEV | `FEATURES.AWARDS.DUEL` added |

**Tests** are in `test/awards/`, with their sample duel in `data/tests/`. They are listed under [Tests](#tests).

**Documents:** `plan_awards.md` (what is built when), `plan_awards_details.md` (how each feature works, and the decisions) and
`.claude/CLAUDE.md` (working notes for Claude Code).

---

## New award code

### constants.js

Fixed values only, no functions. `test/awards/duelMaths.test.js` fails if a change here changes anyone's exp.

| Constant | Purpose | Used by |
|---|---|---|
| `CAP.DUEL.EXP` | Most exp from one duel, by level 0 to 20 | `exp.js`, `approval.js`, `edit.js`, `funcsDuel.js`, `cmd_ExpCap.js` |
| `CAP.DUEL.GP` | Most gold from one duel, by level | `gold.js` |
| `CAP.DUEL.DAY_MULT` | The daily cap, in duel limits. `1` is one full duel a day | `ledger.js`, `approval.js`, `cmd_ExpCap.js` |
| `LEDGER.RETRIES` | Tries to save a cap record that someone else keeps changing (5) | `ledger.js` |
| `LEDGER.DAYS` | Days of usage a record keeps, with today (7) | `ledger.js`, `cmd_ExpCap.js` |
| `TIME.OFFSET` | The cap's clock, from UTC. Now UTC−6 | `time.js` |
| `SHARE.VICTOR`, `SHARE.DEFEAT` | Each side's part of the exp and gold: 0.75 and 0.25. For exp, the loser gets what the winner's part leaves | `gold.js`; `SHARE.VICTOR` also `exp.js` |
| `STATUS` | `PENDING`, `APPROVED`, `REJECTED` | `record.js`, `approval.js`, `undo.js`, `edit.js` |
| `STAGE` | What the command's reply says while busy: `GATHER`, `ANSWER`, `CLOSE` | `funcsDuel.js`, `prompts.js` |
| `LIMIT.NOTE` | Longest note or rejection reason (850 characters) | `ask.js` |
| `ASK.MENU`, `ASK.TEXT` | Time a DM has for a menu (2 min) and a pop-up (10 min) | `ask.js` |
| `REJECT` | Words and options of the reject menu and its pop-up: `QUESTION`, `PLACEHOLDER`, `TITLE`, `LABEL`, `OPTIONS` | `ask.js` |
| `NOTE.BUTTON` | The 📝 Note button | `approval.js`, `funcsDuel.js` |
| `NOTE.TITLE`, `NOTE.LABEL` | The note pop-up's words | `notes.js` |
| `NOTE.FIELD` | Name of the field that shows the note | `notes.js` |
| `NOTE.AFTER` | The fields the note goes after on the approval post | `approval.js` |
| `EDIT.BUTTON` | The ✏️ Edit button | `funcsDuel.js` |
| `EDIT.QUESTION`, `EDIT.PLACEHOLDER`, `EDIT.CANCEL` | Words of the first menu, what a menu says before a pick, and the last option of every menu | `ask.js` |
| `EDIT.OUTCOME`, `EDIT.EXP`, `EDIT.LEVEL` | The three kinds of change, with the question each asks next | `edit.js` |
| `EDIT.WINNER`, `EDIT.DRAW`, `EDIT.AMOUNT_OF`, `EDIT.NO_EXP`, `EDIT.LEVEL_OF`, `EDIT.RECALCULATE` | The second menu's options | `edit.js`; `EDIT.DRAW` also `reverse.js` |
| `EDIT.TITLE`, `EDIT.LABEL`, `EDIT.AMOUNT`, `EDIT.NEW_LEVEL` | The pop-up's title, and the labels above its boxes | `ask.js`, `edit.js` |
| `EDIT.REVERSE`, `EDIT.CLEAR`, `EDIT.UNDO`, `EDIT.TAKES_BACK_ALL` | The two options for taking changes back, and what they say they will do | `reverse.js`, `edit.js` |
| `EDIT.MARK`, `EDIT.RUN_XP` | "Manually updated by a DM", and the reminder to run `!xp` | `edit.js` |
| `THUMB.DUEL` | The picture on every duel embed | `funcsDuel.js`, `cmd_EndDuel.js`, `parse.js`, `prompts.js`, `award.js`, `posts.js`, `notes.js` |
| `LAYOUT.SPACER` | An invisible line that makes every duel embed equally wide | `funcsDuel.js`, `cmd_EndDuel.js`, `parse.js`, `prompts.js`, `ask.js`, `posts.js`, `notes.js`, `edit.js` |

### errors.js

| Name | Purpose | Used by |
|---|---|---|
| `class Refusal` | An error for a duel that breaks a rule. Has a short `code`, a plain `message`, and the `award` as far as it got. Any other error counts as a fault | Thrown by `read.js` and `award.js`, caught by `award.js` |

### record.js

| Name | Purpose | Used by |
|---|---|---|
| `VERSION` | Number of the award's layout (1). Goes up if older files become unreadable | This file |
| `createAward({ type, sources })` | A new award with nobody in it | `read.js` |
| `createParticipant({ user, char, level, hp, maxHp, rp })` | One character, with rewards at 0 | `read.js` |
| `effective(p, kind)` | What a character gets before the daily cap: the amount set by hand, or else the calculated one | `approval.js`, `edit.js` |
| `checkAward(award)` | Checks an award and gives it back, or throws an error listing everything wrong. Also allows only one note, and checks the changes made by hand | `store.js` (read and save), `award.js` |

### report.js

| Name | Purpose | Used by |
|---|---|---|
| `MAX_LENGTH` | Most of an error to show in the post (3,500 characters) | This file |
| `reportFault(error, { client, type, channel, post, step, award, data })` | Logs a fault, then posts it to the debug channel with the call stack, the step and a link to the post. Attaches the award, or without one `data`. Never throws | `award.js`, `approval.js`, `undo.js`, `notes.js`, `edit.js`, `approvalPostMsg.js` |

### rules/exp.js

| Name | Purpose | Used by |
|---|---|---|
| `duelExp(winnerLevel, loserLevel, draw)` | Exp for both sides. The loser's level sets the amounts: 75% and the rest. Then each side's own level sets its limit. In a draw, both get half | `calc.js`, `funcsDuel.js` (`calculateExp`) |
| `limit(amount, level)` | Holds an amount to a level's limit, and gives it as a part of that limit (`mult`) | This file |

### rules/gold.js

| Name | Purpose | Used by |
|---|---|---|
| `duelGold(winnerLevel, loserLevel, draw)` | Gold for both sides: 75% and 25% of the loser's limit, or half each in a draw, held to each side's own limit | `calc.js` |

### types/duel/award.js

| Name | Purpose | Used by |
|---|---|---|
| `FAULT` | What whoever closed the duel is told if something broke | This file |
| `awardDuel(client, duel, details)` | Reads the duel, checks it and works it out. Gives `{ award }`, or `{ problem }`, the reason why there is none. Never throws | `funcsDuel.js` (`processLockedDuel`) |
| `checkConfirmed(award, duel)` | Refuses the duel if a character, a level or the winner isn't what the players confirmed | This file |
| `addDetails(award, duel, details)` | Adds the closing time, RP amounts and roleplay. `funcsDuel.js` adds the transcript once it is posted | This file |
| `postRefusal(client, duel, refusal)` | Tells the debug channel why a duel was refused, with the award so far and the duel as it was confirmed | This file |

### types/duel/parse.js

Moved from `funcsDuel.js` in Duel 13.

| Name | Purpose | Used by |
|---|---|---|
| `PLAYER_MATCH`, `CHAR_MATCH`, `ROUND_MATCH`, `INIT_REGEX`, `INIT_MATCH`, `GROUP_REGEX` | Patterns for reading Avrae's posts: whose turn, a character's name and HP, the round, initiative, combat ended, groups | This file |
| `SEARCH_LIMIT` | How many messages to search for a duel: 1000 | This file |
| `getDuelData(mechChan, message)` | Finds the duel's messages and reads them | `processLockedDuel`, `read.js` |
| `parseInitiative(message)` | Reads the characters, HP and rounds from the initiative post | This file |
| `parseDuel(messages)` | Reads each turn and action | This file |
| `generateTranscriptFromData(duelData)` | Builds the transcript's pages | `sendTranscript` |

### types/duel/read.js

| Name | Purpose | Used by |
|---|---|---|
| `readDuel({ channel, startId, knownWinner })` | Reads a finished duel into an award, without amounts. Throws a `Refusal` if it can't be awarded | `award.js` |
| `identify(combatant)` | Turns a combatant into a character, or `null` without a level on record | This file |
| `checkParticipants(award)` | Refuses anything but two characters with two different players | This file |
| `setWinner(participants, knownWinner)` | Marks who won: the only one standing, otherwise the winner already chosen | This file |

### types/duel/calc.js

| Name | Purpose | Used by |
|---|---|---|
| `calculate(award)` | Clears old amounts, then fills in both characters' exp and gold. Nobody earns anything without a winner. Leaves exp set by hand alone | `award.js`, `edit.js`, `reverse.js` |
| `lastStanding(participants)` | The only character still standing, or `null` if the HP can't tell | `read.js`, `edit.js` |
| `setReward(p, mult, xp, gp)` | Writes one character's three amounts | This file |

### prompts.js

Questions go through the command's interaction, so a private command asks privately.

| Name | Purpose | Used by | Came with |
|---|---|---|---|
| `STAFF` | Roles that may answer besides the players: Staff and Moderator | This file | Duel 3 |
| `PING` | Start of a ping. Broken on purpose in DEV, so nobody is pinged | This file | Duel 2 |
| `showProgress(interaction, stage)` | Shows what the bot is doing in the command's reply | `funcsDuel.js`, this file | Duel 4 |
| `describeHP(character)` | "HP: 12/40" for an embed | `funcsDuel.js`, this file | Duel 4 |
| `describePlayer(character)` | The player and their HP | `funcsDuel.js`, this file | Duel 4 |
| `ask(interaction, players, embed, components)` | Posts a question. Gives the message and who may answer | `funcsDuel.js`, this file | Duel 2 |
| `askWinner(interaction, players, characters)` | The winner menu, with Cancel and Abort Duel. Gives `{ index }`, `{ aborted }` or `{ canceled }` | `funcsDuel.js` (`promptWinner`) | Duel 3 |
| `askAbort(interaction, players, problem)` | Says why a duel can't be closed, and offers to abort it. Gives the id of whoever did, or `null` | `funcsDuel.js` (`abortInstead`) | Duel 13 |
| `askButton(interaction, players, embed, buttons)` | Asks with buttons, and removes the question afterwards | `askOfficial`, `askAbort` | Duel 13 |
| `answersFrom(users)` | Which clicks count: the given people and staff. Others are told they can't answer | `askWinner`, `askButton` | Duel 13 |
| `askOfficial(interaction)` | From the message menu: close for real, as a test, or (DEV) as a test with approval | `funcsDuel.js` (`processLockedDuel`) | Duel 4 |

### store.js

| Name | Purpose | Used by |
|---|---|---|
| `FILE` | The file's name, `award.json` | This file |
| `DATA_FILE` | The file's name when there is no award yet, `data.json` | `award.js`, `report.js` |
| `toFile(award, name)` | The award as a file to attach. `name` is `award.json` unless given | `approval.js`, `award.js`, `report.js`, this file |
| `hasAward(message)` | Whether a post has an award file | `cmd_EndDuel.js`, `approval.js` |
| `readAward(message)` | Gets the post fresh and reads its award. For anything that changes it | `approval.js`, `undo.js`, `notes.js`, `edit.js` |
| `peekAward(message)` | Reads the award without getting the post again. Faster, and only for showing | `notes.js` |
| `download(post)` | Downloads the file and checks it | This file |
| `saveAward(message, award, view)` | Saves the file and the post's text in one edit | `approval.js`, `undo.js`, `notes.js`, `edit.js` |

### approval.js

| Name | Purpose | Used by |
|---|---|---|
| `APPROVE`, `REJECT` | Ids of the two buttons that decide a duel, `duel.approve` and `duel.decline` | This file |
| `PREFIX` | What every duel button's id starts with, `duel.` | This file |
| `UNDO_ROW`, `REOPEN_ROW` | Buttons on an approved and on a rejected post. Both include Note | This file (`finishDecision`) |
| `REFUSAL` | What the DM is told when a click can't go through | This file |
| `buttonRow(label, custom_id)` | Makes a row with one ↩️ button and Note | This file |
| `sendWithAward(dmChannel, post, { client, channel, award })` | Sends the approval post with its file. Gives `null` if it can't, and the duel stays open | `funcsDuel.js` (`sendApprovalMessage`) |
| `decideDuel(interaction)` | Approve and Reject. Reject asks first (`askFirst`), then the duel is decided (`decideLocked`) | `cmd_EndDuel.js` (`fileActions`) |
| `askFirst(interaction)` | Asks how to explain a rejection, before the post is locked. Gives `null` if there is nothing left to do | This file (`decideDuel`) |
| `decideLocked(interaction, { answer, seenAt })` | Approves or rejects under the lock. Keeps a progress record, so a restart can't post or count twice | This file (`decideDuel`) |
| `replaceButtons(message, award)` | Gives a post from before Duel 10 the new buttons and footer, instead of deciding it | This file (`decideLocked`) |
| `forgetIfGone(client, message, status)` | After a failed decision: deletes its progress record if the post is gone | This file (`decideLocked`) |
| `finishLeftover(client, award, record, status)` | Finishes an approval that stopped right after its last edit | This file |
| `backdateDuel(interaction)` | DEV only: moves a waiting duel's closing time back a day | `cmd_EndDuel.js` (`fileActions`) |
| `capSides(award, awardId, button, sides)` | Counts both sides against the cap record, and lowers their exp to what fits. A rejection counts nothing | This file |
| `breakDuel(interaction)` | DEV only: breaks on purpose, to try the error report. Changes nothing | `cmd_EndDuel.js` (`fileActions`) |
| `dayName(key)` | A cap day as "Dec 14" | This file (`backdateDuel`) |
| `toLiveData(award)` | The award in the shape `approveDuel` takes | This file |
| `finishDecision(message, award, click, view, result)` | The post's last edit: decision, file, note and new buttons together | This file |
| `saveDecision(award, click, result)` | Writes the status, the decision and each character's final exp on the award | This file |

### undo.js

| Name | Purpose | Used by |
|---|---|---|
| `TAKE_BACK` | For Undo and Reopen: the status each works on, and what the DM is told | This file |
| `undoDuel(interaction)` | Undo on an approved duel | `cmd_EndDuel.js` (`fileActions`) |
| `reopenDuel(interaction)` | Reopen on a rejected duel | `cmd_EndDuel.js` (`fileActions`) |
| `takeBack(interaction, kind)` | The work behind both: frees the cap (Undo only), deletes the exp log post, removes the reaction, restores the post. The note stays | This file |
| `pendingView(message, award)` | The approval post as it was before the decision | This file |

### notes.js

| Name | Purpose | Used by |
|---|---|---|
| `LOG_FIELD` | The exp log's "Log Your Rewards" field. The note goes above it. A rejection's post doesn't have it, so the note goes last there | This file |
| `REFUSAL` | What the DM is told when a note isn't saved | This file |
| `noteClick(interaction)` | The Note button: shows the note in a pop-up, then saves what is sent | `cmd_EndDuel.js` (`fileActions`) |
| `saveNote(click, answer, text, seenAt)` | Saves the note on the approval post and the exp log post. Refuses if someone else changed it meanwhile | This file |
| `noteOf(award)` | The note, or `undefined` | `approval.js`, this file |
| `setNote(award, note)` | Replaces or removes the note on an award | `approval.js` (a rejection's reason), this file |
| `placeNote(embed, award, after)` | Gives a new embed with the note in its place: after the fields named in `after`, or above "Log Your Rewards" | `approval.js`, this file |

### edit.js

Every change is kept in the award's `corrections`: who, when, what, from, to and why. An award nobody changed has none.

| Name | Purpose | Used by |
|---|---|---|
| `MAX_LEVEL` | The highest level a character can have (20) | This file |
| `EDITORS` | Roles that may edit: Staff, Moderator and Builder | This file |
| `REFUSAL` | What the DM is told when nothing was changed | This file |
| `editDuel(interaction)` | The Edit button: asks what to change, then locks the post, reads it again and saves | `cmd_EndDuel.js` (`fileActions`) |
| `whyNot(message, award)` | Why a duel can't be changed now: it is decided, or a decision was cut off. Otherwise `null` | This file |
| `makeChange(award, answer, amount, user)` | Does what was picked. Gives `false` if it was like that already | This file |
| `canEarn(participant)` | Whether a level can earn exp from duels. Levels 0 to 2 can't | This file |
| `kindsFor(award)` | What Edit's menus offer for this duel | This file |
| `parseExp(text)`, `parseLevel(text)` | Read a typed number, and refuse anything unclear | This file |
| `changeOutcome(award, chosen, why, recalculating)` | Another winner, a draw, or Recalculate. Works the exp out again and clears exp set by hand | This file |
| `setExp(award, chosen, amount, why)` | Sets one character's exp by hand, or goes back to the calculated amount | This file |
| `setLevel(award, chosen, level, why)` | Corrects a level for this duel, works the exp out again and clears exp set by hand | This file |
| `clearByHand(award)` | Clears exp set by hand, and gives back what it was, for Reverse | This file |
| `addCorrection(award, correction)` | Adds a change to the list | This file |
| `editedPost(embed, award)` | The approval post after a change | This file |
| `placeMark(embed, award)` | Adds "Manually updated by a DM", or takes it out once nothing is changed any more | `approval.js` (exp log post), this file |
| `placeReminder(embed, award)` | Adds "run `!xp`" under a character whose level was corrected | `approval.js` (exp log post) |

### reverse.js

A change that is taken back is deleted from `corrections`.

| Name | Purpose | Used by |
|---|---|---|
| `ANYONES` | Roles that may take back someone else's changes: Moderator and Builder | This file |
| `reverseKinds(award)` | The two menu options, or none if the duel wasn't changed | `edit.js` |
| `afterReverse(change)` | What taking back the latest change will do, in a few words | This file |
| `mayReverse(member, userId, changes)` | Whether someone may take these changes back | `edit.js` |
| `reverseLatest(award)` | Takes back the latest change, and brings back exp set by hand that it had cleared | `edit.js`, this file |
| `clearAll(award)` | Takes back every change, the latest first | `edit.js` |
| `restoreOutcome(award, outcome)` | Puts an earlier winner or draw back, and works the exp out again | This file |
| `setOverride(participant, amount)` | Sets exp by hand, or goes back to the calculated amount | This file |
| `find(award, char)` | The character with this name. Stops if there is none | This file |

### ask.js

| Name | Purpose | Used by |
|---|---|---|
| `askRejection(interaction, type, note)` | The private reject menu. Gives `{ reason, silent }`, or `null` if cancelled or not answered | `approval.js` (`askFirst`) |
| `askEdit(interaction, kinds)` | Edit's first menu: what to change. Gives `{ what, who, reason, amount }`, or `null` | `edit.js` (`editDuel`) |
| `askWho(interaction, kind)` | Edit's second menu, for whom, then the pop-up for the reason and, if needed, a number | This file (`askEdit`) |
| `askEditMenu(interaction, id, text, options, next, placeholder)` | One of Edit's menus, with Cancel at the end | This file |
| `askMenu(interaction, question, next)` | Shows a private menu, waits for a pick, and takes the menu off again | This file |
| `askText(from, { title, label, max, value, required })` | A pop-up with one text box. Gives `{ interaction, text }`, or `null` | `notes.js`, this file |
| `popUp(from, title, boxes)` | Shows any pop-up and waits until it is sent | This file |

### posts.js

| Name | Purpose | Used by |
|---|---|---|
| `REFUSAL` | Messages every button shares: `BUSY`, `FAILED`, and `COPY`, which gives back what the DM typed | `approval.js`, `undo.js`, `notes.js`, `edit.js` |
| `fetchMessage(client, { channel, id })` | Gets a message, or `null` if it was deleted | `approval.js`, `notes.js`, this file |
| `deleteMessage(client, where)` | Deletes a message, if it is still there | `undo.js` |
| `addReaction(client, where, emoji)` | Puts the bot's reaction on a message | `funcsDuel.js`, `approval.js` |
| `removeReaction(client, where, emoji)` | Takes the bot's reaction off a message | `undo.js` |
| `changeReaction(client, where, change)` | The work behind both: opens an archived thread first, and only logs a failure | This file |
| `tell(interaction, text)` | Answers the DM who clicked | `approval.js`, `undo.js`, `notes.js`, `edit.js` |

### ledger.js

Usage is added up from each duel's entry every time, never stored as a total. It is kept as a part of the cap, where `1` is one full duel cap.

| Name | Purpose | Used by |
|---|---|---|
| `tidy(mult)` | Rounds away tiny errors from adding fractions | This file |
| `usedOn(day, type)` | How much of a type's cap a day's awards used | This file. Also exported, but nothing imports it |
| `dayCap(type)` | A type's daily cap. Throws for an unknown type | This file |
| `prune(rec, now, keep)` | Takes out days older than `LEDGER.DAYS` | This file |
| `createLedger({ store, clock })` | Makes the cap record object with the functions below. Tests pass their own store and clock | `approval.js`, `undo.js`, `cmd_ExpCap.js` |

What `createLedger` gives:

| Function | Purpose | Used by |
|---|---|---|
| `charge({ awardId, type, closedAt, entries })` | Counts an award on the day it was closed. Doing it twice changes nothing | `approval.js` (`capSides`) |
| `release({ awardId, type, closedAt, entries })` | Takes an award back out | `undo.js` (`takeBack`) |
| `usedOnDay(user, type, key)` | How much each of a player's characters used on a day | `cmd_ExpCap.js` (`addDuelsFromRecord`) |
| `forgive(user, char)` | Gives a character today's cap back, keeping the entries | `cmd_ExpCap.js` (`forgiveDuels`) |
| `update(user, char, change)` | Reads, changes and saves a record, trying again if someone saved in between | Inside `createLedger` only |

### ledgerStore.js

| Name | Purpose | Used by |
|---|---|---|
| `DUPLICATE` | The database's error code for a second record (11000) | This file |
| `mongoStore()` | Gives the three functions below, on the database | `ledger.js` |
| `get(user, char)` | A character's record, or a new empty one | `ledger.js` (`update`) |
| `forUser(user)` | All of a player's records | `ledger.js` (`usedOnDay`) |
| `put(record)` | Saves a record. Gives `false` if someone saved it since it was read | `ledger.js` (`update`) |

### statusStore.js

| Name | Purpose | Used by |
|---|---|---|
| `FIELDS` | The fields a progress record can have | This file |
| `mongoStatus()` | Gives the four functions below, on the database | `approval.js`, `undo.js`, `notes.js`, `edit.js`, `approvalPostMsg.js` |
| `get(awardId)` | A post's approval in progress, or `null` | `decideLocked`, `backdateDuel`, `saveNote`, `whyNot` |
| `start({ awardId, action, by, at, reason, silent })` | Starts one, from the first click | `decideLocked` |
| `note(awardId, fields)` | Saves what a step has done, such as the exp log post. Not the DMs' note | `decideLocked` |
| `remove(awardId)` | Deletes it once finished | `decideLocked`, `finishLeftover`, `forgetIfGone`, `approvalPostMsg.js` |

### time.js

| Name | Purpose | Used by |
|---|---|---|
| `DAY_MS` | One day in milliseconds | `cmd_ExpCap.js`, this file |
| `checkMs(ms)` | Throws unless a time is in milliseconds | This file |
| `toServerClock(ms)` | A real time on the server clock that `funcsDuel.js` uses | `approval.js`, `undo.js`, this file |
| `fromServerClock(serverMs)` | The same, back to the real time | `award.js` (`addDetails`) |
| `dayKey(ms)` | The cap day a time falls on, as `YYYY-MM-DD` | `ledger.js`, `approval.js`, `cmd_ExpCap.js`, this file |
| `nextReset(ms)` | When the cap next resets | `approval.js`, `cmd_ExpCap.js` |
| `age(key, now)` | How many days old a day is | `ledger.js` (`prune`) |

---

## Database

Both files have `schemaName` (the table's name, with `_dev` added in DEV), `reqString` (shorthand for a required text) and `schema` (one whole
record). Each exports its database model.

### rewardLedgerSchema.js

One record per character. Loaded only by `ledgerStore.js`.

| Constant | Purpose |
|---|---|
| `contribution` | One award's share of a day: `awardId`, `pid`, `ledger`, `appliedMult`, `prevMult`, `forgiven`, `at` |
| `day` | One day's contributions |
| `schema` | `user`, `char`, `rev` (goes up with every save) and `days`. Only one record is allowed per player and character |

### rewardStatusSchema.js

One record per approval post, while a click is being carried out. Loaded only by `statusStore.js`.

| Constant | Purpose |
|---|---|
| `place` | A Discord message: `channel` and `id` |
| `schema` | `awardId`, `action`, `by`, `at`, `log`, `reason`, `silent`. Only one record is allowed per post |

---

## Live files that were changed

### funcsDuel.js

**Constants.** All are used only in this file.

| Constant | Purpose | Status |
|---|---|---|
| `DEBUG`, `Debug` | Whether the bot runs in DEV. The same value twice | Same |
| `MIN_CHARS`, `MIN_POSTS` | Least roleplay per player: 750 characters and 3 posts. 0 in DEV | Same |
| `DUELTITLE`, `DUELXPTITLE` | Titles of the summary and approval posts, and of the exp log post | Same |
| `ERROR_WRONG_CHANNEL`, `ERROR_RP_CHANNEL`, `ERROR_ACTIVE_DUEL`, `ERROR_PROCESS_DUEL`, `ERROR_NO_MECH`, `ERROR_NO_DUEL`, `ERROR_NO_RP` | Refusals when closing: wrong channel, duel still active, already being processed, no channel, no duel, no roleplay | Same |
| `ERROR_PARTICIPANTS` | Refusal when it wasn't a 1v1 | Changed (4) |
| `ERROR_NOT_SENT` | Refusal when the approval post couldn't be sent | New (13) |
| `ERROR_SETUP` | Advice to run `!setup` | Changed (4) |
| `ERROR_DM` | "Contact a DM on Duty", added to refusals | New (4) |
| `LEFT_OUT_HELP` | Says that leaving out companions, summons and monsters is fine | New (4) |
| `CONFIRM_INSTRUCTIONS`, `REFRESH_INSTRUCTIONS`, `CONFIRM_FOOTER` | Words of the 👍 / 👎 question | Same |
| `WRONG_WINNER_INSTRUCTIONS` | What to do if the winner or HP looks wrong | New (4) |
| `NOT_OFFICIAL` | Reason shown when nobody chose how to close the duel | New (4) |
| `dmPingChannel` | Channel for approval posts: the debug one in DEV | Same |

**Closing a duel**

| Function | Purpose | Used by | Status |
|---|---|---|---|
| `processDuel(interaction, message)` | Closes the latest duel: checks the channels, locks, and always unlocks | `cmd_EndDuel.js` | Changed (1, 2, 3, 13) |
| `processLockedDuel({...})` | All the steps in between, from reading the duel to the summary | `processDuel` | Changed (1 to 5, 13) |
| `closeMechanics(mechChan, dmPost)` | Sends the scene break that closes the duel. If that fails, deletes the approval post again | `processLockedDuel` | New (13) |
| `consolidateData(duelData, rpData)` | Adds levels, players and roleplay amounts | `processLockedDuel` | Same |
| `verifyParticipants(duelData)` | Checks for two players and two characters, and drops everyone else. Also holds from the message menu | `processLockedDuel` | Changed (4, 13) |
| `listCombatants(chars)` | Lists who was found and who has no level, for a refusal | `verifyParticipants` | New (4) |
| `verifyRoleplay(duelData)` | Checks for enough roleplay, and says what is missing | `processLockedDuel` | Changed (4) |
| `determineWinner(duelData, interaction)` | Finds the winner by HP, or asks | `processLockedDuel` | Changed (2) |
| `promptWinner(duelData, interaction)` | Asks with the winner menu | `determineWinner` | Changed (2, 3) |
| `calculateExp(duelData)` | Both sides' exp for the posts, from `duelExp`, and the closing time | `processLockedDuel` | Changed (13) |
| `cleanData(duelData)` | Keeps only what the posts need | `processLockedDuel` | Same |
| `awaitConfirmation(interaction, duelData, characters, leftOut)` | The 👍 / 👎 question, with HP and who was left out | `processLockedDuel` | Changed (2, 4, 6) |
| `closeScene(duelData, characters)` | Makes the Duel Complete summary | `processLockedDuel` | Changed (4, 6) |
| `showTestResult(interaction, duelData, sides)` | Ends a test: shows the result to the person who ran it | `processLockedDuel` | New (4, 6) |
| `abortDuel({ rpChan, mechChan, isTest, user })` | Ends a duel with no winner and no exp | `processLockedDuel` | New (3, 4, 6) |
| `getCancelReply(reason)` | The "Duel Canceled" reply | `processLockedDuel` | New (2, 4, 6) |
| `abortInstead({ interaction, rpChan, mechChan, duelData }, problem)` | Says why, and offers to abort a duel that can't be closed | `processLockedDuel` | New (13) |
| `getStaysOpenReply(problem)` | The "Duel Not Closed" reply, for a duel that can't be awarded | `processLockedDuel` | New (13) |
| `resetDuelButton(rpChan)` | Posts the scene break and the Start New Duel button | `processLockedDuel`, `abortDuel`, `cmd_DuelStart.js` | Same |

**The approval post**

| Function | Purpose | Used by | Status |
|---|---|---|---|
| `sendApprovalMessage(duelData, guild, characters, award, isTest)` | Builds and sends the DMs' post, with its buttons and the award file | `processLockedDuel` | Changed (2, 4 to 7, 13) |
| `approvalFooter(logDate)` | Footer of a waiting post | `sendApprovalMessage`, `approval.js`, `undo.js` | New (7) |
| `sideFields(winner, loser, draw)` | The approval post's first two fields: who won and lost, with exp, RP and HP | `sendApprovalMessage`, `edit.js` | New (10) |
| `sideTitles(winner, loser, draw)` | The names of those fields: Win, Loss or Draw, the character and the level | `sideFields`, `postApprovedExp` | New (10) |
| `getApprovalButtons()` | The buttons of a waiting post: Approve, Reject, Edit and Note. DEV adds a last row with Day Back and Break | `sendApprovalMessage`, `approval.js`, `undo.js` | Changed (6, 9, 10, 13) |
| `getExpField(record, includeXP, includeRP, ownLine)` | A player's ping and exp line | `sendApprovalMessage`, `showTestResult`, `postApprovedExp` | Changed (7) |

**Approving and undoing**

| Function | Purpose | Used by | Status |
|---|---|---|---|
| `approveDuel(duelLogMessage, user, subCommand, duelData, capSides, finish, progress)` | Applies the decision and the cap, then posts the exp log | `approval.js` | Changed (5 to 10, 13) |
| `postApprovedExp(message, duelData, user, finish, progress)` | Posts the exp log, marks the approval post and adds the reaction | `approveDuel` | Changed (4 to 11, 13) |
| `decisionLabel(subCommand)` | Each button's emoji and words. Still has 👑 ⏸️ 💀 🔀, so that a duel approved with one can be undone | `postApprovedExp`, `approval.js`, `undo.js` | New (7) |

**The transcript**

| Function | Purpose | Used by | Status |
|---|---|---|---|
| `sendTranscript(duelData, send)` | Sends the transcript's pages in order, and gives the first | `processLockedDuel`, `showTestResult` | New (4) |
| `sendPrivately(interaction, post)` | Sends something only the person who ran the command sees | `processLockedDuel`, `showTestResult` | New (4) |

**Removed:** `promptWinnerReact`, `PING_PREFIX` and `PROMPT_REACTS`, and in Duel 13 everything listed there.

### cmd_EndDuel.js

| Name | Purpose | Used by | Status |
|---|---|---|---|
| `execute(interaction, message)` | Runs `/duel`, or a duel closed from the message menu | Discord, `menuConclude.js` | Changed (1, 2, 13) |
| `button(interaction)` | Sends every duel button to the right code, and says so if a post is too old | Discord, through `interactionCreate.js` | Changed (2, 5 to 8, 13) |
| `fileActions` | Which function each button on an approval post runs, and whether it opens a pop-up (`popup`) or is DEV only (`dev`) | `button`, tests | New (8 to 10) |
| `NO_FILE` | What a DM is told who clicks a button on a post without a file | `button` | New (13) |
| `runFileAction(interaction, action)` | Answers the click privately, unless it opens a pop-up, then runs the action | `button` | New (8) |
| `data` | The command's definition. DEV also has a `private` option | Discord | Changed (2) |
| `requiredRoles` | Who may use the command in DEV | This file | Same |

**Removed:** `run` and `select`, from the old typed command.

### cmd_ExpCap.js

| Name | Purpose | Used by | Status |
|---|---|---|---|
| `staffRoles` | Roles that see the Staff controls | This file | Same |
| `typeEmoji` | The types shown, with their emoji | `updateEmbed` | Same |
| `execute(interaction)` | Runs `/expcap` | Discord | Same |
| `getChars(user)` | A player's characters, highest level first | `getExpData`, `updateEmbed` | Same |
| `getExpData(user, chars, ago)` | Each character's exp against the caps, for a day | `updateEmbed` | Changed (6) |
| `fromRecord(type)` | Whether a type is counted in the cap record: only duels so far | `updateEmbed` | New (6, 13) |
| `addDuelsFromRecord(user, data, ago)` | Fills in duel exp from the cap record | `getExpData` | New (6) |
| `forgiveDuels(user, char)` | Gives a character today's duel cap back | `handleInteraction` | New (6) |
| `updateEmbed(interaction, user, staff, subcmd, ago)` | Shows the view and its buttons | `execute`, `handleInteraction` | Changed (6) |
| `dayView(ago, prefix)` | Staff's Prev, Today and Next buttons, and which day is shown | `updateEmbed` | New (6) |
| `handleInteraction(interaction)` | Handles the buttons and the menu | Discord | Changed (6) |
| `data`, `userPermissions` | The command's definition; `userPermissions` isn't used | Discord | Same |
| `cleanup()` | Counts expired cap entries in the log | Nothing | Same |

### approvalPostMsg.js

In `handlers/message/`. New in Duel 10. The bot asks it about every deleted message, through `messageDelete.js`.

| Name | Purpose | Used by |
|---|---|---|
| `APPROVALS` | The channel the approval posts are in | This file |
| `shouldHandle(client, message)` | Whether the message was in that channel | `messageHandlers.js` |
| `handleDelete(client, message)` | Deletes the post's approval in progress, if it has one. The cap record stays as it is | `messageHandlers.js` |

### promptUtils.js

Shared by the whole bot. The plan changed `promptUserButton`: it can show who has answered so far (`onAnswer`), and a failed update of
the prompt no longer stops it. Duel 13 removed three prompts that nothing used any more. Times are in milliseconds, although some older comments in the file say seconds.

**Constants**

| Constant | Purpose | Used by |
|---|---|---|
| `dmRoles` | Staff and Moderator, who may always answer | This file |
| `Time` | Waiting times: `Extended` (just under 15 min), `Long` (5 min), `Std` (30 s), `Short` (10 s), `Debug` (1 ms) | `prompts.js`, `funcsDuel.js`, scenes, tables, others |
| `PROMPT_TIME`, `INTERACT_TIME`, `MODAL_INPUT_TIME` | Default waits for typing, buttons and pop-ups | This file |
| `defaultArgs` | Defaults for `collectComponents` | This file |
| `textInputDefaults` | Defaults for `createTextInput` | This file |

**Functions**

| Function | Purpose | Used by | Status |
|---|---|---|---|
| `promptUserButton(...)` | Asks several users with buttons, and waits for all of them or the first "no" | `funcsDuel.js` | Changed (2) |
| `promptUserPing(...)` | Waits for someone to ping a user | Scenes, tables | Same |
| `promptModal(...)` | Shows a pop-up and waits for it | Scenes, tables, `cmd_Guild.js`, `cmd_Look.js` and others | Same |
| `createButtonRow(options)` | Makes a row of buttons | Awards, duels, scenes, tables, most commands | Same |
| `createSelectRow(...)` | Makes a menu | `ask.js`, `prompts.js`, `cmd_ExpCap.js`, scenes, tables, others | Same |
| `createSelectOption(label, description, value)` | Makes one menu option | `cmd_ExpCap.js`, scenes, tables, others | Same |
| `createTextInput(args)` | Makes a pop-up's text box | `ask.js`, `cmd_Look.js` | Same |
| `createTextInputRow(...)` | The older version of the same | `cmd_Guild.js`, scenes, tables | Same |
| `addComponentRows(message, rows)` | Puts buttons or menus on a message | `promptUserButton` | Same |
| `collectSelectInteractions(...)` | Waits for a menu choice | `cmd_Guild.js` | Same |
| `collectButtonInteractions(...)` | Waits for a button on a command's reply | `cmd_Guild.js` | Same |
| `collectButtonPrompt(...)` | Waits for a button on a message | `collectButtonInteractions` | Same |
| `collectAllInteractions(...)` | Waits for a button or a menu | `cmd_Table.js`, scenes, tables, `roleplayUtils.js` | Same |
| `collectComponents(prompt, args)` | The same, for several users | `cmd_Look.js`, `loggerUtils.js` | Same |
| `collectMultiUserButton(...)` | Waits for a button from several users | `confirmDialog`, `UPDATED_confirmDialog` | Same |
| `confirmDialog(prompt, users)` | A 👍 / 👎 question | `admincmd_CleanDB.js`, scenes, tables | Same |
| `UPDATED_confirmDialog(...)` | A version that also works privately | Nothing; not exported | Same |

---

## Settings

`FEATURES.AWARDS.DUEL` is still in both config files, set to `"on"`, but nothing reads it since Duel 13: there is no old code left to go back to.
It goes in Finish 1.

---

## Tests

Run on Replit with `node --test test/awards/*.test.js`. Discord and the database are stand-ins.

| File | What it checks | Its helpers and constants |
|---|---|---|
| [ask.test.js](../test/awards/ask.test.js) | The reject menu, Edit's menus and the pop-ups | `makeReject` (a click on a button and what the DM does next), `optionsOf` (a menu's options), `KINDS` (what Edit offers) |
| [approvalPost.test.js](../test/awards/approvalPost.test.js) | Deleting an approval post also deletes its approval in progress, and nothing else | `APPROVALS` (the channel), `POST`, `OTHER_POST` (ids), `deletePost` (deletes a message) |
| [award.test.js](../test/awards/award.test.js) | Building an award, refusals and fault reports | `makeDuel` (a sample award), `makeClient` (a debug channel that keeps posts) |
| [closeDuel.test.js](../test/awards/closeDuel.test.js) | A whole duel: closing, approving, the cap, Undo, Reopen, the note, Edit and taking changes back, and where each button goes | See below |
| [duelMaths.test.js](../test/awards/duelMaths.test.js) | What each level pays, and the exp and gold rules for every pair of levels | `LEVELS` (0 to 20), `PAID` (the exp for each level, written out), `makeAward` (two characters), `amountsOf` (their exp and gold), `GOLD` (worked examples) |
| [duelParse.test.js](../test/awards/duelParse.test.js) | Reading Avrae's messages, finding the duel, and the transcript | `ALDER`, `CORIN` (ids), `urlOf` (a message's link), `makeMessages` (the sample as Discord messages) |
| [duelRead.test.js](../test/awards/duelRead.test.js) | Reading the sample duel | `ALDER`, `CORIN`, `START` (ids), `makeMessages` (the sample as Discord messages), `setup` (stand-ins), `resultsOf` (who won) |
| [expcap.test.js](../test/awards/expcap.test.js) | `/expcap`: duels, scenes, reset and day buttons | `charUtilsPath` (a file swapped for a stand-in), `ALDER` (id), `expcap` (runs the command), `id` (a button's id), `dayStart` (when a day began), `recordWith` (a record with some cap used) |
| [ledger.test.js](../test/awards/ledger.test.js) | The cap record's rules, and how days are worked out | `at` (a time on the cap's clock), `makeLedger` (a ledger with a movable clock), `duel` (one sample duel), `alderToday` (cap used today) |
| [prompts.test.js](../test/awards/prompts.test.js) | Who sees and may answer each question | `ALDER`, `CORIN`, `STAFF`, `OUTSIDER`, `QUESTION` (ids), `STANDING` (two characters still up), `makeInteraction`, `isReplyPrivate`, `pickWinner` |
| [awardDuel.test.js](../test/awards/awardDuel.test.js) | Making the award: what is in it, refusals, faults, and a duel that changed after it was confirmed | `ALDER`, `CORIN`, `RP`, `MECH` (ids), `CLOSED_AT` (when it was closed), `DETAILS` (roleplay), `makeDuel` (the confirmed duel), `makeAward` (stand-ins, then the award) |
| [store.test.js](../test/awards/store.test.js) | Saving and reading `award.json` | `makeDuel` (a sample award), `makePost` (a post that keeps its edits) |
| [memoryStore.js](../test/awards/memoryStore.js) | Not a test: databases in memory for the others | `memoryStore` (stands in for `ledgerStore.js`), `memoryStatus` (for `statusStore.js`) |
| [duelMessages.json](../data/tests/duelMessages.json) | Not a test: a made-up duel as Avrae posts it | None |

**closeDuel.test.js**

| Name | Purpose |
|---|---|
| `LOADED_IN_DEV` | Whether the tests run with the DEV config |
| `ALDER`, `CORIN`, `RP`, `MECH`, `DM_PING`, `LOG_ID`, `BOT` | Ids of the players, channels, posts and the bot |
| `MESSAGE` | The message the message menu is run on |
| `closeDuel(t, options)` | Closes the sample duel and collects every post |
| `approve(t, options)` | Clicks a button on its approval post and collects the result |
| `route(t, customId, options)` | Clicks a button and shows which code ran |
| `hasBreak(posts)` | Whether a scene break was posted |
| `awardOf(post)` | The award file on a post |
| `OLD_BUTTONS` | 👑 ⏸️ 💀 🔀, with how a duel approved with one was marked |
| `logField(log, name)`, `expLines(log)` | One field, or both exp lines, of the exp log post |
| `lateCapField(loggedAt)` | The Daily Cap field expected for a late approval |
| `buttonIds(edit)` | Ids of the buttons on a post |
| `noteText(embed)` | The note shown in an embed |
| `REASON_BACK` | The message that gives a rejection's typed reason back |
| `results(file)` | Each character's result and calculated exp in the file |
| `AS_CLOSED`, `CHANGED` | Those results as the duel was closed, and with the other winner |
| `exp(file)` | Each character's calculated exp, and the one set by hand |
| `editTimes(count)` | Several edits one after another |

---

## Not used today

Found while making this list. None of it does harm.

| What | Where | Note |
|---|---|---|
| `UPDATED_confirmDialog` | `promptUtils.js` | Nothing calls it |
| `cleanup`, `userPermissions` | `cmd_ExpCap.js` | Nothing uses them |
| `usedOn` | `ledger.js` | Used inside its own file; the export isn't needed |
