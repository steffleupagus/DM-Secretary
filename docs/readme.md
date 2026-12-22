# Awards code reference: Duels 1 to 9

Every file the awards plan has added or changed so far, with its constants and functions. It describes the code on `duel_interaction` at
`6d713b3` (2026-12-18), plus the uncommitted error report changes of 2026-12-19, compared with `main` just before Duel 1 (`b9a7c84`).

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
2. **The award and the approval post.** With the setting on, `makeAward` has the new code work the duel out again (`shadow.js` → `read.js` →
   `calc.js`) before anything is posted. If the new code refuses, breaks or gets another result, the duel stays open. Otherwise the transcript is
   posted, `sendApprovalMessage` sends the DMs their post with `award.json` on it, and the scene break closes the duel.
3. **A DM clicks a button.** `button` in `cmd_EndDuel.js` checks for the file. With one, `fileActions` picks the function below. Without one, the
   old code and the old cap are used.

| Button | Function | File |
|---|---|---|
| Approve, Reject, 👑 ⏸️ 💀 🔀 | `decideDuel` | `approval.js` |
| Undo | `undoDuel` | `undo.js` |
| Reopen | `reopenDuel` | `undo.js` |
| Note | `noteClick` | `notes.js` |
| Day Back (DEV only) | `backdateDuel` | `approval.js` |
| Break (DEV only) | `breakDuel` | `approval.js` |

**Where things are kept**

| What | Where | How long |
|---|---|---|
| The award: who, how much, the decision, the note | `award.json` on the approval post | As long as the post |
| How much of the cap each duel used | `rewardLedger` in the database | 7 days; older days go when the record is next saved |
| An approval in progress | `rewardStatus` in the database | Until the approval is finished |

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

## All files at a glance

**New award code** (`utilities/awards/`)

| File | Purpose | Came with |
|---|---|---|
| [constants.js](../utilities/awards/constants.js) | Fixed values: exp and gold tables, cap settings, statuses, wording, layout | Duel 1 |
| [errors.js](../utilities/awards/errors.js) | The error for "this duel breaks a rule", as opposed to "something broke" | Duel 1 |
| [record.js](../utilities/awards/record.js) | What an award looks like, and the check that one is sound | Duel 1 |
| [report.js](../utilities/awards/report.js) | Posts faults to the debug channel | Duel 1 |
| [shadow.js](../utilities/awards/shadow.js) | Works a duel out with the new code and compares it with the live result | Duel 1 |
| [rules/exp.js](../utilities/awards/rules/exp.js) | Duel exp sums | Duel 1 |
| [rules/gold.js](../utilities/awards/rules/gold.js) | Duel gold sums (shown in the debug channel only) | Duel 1 |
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
| [ask.js](../utilities/awards/ask.js) | Asks DMs privately: the reject menu and the text pop-up | Duel 8 |
| [undo.js](../utilities/awards/undo.js) | Undo and Reopen | Duel 7, own file in Duel 8 |
| [posts.js](../utilities/awards/posts.js) | Small helpers for finding, deleting and answering on posts | Duel 8 |
| [notes.js](../utilities/awards/notes.js) | The one note on a duel | Duel 9 |

**Database, live files and settings**

| File | Purpose | Plan's change |
|---|---|---|
| [rewardLedgerSchema.js](../database/rewardLedgerSchema.js) | Layout of the cap record | New (Duel 6) |
| [rewardStatusSchema.js](../database/rewardStatusSchema.js) | Layout of an approval in progress | New (Duel 7) |
| [funcsDuel.js](../utilities/funcsDuel.js) | Closes and approves duels on the live bot | Changed throughout |
| [cmd_EndDuel.js](../handlers/commands/cmd_EndDuel.js) | `/duel`, and every duel button | Sends clicks on posts with a file to the new code |
| [cmd_ExpCap.js](../handlers/commands/cmd_ExpCap.js) | `/expcap` | Reads duels from the cap record; Staff day buttons |
| [promptUtils.js](../utilities/promptUtils.js) | Shared menus, buttons and pop-ups | Only `promptUserButton` changed |
| [_config.json](../config/_config.json), [dev_config.json](../config/dev_config.json) | Settings for live and DEV | `FEATURES.AWARDS.DUEL` added |

