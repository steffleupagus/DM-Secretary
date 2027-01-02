# DM Secretary: notes for Claude Code sessions

A Discord bot (discord.js 14, Node 22, CommonJS, Mongoose) for an RP server. It turns duels, scenes and tables into exp and
RPP awards that DMs approve.

## Current effort: awards in small pieces

- **Plan:** `plan_awards.md` says which piece is live and which is next. `plan_awards_details.md` says how every feature works,
  with all the owner's decisions (§16). Before building a piece, read its part of §14 there and the sections it points to.
  Follow the decisions; don't reopen them. The other `plan_*.md` files cover unrelated work.
- **Nothing planned may be dropped quietly.** To simplify or leave out a feature, ask the owner first. When a piece is built
  or a decision changes, update both files.
- **Why small pieces:** several earlier attempts, and one finished 100-file version, were too big for the owner to review.
  Each piece is something the live bot uses straight away, about 300 lines of new bot code or less.
- **Order:** Duels 1-13 (done), Scenes 1-7 (done), Duel 14 with Scene 8 (done), Scene 9 (done), Scene 10 (done), Scene 11 with 12 (done), Scene 13 (dropped), Duel 15 (done), Duel 16 (dropped), Duel 17 (done), Duel 18 (done), Duel 19 (in progress), Duels 20-25, then tables.
  Work only on the current piece. Don't build anything for a later one.
- **Branches:** each piece gets a fresh branch from `main`, built in parts that the owner reviews one at a time.
- **The owner must be able to explain every part.** After each part, describe in plain words what each file does, what
  touches the live bot, what was tested and what wasn't. If a part is hard to explain, simplify it.
- **`_dev_approvalUtils` is a parts shelf.** It holds the old, bigger version and its plan (`plan_approvalPipeline.md`).
  Never merge it into `main` or `main` into it. Read files with `git show origin/_dev_approvalUtils:<path>`, copy only
  what the piece needs, and simplify it. Its plan and its CLAUDE.md are out of date where they differ from these.
- **The owner reviews and commits everything.** Don't commit, push or open pull requests.

## Reference material (read-only)