**Tests** are in `test/awards/`, with their sample duel in `data/tests/`. They are listed under [Tests](#tests).

**Documents:** `plan_awards.md` (what is built when), `plan_awards_details.md` (how each feature works, and the decisions) and
`.claude/CLAUDE.md` (working notes for Claude Code).

---

## New award code

### constants.js

Fixed values only, no functions. `test/awards/duelMaths.test.js` fails if the exp tables stop matching the live ones in `expUtils.js`.

| Constant | Purpose | Used by |
|---|---|---|
| `CAP.DUEL.EXP` | Most exp from one duel, by level 0 to 20 | `exp.js`, `approval.js`, `cmd_ExpCap.js` |
| `CAP.DUEL.GP` | Most gold from one duel, by level | `gold.js` |
| `CAP.DUEL.DAY_MULT` | The daily cap, in duel limits. `1` is one full duel a day | `ledger.js`, `approval.js`, `cmd_ExpCap.js` |
| `LEDGER.RETRIES` | Tries to save a cap record that someone else keeps changing (5) | `ledger.js` |
| `LEDGER.DAYS` | Days of usage a record keeps, with today (7) | `ledger.js`, `cmd_ExpCap.js` |
| `TIME.OFFSET` | The cap's clock, from UTC. Now UTC−6 | `time.js` |
| `PARITY.DUEL` | Exp by the **loser's** level: `[winner, loser]` | `exp.js` |
| `SHARE.VICTOR`, `SHARE.DEFEAT` | Each side's part of the gold: 0.75 and 0.25 | `gold.js` |
| `STATUS` | `PENDING`, `APPROVED`, `REJECTED` | `record.js`, `approval.js`, `undo.js` |
| `STAGE` | What the command's reply says while busy: `GATHER`, `ANSWER`, `CLOSE` | `funcsDuel.js`, `prompts.js` |
| `LIMIT.NOTE` | Longest note or rejection reason (850 characters) | `ask.js` |
| `ASK.MENU`, `ASK.TEXT` | Time a DM has for a menu (4 min) and a pop-up (10 min) | `ask.js` |
| `REJECT` | Words and options of the reject menu and its pop-up: `QUESTION`, `PLACEHOLDER`, `TITLE`, `LABEL`, `OPTIONS` | `ask.js` |
| `NOTE.BUTTON` | The 📝 Note button | `approval.js`, `funcsDuel.js` |
| `NOTE.TITLE`, `NOTE.LABEL` | The note pop-up's words | `notes.js` |
| `NOTE.FIELD` | Name of the field that shows the note | `notes.js` |
| `THUMB.DUEL` | The picture on every duel embed | `funcsDuel.js`, `prompts.js`, `shadow.js`, `posts.js`, `notes.js` |
| `LAYOUT.SPACER` | An invisible line that makes every duel embed equally wide | `funcsDuel.js`, `prompts.js`, `ask.js`, `posts.js`, `notes.js` |

### errors.js

| Name | Purpose | Used by |
|---|---|---|
| `class Refusal` | An error for a duel that breaks a rule. Has a short `code`, a plain `message`, and the `award` as far as it got. Any other error counts as a fault | Thrown by `read.js`, caught by `shadow.js` |

### record.js

| Name | Purpose | Used by |
|---|---|---|
| `VERSION` | Number of the award's layout (1). Goes up if older files become unreadable | This file |
| `createAward({ type, sources })` | A new award with nobody in it | `read.js` |
| `createParticipant({ user, char, level, hp, maxHp, rp })` | One character, with rewards at 0 | `read.js` |
| `checkAward(award)` | Checks an award and gives it back, or throws an error listing everything wrong. Also allows only one note | `store.js` (read and save), `shadow.js` |

### report.js

| Name | Purpose | Used by |
|---|---|---|
| `MAX_LENGTH` | Most of an error to show in the post (3,500 characters) | This file |
| `reportFault(error, { client, type, channel, post, step, award, data })` | Logs a fault, then posts it to the debug channel with the call stack, the step and a link to the post. Attaches the award, or without one `data`. Never throws | `shadow.js`, `approval.js`, `undo.js`, `notes.js` |

### shadow.js

| Name | Purpose | Used by |
|---|---|---|
| `RESULT` | Icon and word for won, lost and unknown | This file |
| `shadowDuel(client, closed)` | Setting `"shadow"`: compares a closed duel and posts the result in the debug channel | `cmd_EndDuel.js` (`runShadow`) |
| `PROBLEM` | What whoever closed the duel is told if the two results differ or something broke | This file |
| `awardDuel(client, closed, details)` | Setting `"on"`: gives `{ award }` for the approval post, or `{ problem }`, the reason why there is none | `funcsDuel.js` (`makeAward`) |
| `checkDuel(client, closed, details)` | The work behind both: read, work out, compare, post. Never throws | This file |
| `addDetails(award, closed, details)` | Adds what only the live bot knows: closing time, RP amounts and roleplay. `funcsDuel.js` adds the transcript once it is posted | This file |
| `fromLive(side, win)` | Puts one side of the live result in the award's terms | This file |
| `compare(old, award)` | Compares players, levels, winner and exp. Gives `{ same, fields }` | This file. Also exported, but nothing imports it |
| `post(client, closed, result)` | Posts the comparison. If something differs, the award is attached, or without one the live bot's duel | This file |
| `whichDuel(closed)` | The first line of a debug post: the duel's channel and approval post | This file |
| `postRefusal(client, closed, refusal)` | Posts that the new code turned the duel down, with the award so far and the live bot's duel | This file |

### rules/exp.js

| Name | Purpose | Used by |
|---|---|---|
| `duelExp(winnerLevel, loserLevel)` | Exp for both sides. The loser's level sets the amounts, each side's own level sets its limit | `calc.js` |
| `limit(amount, level)` | Holds an amount to a level's limit, and gives it as a part of that limit (`mult`) | This file |

### rules/gold.js

| Name | Purpose | Used by |
|---|---|---|
| `duelGold(winnerLevel, loserLevel)` | Gold for both sides: 75% and 25% of the loser's limit, held to each side's own limit | `calc.js` |

### types/duel/parse.js

Moved from `funcsDuel.js` in Duel 13.

| Name | Purpose | Used by |
|---|---|---|
| `PLAYER_MATCH`, `CHAR_MATCH`, `ROUND_MATCH`, `INIT_REGEX`, `INIT_MATCH`, `GROUP_REGEX` | Patterns for reading Avrae's posts: whose turn, a character's name and HP, the round, initiative, combat ended, groups | This file |
| `SEARCH_LIMIT` | How many messages to search for a duel: 1000 | This file |
| `getDuelData(mechChan, message)` | Finds the duel's messages and reads them | `processLockedDuel`, `generateTranscript`, `read.js` |
| `parseInitiative(message)` | Reads the characters, HP and rounds from the initiative post | This file |
| `parseDuel(messages)` | Reads each turn and action | This file |
| `generateTranscriptFromData(duelData)` | Builds the transcript's pages | `sendTranscript`, `generateTranscript` |

### types/duel/read.js

| Name | Purpose | Used by |
|---|---|---|
| `readDuel({ channel, startId, knownWinner })` | Reads a finished duel into an award, without amounts. Throws a `Refusal` if it can't be awarded | `shadow.js` |
| `identify(combatant)` | Turns a combatant into a character, or `null` without a level on record | This file |
| `checkParticipants(award)` | Refuses anything but two characters with two different players | This file |
| `setWinner(participants, knownWinner)` | Marks who won: the only one standing, otherwise the winner already chosen | This file |

### types/duel/calc.js

| Name | Purpose | Used by |
|---|---|---|
| `calculate(award)` | Clears old amounts, then fills in both characters' exp and gold. Nobody earns anything without a winner | `shadow.js` |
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
| `DATA_FILE` | The file's name when there is no award yet, `data.json` | `shadow.js`, `report.js` |
| `toFile(award, name)` | The award as a file to attach. `name` is `award.json` unless given | `approval.js`, `shadow.js`, `report.js`, this file |
| `hasAward(message)` | Whether a post has an award file | `cmd_EndDuel.js`, `funcsDuel.js`, `approval.js` |
| `readAward(message)` | Gets the post fresh and reads its award. For anything that changes it | `approval.js`, `undo.js`, `notes.js` |
| `peekAward(message)` | Reads the award without getting the post again. Faster, and only for showing | `notes.js` |
| `download(post)` | Downloads the file and checks it | This file |
| `saveAward(message, award, view)` | Saves the file and the post's text in one edit | `approval.js`, `undo.js`, `notes.js` |

### approval.js

| Name | Purpose | Used by |
|---|---|---|
| `REJECT` | Id of the Reject button, `duel.decline` | This file |
| `PREFIX` | What every duel button's id starts with, `duel.` | This file |
| `UNDO_ROW`, `REOPEN_ROW` | Buttons on an approved and on a rejected post. Both include Note | This file (`finishDecision`) |
| `REFUSAL` | What the DM is told when a click can't go through | This file |
| `buttonRow(label, custom_id)` | Makes a row with one ↩️ button and Note | This file |
| `sendWithAward(dmChannel, post, { client, channel, award })` | Sends the approval post with its file. Gives `null` if it can't, and the duel stays open | `funcsDuel.js` (`sendApprovalMessage`) |
| `decideDuel(interaction)` | Approve and Reject. Reject asks first (`askFirst`), then the duel is decided (`decideLocked`) | `cmd_EndDuel.js` (`fileActions`) |
| `askFirst(interaction)` | Asks how to explain a rejection, before the post is locked. Gives `null` if there is nothing left to do | This file (`decideDuel`) |
| `decideLocked(interaction, { answer, seenAt })` | Approves or rejects under the lock. Keeps a progress record, so a restart can't post or count twice | This file (`decideDuel`) |
| `finishLeftover(client, award, record, status)` | Finishes an approval that stopped right after its last edit | This file |
| `backdateDuel(interaction)` | DEV only: moves a waiting duel's closing time back a day | `cmd_EndDuel.js` (`fileActions`) |
| `capSides(award, awardId, button, sides)` | Counts both sides against the cap record, and lowers their exp to what fits. A rejection counts nothing | This file |
| `breakDuel(interaction)` | DEV only: breaks on purpose, to try the error report. Changes nothing | `cmd_EndDuel.js` (`fileActions`) |
| `dayName(key)` | A cap day as "Dec 14" | This file (`backdateDuel`) |
| `toLiveData(award)` | The award in the shape the old approval code reads | This file |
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
| `placeNote(embed, award, after)` | Gives a new embed with the note in its place | `approval.js`, this file |

### ask.js

| Name | Purpose | Used by |
|---|---|---|
| `askRejection(interaction, type, note)` | The private reject menu. Gives `{ reason, silent }`, or `null` if cancelled or not answered | `approval.js` (`askFirst`) |
| `askText(from, { title, label, max, value, required })` | A pop-up with one text box. Gives `{ interaction, text }`, or `null` | `notes.js`, this file |

### posts.js

| Name | Purpose | Used by |
|---|---|---|
| `REFUSAL` | Messages every button shares: `BUSY`, `FAILED`, and `COPY`, which gives back what the DM typed | `approval.js`, `undo.js`, `notes.js` |
| `fetchMessage(client, { channel, id })` | Gets a message, or `null` if it was deleted | `approval.js`, `notes.js`, this file |
| `deleteMessage(client, where)` | Deletes a message, if it is still there | `undo.js` |
| `addReaction(client, where, emoji)` | Puts the bot's reaction on a message | `funcsDuel.js`, `approval.js` |
| `removeReaction(client, where, emoji)` | Takes the bot's reaction off a message | `undo.js` |
| `changeReaction(client, where, change)` | The work behind both: opens an archived thread first, and only logs a failure | This file |
| `tell(interaction, text)` | Answers the DM who clicked | `approval.js`, `undo.js`, `notes.js` |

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
| `mongoStatus()` | Gives the four functions below, on the database | `approval.js`, `undo.js`, `notes.js` |
| `get(awardId)` | A post's approval in progress, or `null` | `decideDuel`, `backdateDuel`, `saveNote` |
| `start({ awardId, action, by, at, reason, silent })` | Starts one, from the first click | `decideDuel` |
| `note(awardId, fields)` | Saves what a step has done, such as the exp log post. Not the DMs' note | `decideDuel` |
| `remove(awardId)` | Deletes it once finished | `decideDuel`, `finishLeftover`, `takeBack` |

### time.js

| Name | Purpose | Used by |
|---|---|---|
| `DAY_MS` | One day in milliseconds | `cmd_ExpCap.js`, this file |
| `checkMs(ms)` | Throws unless a time is in milliseconds | This file |
| `toServerClock(ms)` | A real time on the old code's server clock | `approval.js`, `undo.js`, this file |
| `fromServerClock(serverMs)` | The old code's time back to the real time | `shadow.js` (`addDetails`) |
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
| `DELETE_ON_UNDO` | Whether the old Undo also deletes the exp log post (yes) | Same |
| `MIN_CHARS`, `MIN_POSTS` | Least roleplay per player: 750 characters and 3 posts. 0 in DEV | Same |
| `DUELTITLE`, `DUELXPTITLE` | Titles of the summary and approval posts, and of the exp log post | Same |
| `JSONURL` | Start of the old Data link | Same |
| `ERROR_WRONG_CHANNEL`, `ERROR_RP_CHANNEL`, `ERROR_ACTIVE_DUEL`, `ERROR_PROCESS_DUEL`, `ERROR_NO_MECH`, `ERROR_NO_DUEL`, `ERROR_NO_RP` | Refusals when closing: wrong channel, duel still active, already being processed, no channel, no duel, no roleplay | Same |
| `ERROR_PARTICIPANTS` | Refusal when it wasn't a 1v1 | Changed (4) |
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
| `processDuel(interaction, message, onClosed)` | Closes the latest duel: checks the channels, locks, and always unlocks | `cmd_EndDuel.js` | Changed (1, 2, 3) |
| `processLockedDuel({...})` | All the steps in between, from reading the duel to the summary | `processDuel` | Changed (1 to 5, 13) |
| `makeAward(client, duelData, roleplay)` | With the setting on, makes the award before anything is posted | `processLockedDuel` | New (13) |
| `closeMechanics(mechChan, dmPost)` | Sends the scene break that closes the duel. If that fails, deletes the approval post again | `processLockedDuel` | New (13) |
| `consolidateData(duelData, rpData)` | Adds levels, players and roleplay amounts | `processLockedDuel` | Same |
| `verifyParticipants(duelData)` | Checks for two players and two characters, and drops everyone else. Also holds from the message menu | `processLockedDuel` | Changed (4, 13) |
| `listCombatants(chars)` | Lists who was found and who has no level, for a refusal | `verifyParticipants` | New (4) |
| `verifyRoleplay(duelData)` | Checks for enough roleplay, and says what is missing | `processLockedDuel` | Changed (4) |
| `determineWinner(duelData, interaction)` | Finds the winner by HP, or asks | `processLockedDuel` | Changed (2) |
| `promptWinner(duelData, interaction)` | Asks with the winner menu | `determineWinner` | Changed (2, 3) |
| `promptWinnerInput(interaction, embed, players)` | The old typed question | Nothing; goes in Duel 13 | Changed (2, 3) |
| `calculateExp(duelData)` | The live exp sums, and the closing time | `processLockedDuel` | Same |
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
| `approvalFooter(logDate)` | Footer of a waiting post | `sendApprovalMessage`, `undo.js` | New (7) |
| `getApprovalButtons(withNote)` | The buttons of a waiting post. With a file, DEV adds a last row with Day Back and Break | `sendApprovalMessage`, `undoApproval`, `undo.js` | Changed (6, 9) |
| `getExpField(record, includeXP, includeRP, ownLine)` | A player's ping and exp line | `sendApprovalMessage`, `showTestResult`, `postApprovedExp` | Changed (7) |

**Approving and undoing**

| Function | Purpose | Used by | Status |
|---|---|---|---|
| `approveDuel(duelLogMessage, user, subCommand, duelData, capSides, finish, progress)` | Applies the button and the cap, then posts the exp log. The last four are passed only for posts with a file | `cmd_EndDuel.js`, `approval.js` | Changed (5 to 9) |
| `postApprovedExp(message, duelData, user, finish, progress)` | Posts the exp log, marks the approval post and adds the reaction | `approveDuel` | Changed (4 to 9) |
| `decisionLabel(subCommand)` | Each button's emoji and words | `postApprovedExp`, `approval.js`, `undo.js` | New (7) |
| `getWinLossRatio(subCommand)` | Each side's part of the exp, by button | `approveDuel` | Same |
| `retrieveDuelData(duelLogMessage)` | Reads a duel from the old Data link | `approveDuel`, `generateTranscriptFromLog` | Same |
| `undoApproval(logMessage, client)` | The old Undo, for posts without a file. Doesn't give the cap back | `cmd_EndDuel.js` | Same |

**The transcript**

| Function | Purpose | Used by | Status |
|---|---|---|---|
| `sendTranscript(duelData, send)` | Sends the transcript's pages in order, and gives the first | `processLockedDuel`, `showTestResult` | New (4) |
| `sendPrivately(interaction, post)` | Sends something only the person who ran the command sees | `processLockedDuel`, `showTestResult` | New (4) |
| `generateTranscript(channel, message)` | Reads a duel and builds its transcript | `generateTranscriptFromLog` | Changed (4, 6) |
| `generateTranscriptFromLog(duelLogMessage)` | The same, starting from an approval post | `cmd_EndDuel.js` | Same |

**Removed:** `promptWinnerReact`, `PING_PREFIX` and `PROMPT_REACTS`.

### cmd_EndDuel.js

| Name | Purpose | Used by | Status |
|---|---|---|---|
| `execute(interaction, message)` | Runs `/duel`, or a duel closed from the message menu | Discord, `menuConclude.js` | Changed (1, 2) |
| `runShadow(client, closed)` | Runs the comparison when the setting is `"shadow"` | `execute` | New (1) |
| `button(interaction)` | Sends every duel button to the right code | Discord, through `interactionCreate.js` | Changed (2, 5 to 8) |
| `fileActions` | Which function each button runs on a post with a file, and whether it opens a pop-up (`popup`) or is DEV only (`dev`) | `button`, tests | New (8, 9) |
| `runFileAction(interaction, action)` | Answers the click privately, unless it opens a pop-up, then runs the action | `button` | New (8) |
| `hasAwardFile(message)` | Whether a post has an award file. Says no if the new code fails to load | `button` | New (5) |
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
| `fromRecord(type)` | Whether a type is counted in the new cap record | `getExpData`, `updateEmbed` | New (6) |
| `addDuelsFromRecord(user, data, ago)` | Fills in duel exp from the cap record | `getExpData` | New (6) |
| `forgiveDuels(user, char)` | Gives a character today's duel cap back | `handleInteraction` | New (6) |
| `updateEmbed(interaction, user, staff, subcmd, ago)` | Shows the view and its buttons | `execute`, `handleInteraction` | Changed (6) |
| `dayView(ago, prefix)` | Staff's Prev, Today and Next buttons, and which day is shown | `updateEmbed` | New (6) |
| `handleInteraction(interaction)` | Handles the buttons and the menu | Discord | Changed (6) |
| `data`, `userPermissions` | The command's definition; `userPermissions` isn't used | Discord | Same |
| `cleanup()` | Counts expired cap entries in the log | Nothing | Same |

### promptUtils.js

Shared by the whole bot. The plan changed only `promptUserButton`: it can show who has answered so far (`onAnswer`), and a failed update of the
prompt no longer stops it. Times are in milliseconds, although some older comments in the file say seconds.

**Constants**

| Constant | Purpose | Used by |
|---|---|---|
| `dmRoles` | Staff and Moderator, who may always answer | This file |
| `Time` | Waiting times: `Extended` (just under 15 min), `Long` (5 min), `Std` (30 s), `Short` (10 s), `Debug` (1 ms) | `prompts.js`, `funcsDuel.js`, scenes, tables, others |
| `PROMPT_TIME`, `REACT_TIME`, `INTERACT_TIME`, `MODAL_INPUT_TIME` | Default waits for typing, reactions, buttons and pop-ups | This file |
| `defaultArgs` | Defaults for `collectComponents` | This file |
| `textInputDefaults` | Defaults for `createTextInput` | This file |

**Functions**

| Function | Purpose | Used by | Status |
|---|---|---|---|
| `promptUserButton(...)` | Asks several users with buttons, and waits for all of them or the first "no" | `funcsDuel.js` | Changed (2) |
| `promptUserInput(...)` | Waits for a typed message | `funcsDuel.js` (reasons for 👑 ⏸️ 💀 🔀) | Same |
| `promptUserInputOption(...)` | Waits for a typed number, or cancel | `funcsDuel.js` (`promptWinnerInput`, itself unused) | Same |
| `promptUserReaction(...)` | Asks with reactions | Nothing | Same |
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

`FEATURES.AWARDS.DUEL` is in both config files. The bot must be restarted after it changes.

| Value | What happens |
|---|---|
| `"off"` | Duels use only the old code |
| `"shadow"` | Duels use the old code, and a comparison is posted in the debug channel |
| `"on"` | Approval posts carry `award.json`, so the new buttons and the cap record are used |

**It is `"on"` in both files today:** DEV since 2026-12-14 (`911c134`), and live since 2026-12-15 (`f42e1db`).

**Read by** `runShadow` (`cmd_EndDuel.js`), `makeAward` (`funcsDuel.js`) and `fromRecord` (`cmd_ExpCap.js`).

---

## Tests

Run on Replit with `node --test test/awards/*.test.js`. Discord and the database are stand-ins.

| File | What it checks | Its helpers and constants |
|---|---|---|
| [ask.test.js](../test/awards/ask.test.js) | The reject menu and the pop-up | `makeReject` (a click on Reject and what the DM does next), `optionsOf` (the menu's options) |
| [award.test.js](../test/awards/award.test.js) | Building an award, refusals and fault reports | `makeDuel` (a sample award), `makeClient` (a debug channel that keeps posts) |
| [closeDuel.test.js](../test/awards/closeDuel.test.js) | A whole duel: closing, approving, the cap, Undo, Reopen, the note, and where each button goes | See below |
| [duelMaths.test.js](../test/awards/duelMaths.test.js) | Exp matches the live bot for every pair of levels; the gold rule | `LEVELS` (0 to 20), `makeAward` (two characters), `amountsOf` (their exp and gold), `GOLD` (worked examples) |
| [duelParse.test.js](../test/awards/duelParse.test.js) | Reading Avrae's messages, finding the duel, and the transcript | `ALDER`, `CORIN` (ids), `urlOf` (a message's link), `makeMessages` (the sample as Discord messages) |
| [duelRead.test.js](../test/awards/duelRead.test.js) | Reading the sample duel | `ALDER`, `CORIN`, `START` (ids), `makeMessages` (the sample as Discord messages), `setup` (stand-ins), `resultsOf` (who won) |
| [expcap.test.js](../test/awards/expcap.test.js) | `/expcap`: duels, scenes, reset and day buttons | `charUtilsPath` (a file swapped for a stand-in), `ALDER` (id), `expcap` (runs the command), `id` (a button's id), `dayStart` (when a day began), `recordWith` (a record with some cap used) |
| [ledger.test.js](../test/awards/ledger.test.js) | The cap record's rules, and how days are worked out | `at` (a time on the cap's clock), `makeLedger` (a ledger with a movable clock), `duel` (one sample duel), `alderToday` (cap used today) |
| [prompts.test.js](../test/awards/prompts.test.js) | Who sees and may answer each question | `ALDER`, `CORIN`, `STAFF`, `QUESTION` (ids), `STANDING` (two characters still up), `makeInteraction`, `isReplyPrivate`, `pickWinner` |
| [shadow.test.js](../test/awards/shadow.test.js) | The comparison, and that it can't disturb `/duel` | `ALDER`, `CORIN`, `MECH` (ids), `makeClosed` (the live result), `setup` (stand-ins), `runCommand` (runs `/duel`), `closes` (a duel that goes through) |
| [store.test.js](../test/awards/store.test.js) | Saving and reading `award.json` | `makeDuel` (a sample award), `makePost` (a post that keeps its edits) |
| [memoryStore.js](../test/awards/memoryStore.js) | Not a test: databases in memory for the others | `memoryStore` (stands in for `ledgerStore.js`), `memoryStatus` (for `statusStore.js`) |
| [duelMessages.json](../data/tests/duelMessages.json) | Not a test: a made-up duel as Avrae posts it | None |

**closeDuel.test.js**

| Name | Purpose |
|---|---|
| `LOADED_IN_DEV` | Whether the tests run with the DEV config |
| `ALDER`, `CORIN`, `RP`, `MECH`, `DM_PING`, `LOG_ID`, `PROMPT_ID`, `BOT` | Ids of the players, channels, posts and the bot |
| `MESSAGE` | The message the message menu is run on |
| `closeDuel(t, options)` | Closes the sample duel and collects every post |
| `approve(t, options)` | Clicks a button on its approval post and collects the result |
| `route(t, customId, options)` | Clicks a button and shows which code ran |
| `hasBreak(posts)` | Whether a scene break was posted |
| `withoutCap(log, without)` | The exp log without its cap details, for comparing old and new |
| `logField(log, name)`, `expLines(log)` | One field, or both exp lines, of the exp log post |
| `lateCapField(loggedAt)` | The Daily Cap field expected for a late approval |
| `buttonIds(edit)` | Ids of the buttons on a post |
| `noteText(embed)` | The note shown in an embed |

---

## Not used today

Found while making this list. None of it does harm.

| What | Where | Note |
|---|---|---|
| `promptWinnerInput` | `funcsDuel.js` | Goes in Duel 13 |
| `promptUserInputOption` | `promptUtils.js` | Only `promptWinnerInput` uses it |
| `promptUserReaction`, `UPDATED_confirmDialog` | `promptUtils.js` | Nothing calls them |
| `cleanup`, `userPermissions` | `cmd_ExpCap.js` | Nothing uses them |
| `compare`, `usedOn` | `shadow.js`, `ledger.js` | Used inside their own file; the export isn't needed |