- `C:\Users\jfree\Desktop\False Starts\` holds four older attempts at the duel refactor. The newest is
  `[[[REPLIT]]] DM-Secretary-DEV`. Look there for group duel maths.
- **Never read or copy anything in any `content/` folder** (False Starts or here). It is off-limits.

## Running and checking

- **Nothing runs locally:** this Windows machine has no `node` or `python`. The bot runs on Replit, so ask the owner to run
  the tests there: `node --test test/awards/*.test.js test/messages/*.test.js`. (`npm test` isn't set up on `main`.)
- **Don't run the bot or deploy commands unless asked.** Both talk to the live Discord server.
- `process.env.mod` picks the config: empty for `_config.json` (live), `dev` for `dev_config.json`. Add new settings to
  **both**. Both use the same debug channels.
- Sample data for tests goes in `data/tests/`, made up or anonymized.

## Code map (awards)

- **Award code:** `utilities/awards/`, live for duels. Scenes use `participants/`, and carry an award file (Scene 2). Approving them uses the cap record (Scene 3) and pays RPP (Scene 4).
  - `types/duel/award.js` is the way in: `funcsDuel.js` calls its `createDuelAward` before a duel is closed. Without an award, the duel stays open.
  - `autoCloseDuel` in `funcsDuel.js` closes a duel when its thread is archived, without asking anyone. One that is still going on or isn't a 1v1 stays open, and the debug channel is told. With both at 0 HP it is a draw (`meta.draw`). With both standing it is closed undecided: every `win` is null, and Approve is greyed out until Edit sets the outcome (`getDuelSides` in `types/duel/calc.js`). `postFinishedDuel` has the last steps of closing, the same for every way.
  - `types/duel/parse.js` finds a duel and reads Avrae's messages (used by `funcsDuel.js`). `award.js` works from that, so a duel is read once.
  - `types/duel/players.js` finds out whose character a name in a duel is: from their turn, or else from who wrote in the roleplay. `funcsDuel.js` asks if that isn't clear
    (`askDuelPlayer` in `closingPrompts.js`). An archived duel then stays open.
  - `types/duel/calc.js` works out what an award earns, with the sums in `rules/`, and what of it fits under the daily cap.
  - `rules/team.js` has the sums for more than two characters, with partial victory (`PARTIAL_VICTORY` in `constants.js`). Nothing live uses it until the last part of Duel 19.
  - `rules/pool.js` says what a duel has to share. For a draw, that goes by `DRAW.POOL` in `constants.js`.
  - `types/duel/details.js` is the Calcs and Inspect buttons on a duel's post: two private views that change nothing.
  - `approval.js`, `undo.js`, `notes.js` and `edit.js` are the buttons on the approval post, sent there by `cmd_EndDuel.js`.
  - `issues.js` shows the warnings and notes about a duel's closing on the approval post. Their texts are `ISSUE` in `constants.js`, and `findDuelIssues` in `types/duel/award.js` works out which a duel has, and `findSceneIssues` in `types/scene/award.js` which a scene has.
  - `payout.js` pays the RPP of an award and takes it back. Each payment is noted in the cap record (`capTracker.js`), so it is made once. Undo reads the amounts from
    those notes, or from the file once they are cleared, and lists whose RPP was taken back in a `rewardStatus` record. DEV only logs payments.
    Scene exp over the daily cap is paid as RPP (`calcOverCapRpp` in `types/scene/calc.js`), also when it was given to a character (`setEntryRpp`).
  - `approvalPrompts.js` asks the DM who clicked a button for more: the menus, buttons and pop-ups of Reject, Edit (duels and scenes) and Note.
  - `types/scene/awardCheck.js` checks that a scene's award says the same as its approval post, and posts in the scene debug channel if not. The scene then stays open.
  - `types/scene/award.js` makes a scene's award and puts it on the approval posts (used by `funcsScene.js`, which sends them).
    It also merges characters for closing and Edit, and keeps what was written under each name (`parts`).
  - `types/scene/approval.js` is Approve, Reject and Undo on scene posts with a file (a scene with only one player can't be approved), and `types/scene/edit.js` is Edit (Staff, Moderators and Builders).
    Buttons on posts from before these files say that they have expired.
  - `types/scene/assignExp.js` is Assign XP, for NPCs and Level 20s: it asks the player, or Staff, who can also change or reset a choice. `types/scene/choices.js` gives the choice,
    saved in the file, and takes it back. `types/scene/logPost.js` makes the exp log post again from the file. An undecided one has a waiting note in the cap record (Scene 5). After the
    deadline (`time.getChoiceDeadline`) nobody can choose or change anything, and a late approval gives RPP (`giveRppToWaiting` in `choices.js`, Scene 6).
  - `types/scene/deadline.js` is the nightly job that gives RPP for what nobody chose in time. `capReset.js` runs it.
  - `FEATURES.AWARDS` in the configs does nothing any more: duels and scenes always use award files. Without one, they stay open. Finish 1 removes it.
  - `closingPrompts.js` asks the questions while a duel is closed, and "officially or as a test" for both (live, used by `funcsDuel.js` and `funcsScene.js`).
  - `participants/roleplay.js` recognizes who took part in a scene, and `participants/prompts.js` asks when a name isn't clear (live, used by
    `funcsScene.js`). `participants/nameMatch.js` says which character a name is, by the limits in `ROLEPLAY.NAME_MATCH`, also for Default in Edit. It uses `rankNames` in
    `utilities/charMatchUtils.js`. Everything else still uses `findClosestMatch` in `charUtils.js`.
  - `replies.js` has the texts that tell a DM why a click did nothing, or what happened instead: `CLICK_REPLY`, grouped by button.
  - `record.js` says what an award looks like. `errors.js` and `report.js` handle refusals and faults. What is posted in a debug channel for someone to
    look at pings the Builders (`BUILDER_PING`). In DEV it notifies nobody.
- **Live commands:** `cmd_EndDuel.js` (`/duel`), `cmd_EndScene.js` (`/scene`), `cmd_Table.js`, `cmd_ExpCap.js`
  (`/expcap`), `menuConclude.js` (message menu).
- **Live logic:** `utilities/funcsDuel.js`, `funcsScene.js`, `funcsTable.js`, `expUtils.js` (caps and `updateDailyExp`),
  `messageUtils.js`, `channelUtils.js`, `promptUtils.js`, `mutexUtils.js`.
- **Timers:** `handlers/timers/capReset.js` posts in the exp log channel at each reset of the daily caps (midnight UTC), and then and at start-up gives RPP for expired choices and clears old days out of the cap records. `bot.js` starts every file in that folder.
- **Events:** `handlers/events/threadUpdate.js` (closes a scene when its thread is archived, with `autoCloseScene` in `funcsScene.js`, and a duel when its mechanics thread is, with `autoCloseDuel` in `funcsDuel.js`; only the live bot, because DEV is on the same server. DEV has the menu "Conclude (Auto)", `menuConcludeAuto.js`), `interactionCreate.js`.
  `handlers/message/avraeBreakMsg.js` deletes a scene break by Avrae (`!br`) in a scene and points to `/scene` (also only live).
- **Paired channels:** `getPairedRPChannel` in `channelUtils.js`. The pairs are `pairChannels` in both configs. `funcsScene.js` locks, reads (`getPairedRoleplayData` in `messageUtils.js`) and closes both as one scene, with one award. Threads have no pair, so closing by archiving ignores it.
- **Database:** `database/dailyExpSchema.js` (daily cap), `levelSchema.js`, `tableSchema.js`.

## Conventions

- **Style:** tabs, Allman braces and `///` doc comments in new code. In existing files, match what is there.
- **Structured constants:** `CAP.DUEL.EXP`, `SHARE.VICTOR`, not flat `SNAKE_CASE`.
- **File size:** keep files in `utilities/awards/` under about 400 lines. `types/scene/edit.js` may be longer, so that Edit's menu stays in one file.
- **Comments are required and must stay current,** because the owner reads the code through them.
  - Every function, constant group and test gets a comment in plain words: what it does, and why if that isn't plain.
  - Each main step inside a function gets a short `//` line.
  - When code changes, fix its comments in the same edit. Don't describe the history of a change.
- **Embeds only,** no components v2.
- **Change only the files a piece needs.** No unrelated edits.

## Gotchas

- **Buttons:** the part of a customId before the first `.` must be a command's name (`duel.approve` goes to `duel`'s
  `button()`).
- **`Mutex.unlock(ch, err)` throws `err`.** In new code, unlock in a `finally`.
- **Building a message should change nothing:** pay RPP and count caps before it, not in it.
- **Tables:** `roleplayUtils.js` uses names that are never defined, so table rewards fail today.
- **Times:** new code uses milliseconds only.
- **Line endings:** the live files use CRLF. Git converts them, so its warnings about this are harmless.
