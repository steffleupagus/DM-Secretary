# Plan: awards in small pieces (duels → scenes → tables)

**Updated:** 2027-01-02 · **On `main`:** Duels 1-15, 17 and 18, Scenes 1-11 · **Now:** Duel 19 (teams) on `duel_teams`. Part 3 of 4 is built, to be run on Replit and in DEV · **Next:** Duel 19 part 4

**This file says what is built next. [plan_awards_details.md](plan_awards_details.md) says how each feature works, in full.**
Read the details for a piece before building it.

Both replace `plan_approvalPipeline.md`, which planned one big merge per type. That file and its code stay on
`_dev_approvalUtils` as a parts shelf (see [The parts shelf](#the-parts-shelf)).

## Goal

Duels, scenes and tables end up sharing one set of code for working out, approving and undoing awards. The live bot gets
there in small steps, and works after every one of them. Work can stop after any piece.

## Rules for every piece

1. **The live bot uses it straight away.** No code goes to `main` for a later piece.
2. **It is small.** Aim for 300 lines of new bot code or less, not counting tests and sample data. If it grows past that,
   split it.
3. **The owner can explain it.** If a part can't be explained in a sentence or two, it is simplified or removed before
   it merges.
4. **It starts on a fresh branch from `main`** and is built in parts, each reviewed and committed by the owner.
5. **It has a way back:** a setting to turn it off, or a pull request that can be reverted on its own.
6. **Replacing and deleting are separate pieces.** Old code goes only after the new code has been live for a week.

Steps for each piece: agree what it does → build and review the parts → tests pass on Replit → try it in DEV → pull request →
publish → watch it live → next piece.

## The pieces at a glance

| Piece | What changes on the live bot | Status |
|---|---|---|
| **Duel 1** | New code checks every duel and reports to the debug channel | **Live on `main`** |
| *Closing a duel* | | |
| **Duel 2** | Concluding a duel from the message menu is private from start to finish | **Live on `main`** |
| **Duel 3** | Players pick the winner from a menu instead of typing a number, or abort the duel | **Live on `main`** |
| **Duel 4** | Players see more when they confirm a duel, such as HP and who was left out | **Live on `main`** |
| *Approving and undoing* | | |
| **Duel 5** | Approval posts keep their data in a file instead of a long link | **Live on `main`**. Switched `on` for live on 2026-12-15 |
| **Duel 6** | The daily cap remembers what each duel used | **Live on `main`** |
| **Duel 7** | DMs can undo an approved duel | **Live on `main`** |
| *What DMs can change* | | |
| **Duel 8** | DMs choose how a rejection is explained, and can reopen it | **Live on `main`** |
| **Duel 9** | DMs can add, edit and remove a duel's one note | **Live on `main`** |
| **Duel 10** | DMs can correct the winner or the amounts | **Live on `main`** (PR 270, 2026-12-19) |
| **Duel 11** | DMs can reverse a correction, or clear them all | **Live on `main`** (PR 271, 2026-12-21) |
| **Duel 12** | DMs can correct a character's level | **Live on `main`** (PR 272, 2026-12-21) |
| **Duel 13** | Nothing new: the old duel approval code is removed | **Live on `main`** (PRs 275 and 276, 2026-12-22) |
| *What DMs can see* | | |
| **Duel 14** | DMs see warnings, such as "closed by someone who wasn't in it" | **Live on `main`** (PR 295, 2026-12-31), with Scene 8, in [parts](#duel-14-with-scene-8-the-parts) |
| **Duel 15** | DMs can see how an award was worked out, and its history | **Live on `main`** (PR 299, 2027-01-01) |
| **Duel 16** | Duel approval posts get the Travel button | Dropped (decision 124) |
| **Duel 17** | Duels are closed when their thread is archived | On `main` (PR 300, 2027-01-01), in [parts](#duel-17-the-parts) |
| *Group duels* | | |
| **Duels 18-21** | Reading them, teams, the maths view, the team editor | Duel 18 is done. Duel 19 is in progress on `duel_teams` |
| *Rewards* | | |
| **Duel 22** | Duels award gold | |
| **Duel 23** | To be decided with gold: what happens to exp over the daily cap | On hold |
| **Duel 24** | Staff can let one award go past the daily cap | |
| *More that DMs can change* | | |
| **Duel 25** | DMs can leave a character out, or add a missing one, such as one from the Omitted list | |
| *Everything else* | | |
| **Scene 1** | Fixes a fault in auto-closing. New code then checks every scene and reports to the debug channel | **Live on `main`** (PRs 277 and 278). 10 scenes without differences by 2026-12-23 |
| **Scene 2** | Scene approval posts keep their data in a file, and staff can close a scene as a test | **Live on `main`** (PR 279). `FEATURES.AWARDS.SCENE` is `"on"` |
| **Scene 3** | Scenes use the new cap record, Undo gives the cap back, the cap resets at midnight UTC for both types, and a message says so each day | **Live on `main`** (PRs 281 and 282). The reset menus and the reset message work too (owner, 2026-12-27) |
| **Scene 4** | RPP is paid when a DM approves, and Undo takes it back | **On `main`** (PR 283, 2026-12-25). Not confirmed yet: the first real payment on live |
| **Scene 5** | Players choose what happens to NPC and Level 20 awards, once each. Staff can change or reset a choice | **On `main`** (PRs 284 and 285, 2026-12-26). Tests pass on Replit, and the owner did basic testing of the Level 20s in DEV |
| **Scene 6** | Awards that nobody chose for become RPP after 30 days | **Live on `main`** (PR 286, 2026-12-27). Tests pass on Replit and in DEV |
| **Scene 7** | DMs can change who an entry belongs to (part 1), and split merged characters (part 2). Parts 3 and 4 were dropped. Part 5 changes the player. Part 6 pays RPP for exp over the daily cap. Part 7 puts buttons in Edit | **On `main`** (PRs 287 to 290, 2026-12-28) |
| **Scene 8** | DMs see warnings on scenes | **Live on `main`** (PR 295, 2026-12-31), with Duel 14 |
| **Scene 9** | Archived scenes are closed by the new rules, with a warning (part 1). Avrae's `!br` can't hide a scene any more (part 2) | **Live on `main`** (PR 296, 2026-12-31). An archived scene and a `!br` are still to be seen on the live bot |
| **Scene 10** | The old scene code is removed, and a scene that can't get its award file stays open | On `main` since 2026-12-31 (PR 297) |
| **Scene 11** | One scene across two paired channels, closed in both (with the old Scene 12). A scene with only one player can't be approved | On `main` (PR 298, 2027-01-01). Not confirmed yet: part 3 (one player) on Replit and in DEV |
| **Scene 13** | A log post for each player of such a scene | Dropped (decision 123) |
| **Tables 1-4** | Table awards work, then gold and loot | |
| **Finish 1-6** | Old settings and the old cap store are removed, and `award.json` is made smaller | |

Order chosen by the owner on 2026-12-14: finish what duels already do, then group duels, then new rewards. Related features are built one
after the other, so none waits half finished. On 2026-12-16 Reject reasons and Reopen moved before Notes, so a rejected duel gets its way back
right after Undo; the two swapped numbers (now Duels 8 and 9).

**Changed on 2026-12-22 (owner, decision 63): scenes come before the rest of the duels.** Scenes pay RPP and use up caps while a post is
being built, and can't be undone properly, which is more serious than what the remaining duel pieces fix. The pieces keep their numbers, so
the table above isn't in building order. This is:

1. **Scenes 1 to 4.**
2. **Scenes 5 and 6:** the NPC and Level 20 choices, and their deadline.
3. **Scene 7, all seven parts in order:** everything today's Edit button does, then splitting merged characters, Change Player, and
   RPP for exp over the daily cap, then buttons in Edit (decision 93). All on `main`. Parts 3 and 4 were dropped (decisions 88 and 89).
4. **Duel 14 with Scene 8:** warnings, the same for both.
5. **Scenes 9 and 10:** auto-closing by the new rules, then the old scene code goes.
6. **Scene 11:** paired channels (owner, 2026-12-29, decision 104). Scene 12 is part of Scene 11 (decision 115), and Scene 13 was dropped (decision 123).
7. **Duels 15 to 25,** without 16, which was dropped (decision 124).
8. **Tables 1 to 4,** then **Finish 1 to 6.**

If group duels are wanted sooner, the first good place for a break is after step 3: by then everything on a scene's approval post has been
replaced.

**What can't be swapped:**
- Duel 2 before 3 and 4, which ask their questions its way.
- Duels 5, 6, 7 in order. Undoing needs to know what a duel used.
- Duel 10 before 11 and 12. (Duel 9 came before 10 so a correction's reason could go in the notes post; with one note there is none, and the reasons are in the award file, decision 49.)
- Duels 10 and 14 before 17: an auto-closed duel without a clear winner needs a warning and a way to set it.
- Duel 7 before 23: nothing should be paid that can't be taken back.
- Duel 13 before 18: the old code that reads duels has to be out of the way first. Duels 18 to 21 in order.
- Duels 18 to 21 before 25: with only two characters there is nobody to leave out or add.
- Scenes 1 to 6 in order. They need no duel piece after 13: Scene 2 brings the Travel button for scenes itself, and Scene 4 leaves out RPP
  for exp past the cap until Duel 23 is decided.
- Scene 7 part 1 needs no duel piece either: it builds leaving a character out, for scenes. Duel 25 later adds that to duels.
- Scene 7 part 1 before part 2, which needs the `parts` in the file. Parts 5 and 6 don't need each other.
- Scenes 5, 7 part 1 and 9 before 10: the old Assign NPC XP, Edit and auto-close code can only go once each has been replaced.

## Duels

#### Duel 1: Shadow mode (live on `main`)

After `/duel` closes a duel, the new code works it out again and posts a comparison in the duel debug channel. It saves and
pays nothing. (Duel 5 replaced the comparison with the award file, and Duel 13 removed it, with the setting that turned it off.)

- **Finished when:** 10 to 20 real duels show no unexplained differences, including companions or summons, big level gaps,
  long fights and unusual names.

### Closing a duel

#### Duel 2: Close duels through the interaction (live on `main`)

A small change of structure. Today `/duel` passes the channel along and posts its questions there, so they can never be private. From now on it
passes the interaction (the command someone ran) and asks through that.

- **What people notice:** when staff conclude a duel from the message menu, only they see the questions, and they confirm it alone. Today those
  questions are posted for everyone. `/duel` looks the same.
- **Still posted for everyone:** the transcript, the scene breaks, the summary and the Start New Duel button.
- **Includes:** deleting the old typed-command code in `/duel`, which the bot no longer calls, and a 👍 beside each player who has approved.
- **Doesn't wait for Duel 1:** no exp changes, so it can go live while shadow mode is watched. So can Duels 3 and 4.
- **Way back:** revert the pull request.
- **Test in DEV:** close a duel both ways, each with 👍, 👎 and no answer, and once with both characters still standing; with a second account,
  check that no question shows up from the message menu. In DEV, `/duel` also has a `private` option to test that without the menu.
  It posts nothing anywhere, so the same duel can be closed again and again. The second tester needs the Builder, Staff or Helper role in DEV.

#### Duel 3: A menu to pick the winner (live on `main`)

When the HP left doesn't show who won, the bot asks. Today someone types `1`, `2` or `c` in the channel, and any message with a
digit in it counts as the answer. This piece replaces that with a menu: one option per character, with level and HP left, and
Cancel. The question also shows each character with their player.

- **Same as today:** it only appears when the HP doesn't settle it. The two players, whoever ran the command and staff can answer.
  The first answer counts. No answer in 30 seconds cancels, and so does Cancel.
- **From the message menu** the question is private, so only the staff member answers.
- **Abort Duel** is also in the menu, for anyone who may answer, for example when a player left. It ends the duel with no winner, no exp,
  no transcript and no approval post, and gets both channels ready for the next duel. Cancel only stops the closing: the duel stays as it was.
- **Includes:** the reader now also picks up each character's full HP, to show "HP: <12/40>".
- **Way back:** revert the pull request. The typed version is deleted in Duel 13.
- **Test in DEV:** pick each character; Cancel; let it run out; an answer from someone who isn't in the duel; chatting numbers while
  it is open; both ways of closing a duel;
  Abort, check that `/duel` no longer finds it, then start a new duel in the same channels.

#### Duel 4: Player confirmation

The 👍 / 👎 question shows each character's HP left and who was left out, with what to do about it. If the winner or HP is wrong, players press 👎 and tell a DM. The bot says what it is doing while players wait,
and its refusals say what was missing.

- **Same as today:** 👍 from both players, 👎 from either, yes after 30 seconds, and staff can decide.
- **From the message menu, a last question:** close officially, or as a test. A test shows the result and transcript only to the moderator, and posts
  nothing, so the duel stays open. No answer closes nothing. It works on live too.
- **Way back:** revert the pull request.
- **Test in DEV:** from the message menu: officially, as a test, no answer, and Abort as a test; a duel with a companion; one with a character that never ran `!setup`; 👍, 👎 and no answer. Too little RP can't be tried there,
  because DEV has no minimum. An automated test covers it.

### Approving and undoing

#### Duel 5: The award file

The DM approval post carries an `award.json` file made by the new code. The buttons read that file instead of the long
"Data" link. Players and DMs see the same amounts and the same buttons.

- **Why:** everything after this needs the post to remember more than a link can hold.
- **Three parts,** reviewed one at a time and merged together:
  1. Save an award in a post's file, and read it back. Nothing on the live bot uses it yet.
  2. Closing a duel puts the file on the approval post, if the setting is on. Until part 3, the buttons still use the link.
  3. The buttons read the file, and save the decision in it. One click per post at a time. An approval cut off by a restart is refused
     afterwards, and a DM checks it by hand, until the cap record (Duel 6) can carry on safely.
- **Safety:** if the new code refuses a duel, breaks, or gets another result than the old code, the post uses the old link as today, and the
  debug channel says why.
  Posts made before this piece keep working.
- **Way back:** a setting. Posts that already have a file keep working after it is turned off.
- **Test in DEV:** approve and reject; each of 👑 ⏸️ 💀 🔀; a post made before the change; a restart between closing and
  approving.
- **Starts after:** Duel 1 is finished, because from here the new exp is the real exp.

#### Duel 6: A cap record for each duel

Today the bot keeps one running total per character, so it can't tell which duel used how much. A new record keeps each
approved duel's share. Players see the same cap.

- **Exp log:** shows when that day's cap resets, as a countdown.
- **Includes:** `/expcap` and its Staff reset read the new record for duels. Scenes keep using the old one. Staff and Moderators
  can step back through the days the record keeps.
- **Changes:** usage counts on the day the duel was **closed**, however late it is approved.
- **Known effect:** nothing is carried over, so on the day this goes live a character could use the duel cap twice.
- **Test in DEV:** two duels on one day that go over the cap; one approved a day late; `/expcap` before and after; a reset.

#### Duel 7: Undo

An approved duel gets an Undo button. It gives back the cap, deletes the exp log post and puts the approval buttons back.

- **Four parts:** 1. the cap record can take a duel back out (built); 2. approving puts the Undo button on the post (built); 3. the Undo click (built). Tests pass on Replit (2026-12-15).
  4. an approval keeps its progress in a small Mongo record (`rewardStatus`) instead of the file, so the file is edited once and a restart
  never posts the exp log twice (added and built 2026-12-16; tests pass on Replit, DEV checks passed). Built on `duel_interaction`.
- **No "being undone" mark yet (decided 2026-12-15).** Every step of Undo can be done twice without harm, so a click after a restart
  just starts again. Scenes don't get one either: their Undo deletes the exp log post first, from Scene 5 on (decision 75).

- **Test in DEV:** approve → undo → approve gives the same amounts; double clicks do nothing extra; a restart in the middle
  can be finished by clicking again. For part 4: a restart while the bot waits for the reason (the next click asks again), and
  one after the exp log post (the next click reuses it and its reason), are each finished with one exp log post.

### What DMs can change

#### Duel 8: Reject reasons and Reopen

Rejecting asks how to explain it: a written reason, none, or no exp log post at all. A rejected duel can be put back up for approval.

- **Replaces typing the reason in the channel** with the menu scenes use: privately, with a pop-up for the reason. It is built once for every
  type, and scenes switch to it in Scene 2.
- **Before Notes (owner's choice, 2026-12-16),** so that a rejected duel gets its way back (Reopen) right after approved ones got Undo.
- **Groundwork for Notes (owner's request, 2026-12-16):** the parts the reason and notes share are built in the shape notes need, with
  nothing new on the live bot: the reason saved as a comment in the file, one text pop-up for both, and a way for any button to open with
  a pop-up. The Note button and the notes post stay in Duel 9.
- **Four parts,** reviewed one at a time and merged together, on `duel_interaction`: 1. the menu and the pop-up (`approvalPrompts.js`, built);
  2. Reject asks with them, and saves the reason as a comment (built); 3. Reopen (built); 4. a button can open with a pop-up (built).

- **Changed in Duel 9 (decision 48):** the reason is the duel's note, so Reopen no longer removes it.

- **Test in DEV:** each choice; reject → reopen → approve.

#### Duel 9: Notes

A duel has one note, for DMs and players. Any DM who can click its buttons can add it or edit it, whoever wrote it, and sending it empty
removes it. It shows on the approval post and in the exp log.

- **One note (owner, 2026-12-18, decision 47):** chosen because many notes were getting too complicated. This replaces the notes post,
  the menu, removing only your own notes (decision 32), the history of old text, and the limit on all notes together (decision 46).
- **A rejection's reason is the note (owner, 2026-12-18, decision 48).** Reject's Explain opens with the note as it is, and what is
  sent replaces it. None and Silent leave it alone, and Reopen keeps it.
- Part 1 (several notes, adding only) was committed, then reworked to one note on the same branch.
- **Also: clearer error reports (owner, 2026-12-19; built, tests pass on Replit).** Debug channel reports color the call stack and attach the
  JSON data, also when a duel breaks or is refused before there is an award. DEV posts get a Break button to try it.

- **Test in DEV:** add, edit and remove the note, each before and after approval; another DM editing it; Explain with a
  note already there; None and Silent keep the note; reject → reopen keeps it, and approving then shows it unless it is removed.
  Break: the debug channel gets the colored call stack, the link and `award.json`, and the duel can still be approved.

#### Duel 10: Corrections

Staff, Moderators and Builders can pick the other winner or set an amount by hand, with a reason, before approving. This replaces 👑 ⏸️ 💀 🔀.

- **Who (owner, 2026-12-19, decision 51):** edits in general are for Staff, Moderators and Builders only. Anyone in the approval channel can
  still approve, reject and write the note. Helpers without one of those roles can use the four old buttons today, and can't correct a duel
  once part 3 removes those. That is intended (owner, 2026-12-19).

- **The reason is only in the file (owner, 2026-12-19, decision 49),** so that corrections take no room in the posts. The approval post and
  the exp log post only get one line, "Manually updated by a DM". DMs read the reasons with Inspect (Duel 15).
- **Three parts,** reviewed one at a time and merged together, on `duel_interaction`: 1. the Edit button and changing the winner (`edit.js`,
  built); 2. setting an exp amount by hand (built); 3. removing the four old buttons (built), last, so that DMs always have a way to correct a duel.

- **Test in DEV:** each result the old buttons gave can still be made; changing the winner updates the exp for both. For part 1: change the
  winner and back; approve, undo, reject and reopen a changed duel; Cancel and a closed pop-up; the reason is only in `award.json`.
  For part 2: set each character's exp, set it to 0, empty it again, type something that isn't a number; change the winner afterwards, which clears it; make it a draw and back; approve
  and check `/expcap`; someone with only the Helper role is refused.
  For part 3: a new post has no 👑 ⏸️ 💀 🔀; clicking one on a post from before gives it the new buttons and decides nothing; Recalculate in both
  menus, also with both characters standing.

#### Duel 11: Reverse corrections

DMs can take back the latest correction, one at a time, or clear them all, which puts the duel back as it was closed. Staff can only take
back their own; Builders and Moderators anyone's. What is taken back is deleted from the file, and "Manually updated" goes once nothing is
left (decision 56).

- **Where:** "Reverse Last Change" and "Clear All Changes" in Edit's first menu, once there is something to take back. Reverse says the exp it goes
  back to, or "Undo winner override" (owner, 2026-12-21: no names there). Each is done as soon as it is picked. Clear All can't be undone.
- **One part,** as it is small: a new file, `reverse.js`, and small changes in `edit.js` and `approvalPrompts.js`.
- **Way back:** revert the pull request. Nothing new is saved in the file.
- **Also (owner, 2026-12-21):** the exp log post pings only players who got exp, so a rejection, or a player set to 0, pings nobody.
  This is in the live code (`postApprovedExp` in `funcsDuel.js`), so it applies to posts without a file too.

- **Test in DEV:** change an amount twice and reverse it twice; reverse a new winner that cleared an amount; make it a draw, then pick the
  other winner, and reverse that; Clear all, also with both
  characters standing; another DM's correction as Staff and as a Moderator.

#### Duel 12: Level Correction

A new option in Edit's menu, which works the duel's exp out again.

- **What it does (owner, 2026-12-21, decision 58):** Staff, Moderators and Builders pick a character and type the right level. Players often
  notice a wrong level only after the duel was closed. It corrects this duel only: the bot's own record of the level is still updated
  with `!xp`, as today. Exp set by hand is cleared for both characters, as it was meant for the old level (owner, 2026-12-21). Staff can
  set it again, and reversing the correction brings it back.
- **A reminder (owner, 2026-12-21):** approving a duel with a corrected level adds "Level overridden. Run `!xp`" under that character in the exp log post. Until they do,
  `/expcap` and their next duel still go by the old level.
- **It needs a reason,** works on waiting posts only (undo or reopen a decided duel first), and can be taken back with Reverse Last Change
  and Clear All Changes.
- **One part,** as it is small (built 2026-12-21).
- **Moved out (owner, 2026-12-21, decision 57):** Skip, and adding a missing character, are now Duel 25.
- **Left out (owner, 2026-12-21, decision 59):** Raw, for editing a character's data directly. HP, players and names can't be edited in duels.
  Scenes don't get it either (decision 90).
- **Way back:** revert the pull request.
- **Test in DEV:** correct the winner's level, then the loser's, and check both amounts and the levels on the post; type a level that doesn't
  exist; correct a level when exp was set by hand, which clears it; reverse it, and clear all; approve, and check the reminder in the exp log post; run `!xp` and check `/expcap`; undo an approved duel, correct it
  and approve it again.

#### Fixes before Duel 13 (live on `main`)

From a review of Duels 1-12 (2026-12-21). Its four bugs are fixed. Merged and deployed 2026-12-21 (PR 274).

- **Fixed: a failed reaction can't hold up a decision or an undo.** By then the exp is saved, so it is only logged. An archived thread is
  opened first, so that the reaction works.
- **Changed (owner, 2026-12-21):** a rejected duel's exp log post no longer has "Log Your Rewards". On an approved one, "Daily Cap" now comes
  after it, as the last field (a line inside it since 2026-12-31). A rejection also no longer says "Exp reduced to 0% pre-cap".
- **Fixed: closing Reject's pop-up no longer blocks the post.** Reject asks first and locks only to save, as Edit does. If another DM
  decided the duel or changed the note meanwhile, nothing is rejected, and the typed reason is given back to copy.
- **Fixed: the same duel can't be closed twice.** A `/duel` that is refused no longer releases the lock of another one.
- **Changed (owner, 2026-12-21):** a duel the new code refuses is posted to the debug channel as an error, with the reason, the award as far
  as it got (`award.json`) and the live bot's duel (`data.json`). It still gets an approval post without a file, until Duel 13.
- **Corrected (owner, 2026-12-21):** the level 19 loser's exp is 1,225, not 1,125, in both the old and the new table. Posts already waiting
  keep the amount in their file.
- **Fixed: Set Exp is refused for levels 0-2.** They can't earn exp from duels, so any amount was paid as 0 without a word. The menu now
  says so. Level Correction and Recalculate still work.
- **Fixed: one DM's name on a decision.** If another DM's click finishes a decision that was cut off, the post names the first DM, as the
  file does.
- **Test in DEV:** correct a level to 2 and try Set Exp on that character; approve, undo, reject and reopen a duel whose thread is archived; approve one whose initiative post was deleted; reject
  one and check its exp log post; close Reject's pop-up and approve straight away; run `/duel` in the RP channel while another waits for 👍.

#### Duel 13: Remove the old code (live on `main`)

Deletes the old duel approval code, the data link and shadow mode. Not only deletions: one thing changes first.

- **A duel the new code can't award stays open (owner, 2026-12-21, decision 61).** It used to be closed with an old-style post, which goes away
  here. Instead, the award is made before anything is posted. If that fails, nothing is posted, whoever closed it is told why, the debug
  channel gets the reason and the data, and the duel can be closed again later. Until group duels, staff can't force-close anything but a 1v1.

- **Starts after:** the fixes above are merged and live (done, 2026-12-21). The other checks are done too (owner, 2026-12-21): no errors in the debug channel, and no
  old-style posts waiting for approval.
- **Three parts,** each its own pull request:
  1. **Move the reader (live, 2026-12-22).** The code that reads a duel out of Avrae's messages, and makes its transcript, moves
     unchanged from `funcsDuel.js` to `awards/types/duel/parse.js`. Nobody notices anything.
  2. **A duel that can't be awarded stays open (live, 2026-12-22),** as above. The approval post now goes out before the
     scene break, with its buttons already on it. If it can't be sent, the duel stays open too, though its transcript has been posted by then.
     Anything but a 1v1 is refused before anyone is asked who won, also from the message menu. A duel that can't be closed can be aborted
     instead, by its players with /duel and by staff from the message menu (owner, 2026-12-21, decision 62). Also fixed: `/duel` searched 500 messages, not the 1,000 it was meant to.
  3. **Delete the old code (live, 2026-12-22):** the old approval buttons and their code, the Data link, shadow mode, the old exp
     tables and the prompts nothing uses any more. Three things change besides:
     - A post without an award file can't be used any more. Its buttons say that they have expired. **Check that none is waiting before publishing.**
     - The setting `FEATURES.AWARDS.DUEL` no longer does anything: duels always use the award file and the cap record. It goes in Finish 1.
     - There is only one calculation, so there are no two results to compare. The duel is also read only once (owner, 2026-12-22): the award is
       made from what the players confirmed. Only the levels are looked up again. If one was updated with `!xp` meanwhile, the closing is
       canceled and the players are told to try again (owner, 2026-12-22). That isn't an error, so the debug channel gets nothing.
- **Way back for part 3:** revert the pull request. Posts made meanwhile have no Data link, but the old code only used that without a file.
- **Test part 1 in DEV:** close a duel with `/duel` and one from the message menu, on its initiative post and on a message in the middle. The
  transcript and the approval post must look as before.
- **Test part 2 in DEV:** close a duel normally, from `/duel` and from the message menu; try the message menu on a fight with three characters
  who have levels, which must say why it can't be closed: try Leave Open, then Abort Duel; take away the bot's right to attach files in the DMs' channel and close a duel, which must say "Duel Not
  Closed" and leave no scene break; give the right back and close the same duel.
- **Test part 3 in DEV:** close a duel and look at the approval post (no Data link; Approve, Reject, Edit, Note and the DEV row). Add a note, edit the
  winner, approve, check the exp log post, undo, reject, reopen. Then the same buttons on a post that was already waiting before the update, and
  Undo on one that was already approved. `/expcap` shows the duel. If there is still a post from before Duel 5, click a button on it. Run `!xp` to
  change a level while the 👍 question is open: the reply is "Duel Canceled" with the old and new level, and closing it again works. Close a duel
  with both characters standing and pick the winner; also one from the message menu.

### What DMs can see

Their own steps and tests are written here just before each is built.

| Piece | What it does |
|---|---|
| **Duel 14: Warnings for DMs** | Shows problems on the approval post: closed by someone who wasn't in it, initiative still active, too little RP, characters left out, a winner picked by hand. Serious ones block Approve. Also adds HP left and the number of rounds to the post, and turns it orange when there is a warning |
| **Duel 15: Calcs and Inspect** | Two private views, with a button each in a second row on every approval post of a duel: how each amount was worked out, and who did what, with the reason for each correction. Decisions that were undone aren't shown, because the file doesn't keep them. Duels that were posted before this get the buttons at their next change (Approve, Edit, Undo) |
| **Duel 16: Travel button** | Dropped (decision 124). Only scenes have the button |
| **Duel 17: Archived threads** | Archiving a duel's thread closes it and posts it for approval, marked "auto-closed". If the winner isn't clear, Staff, a Moderator or a Builder must set it with Edit first. A duel that is still going on, or isn't a 1v1, stays open, and the debug channel is told |

#### Duel 17: the parts

**Part 1: duels with a clear winner (built and tested 2027-01-01).**

- **What players notice:** archiving a duel's mechanics thread closes its duel. They get the usual transcript, summary and scene breaks, and aren't asked anything. The summary's footer says "Duel auto-closed", and the thread ends archived.
- **What DMs notice:** the post has the warning "Auto-closed (unconfirmed)". Too little roleplay, or none, is only a warning too. Inspect says "Auto-closed".
- **What stays open, with a post in the debug channel that pings the Builders:** a duel whose initiative is still pinned, and one that isn't a 1v1 (until group duels are supported). It is posted again each time the thread is archived, until someone cleans it up.
- **Nothing happens** if there is no duel, or the latest one is closed already.
- **Only the live bot does it** (decision 110). In DEV, the menu "Conclude (Auto)", before "Conclude Scene (Auto)", closes the latest duel when used in a duel's mechanics thread, and a scene anywhere else. Its name changed, so the DEV commands have to be deployed again.
- **Way back:** revert the pull request.
- **Test in DEV,** with "Conclude (Auto)" in a duel's thread:
  1. After a finished duel: the DMs' post is orange with "Auto-closed (unconfirmed)". The thread has the transcript and a scene break, and the RP channel has the summary. Once more: "No duel was closed", and nothing is posted.
  2. Before `!i end`: nothing is closed, and the debug channel links to the initiative.
  3. After a duel with three characters: the same, with the reason.
  4. Close a duel with `/duel` and one from the message menu, because their last steps were moved into a function of their own.
  5. In a scene's channel, the menu still closes the scene.
- **Watch on the live bot,** because DEV can't show it: the first archived duel thread ends archived. Duels that were finished but never closed are sent to the DMs when their thread is archived, also old ones, and ones from DEV in the same channels.

**Part 2: duels without a clear winner (built 2027-01-01, to be run on Replit and in DEV).**

- **Since Duel 18, only if both are standing** (decision 128). With both at 0 HP, it is a draw.
- **What players notice:** the duel is closed as in part 1. The summary says "❔ Undecided" for both.
- **What DMs notice:** the post has the warning "No clear winner by HP", "❔ Undecided" for both, and 0 exp. Approve is greyed out until Staff, a Moderator or a Builder sets the winner, or a draw, with Edit (decision 127). Helpers can reject it. The warning stays afterwards.
- **Edit** has no Set Exp until there is a winner, because picking one clears exp set by hand. Reverse can take the winner back, and Approve is then greyed out again.
- **Calcs** says "No winner set". Inspect shows that the duel was undecided before the change.
- **Way back:** decide the undecided duels first, then revert the pull request. The older version can't handle a duel without a winner.
- **Test in DEV:** close a duel where both are standing with "Conclude (Auto)".
  1. Approve is greyed out, and both are "❔ Undecided". Try Calcs.
  2. Edit: pick a winner. Approve works, and the exp is as usual. Reverse it: Approve is greyed out again.
  3. Edit: a draw. Both get the same, and it can be approved.
  4. Reject another one, then Reopen it: it is undecided again.
  5. `/duel` on such a duel still asks who won, and a normal duel can still be edited, reversed and approved.

#### Duel 14 with Scene 8: the parts

Proposed on 2026-12-28, with the owner's changes. Too much for one review, so each part can go live by itself. Duels come first, because they are simpler, and scenes then use the same code.

| Part | What it is about | Status |
|---|---|---|
| **1** | Warnings on duels: closed by someone else, from the message menu, too little roleplay, winner picked by hand, who was left out. The post turns orange. Has the shared code | Built 2026-12-28. Tests pass on Replit and in DEV |
| **2** | Closing a duel from the message menu when the initiative is still pinned or nobody wrote anything: a warning instead of a refusal. Also a warning when there were too many messages to read | Built 2026-12-28. Works in DEV (owner, 2026-12-29) |
| **3** | More on the duel's post: the number of rounds, the closing time in each reader's time zone, and Approve greyed out when there is nothing to award | Built 2026-12-29. The time of the decision moved to its own line in part 4 (owner) |
| **4** | Warnings on how a scene was closed: by someone else (only with `/scene`), from the message menu (only a note), too little roleplay, only one player (a warning), too many messages to read. Also the closing time in each reader's time zone on the DMs' post, as duels have it (owner, 2026-12-29) | Built 2026-12-29. Works in DEV (owner, 2026-12-30) |
| **5** | Who is who in a scene. How sure a name match is decides between the character, the character with a note, and an NPC with a note. Warnings for an unknown player, and for an NPC whose player has none of the NPC or legacy roles (decisions 98 to 100). In two steps: first the two warnings, then the name matching | Steps 1 and 2 built 2026-12-30. Both work in DEV (owner, 2026-12-30). Step 3 built 2026-12-30, to be run on Replit and in DEV |

#### Duel 14, part 1: warnings on duels (built 2026-12-28; to be tried in DEV)

- **What DMs notice:** at the top of the post, in its description, a heading "⚠️ Warnings" with a list, and an orange post. Below the warnings, also in the description, a bold line "ℹ️ Info" with a list of what is only worth knowing (owner, 2026-12-30; it was a field below the characters). Too little roleplay is said in the character's own field.
  - Warnings: Closed by non-participant @name · Winner manually selected by @name. In the character's field, behind the posts and characters: ⚠️ Low RP
  - Info: Force close by @name
  - A field "🚫 Omitted (No Level)" below the characters, each name on its own line (owner, 2026-12-30; it was part of Info)
  - The warnings were a field above the characters at first, but weren't visible enough (owner, 2026-12-28).
  - Short on purpose (owner, 2026-12-28).
- **Nothing is blocked,** and no exp changes. Approve works as before. The exp log post for players says nothing about it.
- **Closing from the message menu is only a note,** with who did it (owner, 2026-12-28, decision 94). "Closed by non-participant" is only for `/duel`.
- **The warnings stay** through Edit, Note, Approve and Undo.
- **In the file:** `closure` (who closed it, and from where) and `issues` (codes, not texts). Posts from before this have neither, and show nothing.
- **Way back:** revert the pull request. The older version ignores both.
- **Test in DEV:**
  1. Close a duel with `/duel` as one of its players, with a clear winner: no warning, and no orange. With a companion or summon in the initiative, there is a note with its name.
  2. Close one with `/duel` as someone who wasn't in it: "Closed by non-participant", in orange.
  3. Close one with both characters standing and pick the winner: "Winner manually selected by" and who picked.
  4. Close one from the message menu, with a clear winner: "Force close by" and who did it, under "Info" in the description. The post isn't orange.
  5. On an orange post: change the winner with Edit, add a note, approve, then undo. Every warning is still there once, and the characters are right.
  6. "Low RP" only shows in DEV for a player who wrote nothing (part 2), because any other amount is enough there.

#### Duel 14, part 2: closing a duel that /duel refuses (built 2026-12-28; works in DEV, owner, 2026-12-29)

- **What staff notice:** from the message menu they can now close a duel while an initiative is still pinned in the mechanics channel, and one where nobody wrote anything. `/duel` still refuses both.
- **Only initiative posts count as pinned** (owner, 2026-12-28), whether their combat has ended or not. Before, any pinned message stopped `/duel`.
- **The last question** from the message menu now has four buttons, on live too (owner, 2026-12-28, decision 101): Close Officially, **Send Approval**, Close as Test and **Cancel**.
  - Send Approval only sends the DMs their post, marked "Approval only, nothing was closed". Nothing is posted in the duel's channels, so an older duel can be sent again. The transcript is only shown to the staff member.
  - **It can give exp twice:** the bot doesn't know that a duel was approved before. The question says so.
  - Scenes get Cancel too, but not Send Approval on live, because Close Officially from the message menu already posts nothing in the scene's channel. DEV has it for them, for testing. It was called Test with Approval until 2026-12-30 (owner).
- **While an initiative is pinned,** `/duel` is refused. Only the pin counts, because that is how Avrae tracks an active initiative (owner, 2026-12-28).
- **Close Officially is greyed out only if the duel has a break on both ends** (owner, 2026-12-29): its own initiative post, and a scene break or another finished duel after it. It can't be aborted then either. So the most recent duel can always be closed officially, also if a new one has started below it. That puts a scene break in the new one, so use Send Approval then.
- **The roleplay goes by the last scene break** from the message menu too, as with `/duel` (2026-12-29). Before, it was read both ways from the clicked message, so what was written before a later `!br` still counted. For a duel that was closed before, it is what was there at the time.
- **What DMs notice:** more warnings, all in orange.
  - Initiative still pinned
  - Initiative not marked as ended (below)
  - Low RP for both characters if nobody wrote anything. "Links" then says "No roleplay".
  - Only partly read: RP (or duel, or both). Also with `/duel`. The bot reads up to 500 roleplay messages in each direction, and 1000 of a duel from its initiative post.
- **A duel that ended without the mark** (owner, 2026-12-29). Avrae only marks its initiative post as ended, and unpins it, after sending a private report to the player who ran `!i end`. If their DMs are closed, it does neither. Staff can close such a duel from the message menu, by any of its messages, because the bot then goes by Avrae's "Combat ended." message. The bot doesn't take the pin off, so staff have to, or `/duel` stays refused in that channel.
- **The combat must have ended.** Until then Avrae's post doesn't have the final HP, and the bot can't read the duel. Staff are told to end it with `!i end`.
- **Aborting** a duel without roleplay is only offered with `/duel`, because from the message menu it can now be closed.
- **Way back:** revert the pull request. The older version passes over the new warnings.
- **Test in DEV:**
  1. Finish a duel, then pin its initiative post again. `/duel` refuses it. From the message menu it closes, with "Initiative still pinned". With another message pinned instead, `/duel` closes it as usual.
  2. Start a duel and don't end it. From the message menu it is refused, with "No finished duel found".
  3. Finish a duel without writing any roleplay since the last scene break. `/duel` refuses it. From the message menu it closes, with "Low RP" for both and "No roleplay".
  4. A normal duel with `/duel`: none of these.
  5. Close and approve a duel. Start a new one in the same channel and don't end it. From the message menu on the older duel: Close Officially is greyed out. Send Approval gives the DMs a post, and nothing appears in the duel's channels. `/duel` is refused. Then end the new duel and close it with `/duel`, as usual.
  6. Close your DMs for the server (Privacy Settings), finish a duel with `!i end`, and check that its post is still pinned without "COMBAT ENDED". `/duel` refuses it. From the message menu it closes, with "Initiative not marked as ended". Then unpin the post.
  7. Cancel, on a duel and on a scene: nothing is posted.
  8. "Only partly read" needs more than 500 messages, so only the tests cover it.

#### Duel 14, part 3: more on the duel's post (built 2026-12-29; works in DEV, owner, 2026-12-30)

- **What DMs notice** on the approval post:
  - The number of rounds, behind the link to the duel.
  - One field "Links" with the roleplay, the duel and the transcript (owner, 2026-12-29). Without a transcript, as with Send Approval, its line is left out. Posts from before this keep "Start Links" and "Transcript".
  - When the duel was closed, in the footer, in their own time zone. Before, it was the server's time.
  - Once decided, the decision's field says when, also in their own time zone, and who on the line below it (owner, 2026-12-29). The footer no longer has the DM's id.
  - Approve is greyed out while nobody would get any exp: the loser is below Level 3, or a DM set both to 0. It can be clicked again once an edit gives someone exp. Such a duel is finished with Reject.
- **Only duels.** Scenes get the closing time in part 4 (owner, 2026-12-29). Approve isn't greyed out for them, because a scene without exp can still have NPCs or Level 20s whose players choose.
- **Exp and closing stay the same.** Players notice nothing: the Duel Complete summary still shows the server's time.
- **Way back:** revert the pull request. Posts made meanwhile keep working.
- **Test in DEV:**
  1. Close a duel. The post shows the rounds, and "Closed" with your own time.
  2. Set both characters' exp to 0 with Edit: Approve is greyed out. Set one to 100: it can be clicked again.
  3. Approve. The footer only says when it was closed, and "Duel Approved" says who, when, and has the link. Undo: the footer explains the buttons again.
  4. Approve a duel whose post was made before this part. It works, and gets the new footer.

#### Scene 8, part 4: warnings on how a scene was closed (built 2026-12-29; works in DEV, owner, 2026-12-30)

- **What DMs notice** on a scene's approval post, shown as on duels: the warnings at the top, an orange post, and "ℹ️ Info" below the warnings (owner, 2026-12-30).
  - Warnings: Closed by non-participant @name (only with `/scene`) · Only partly read: RP · Only one participant. In a character's field, behind the length: ⚠️ Low RP
  - Info: Force close by @name (from the message menu)
  - The footer ends with when the scene was closed, in their own time zone, instead of the server's time.
- **What players notice on an approved scene's exp log post:** the field "Log Your Rewards", as on duels (owner, 2026-12-30). It comes last, below the link to the scene. A rejected scene doesn't have it.
- **When the daily cap resets** is now a line in that field, "**Daily Cap Reset**" with the time, on duels and scenes (owner, 2026-12-31). It was a field of its own, "Daily Cap". Posts sent before keep it.
- **Low RP** is for a character who wrote too little to earn anything. They already showed as "Skip", the same as someone who was left out on purpose. Edit works it out again, because merging or splitting changes it.
- **Only one participant** counts everyone on the post, also who is skipped. An unknown player counts as another one (decision 122).
- **Only partly read** comes from 500 messages on (in each direction, from the message menu).
- **A long scene** has several posts, which DMs decide one by one. What is about the whole scene is on each of them.
- **Nothing is blocked,** no exp changes, and players see none of it.
- **What players notice: one answer is enough** (owner, 2026-12-29, decision 102). After `/scene`, one 👍 closes the scene and one 👎 cancels it, from any of its players, whoever ran the command, or Staff. Before, every player had to press 👍, and whoever ran it couldn't answer if they weren't in it. Without an answer it still goes on after 30 seconds. Duels still need both players.
- **Anyone may close a scene** with `/scene`, whatever their role and whether or not they took part. That is intended (owner, 2026-12-29, decision 103). "Closed by non-participant" stays a warning, and bystanders can't answer someone else's `/scene`.
- **Closed by itself** is a warning since Scene 9. Before, only the title said it.
- **Way back:** revert the pull request. The older version ignores the warnings.
- **Test in DEV:**
  1. A normal `/scene` that you took part in, with a second player: no warnings, and "Closed" with your own time.
  2. `/scene` by someone who wrote nothing: "Closed by non-participant".
  3. Close a scene from the message menu: only "Force close" in Info, and the post isn't orange for it.
  4. A scene with only your own characters, one of whom wrote about 300 characters: "Only one participant", and "Low RP" on that character. Then use Edit to merge them into another: "Low RP" goes. Reset brings it back.
  5. Note, Approve and Undo on such a post: the warnings stay. The exp log post has none.
  6. "Conclude Scene (Auto)": the footer ends with "Scene auto-closed" and the time.
  7. `/scene` with two players: one 👍 is enough. Again, run by a Helper who isn't in the scene and has no Staff or Moderator role: their 👍 counts.

#### Scene 8, part 5, step 1: an unknown player, and an NPC without a role (built 2026-12-30; works in DEV, owner, 2026-12-30)

- **What DMs notice** on a scene's approval post, on a line of its own below what the character wrote (owner, 2026-12-30). A warning turns the post orange:
  - ⚠️ Unknown player: nobody knows who played them, so they get nothing. Edit's Change Player sets the player.
  - ⚠️ No NPC role: the NPC's player has none of the NPC or legacy roles (`npcRoles` and `legacyRoles` in the config). A character that was never `!setup` is an NPC too, so they get it as well.
  - ℹ️ Not in server: the player left, or their account was deleted (owner, 2026-12-30). Only worth knowing, so it doesn't turn the post orange. It is about any player, not only of NPCs. Nothing is said about their roles then.
- **If a player can't be looked up,** as when Discord doesn't answer, neither is shown.
- **Edit works them out again** for the players whose entries it changed (owner, 2026-12-30). What is said about the others stays as it is.
- **Nothing is blocked,** no exp changes, and players see none of it.
- **Way back:** revert the pull request. The older version ignores the warnings.
- **Test in DEV:**
  1. A scene with an NPC whose player has none of the roles: "No NPC role" on them. Give the player one of the roles and close another: no warning.
  2. On the first post, use Edit to make the NPC one of the player's characters: the warning goes. Reset brings it back.
  3. The button "Unknown (DEV)" on an entry: "Unknown player". Change Player takes it away.
  4. If you have a scene with someone who left the server: "Not in server" on them, and the post isn't orange for it.
  5. In Edit, pick an entry: the text above the menu says who Default is. Click it, and the entry becomes that character.
  6. Approve a post with such warnings: it works, and the exp log post has none of them.

#### Scene 8, part 5, step 2: how sure a name match is (built 2026-12-30; works in DEV, owner, 2026-12-30)

This part can change who gets the exp (decision 98). When nobody answers, when Default is clicked, or when a scene closes by itself, a name becomes:

| Name | Who it is |
|---|---|
| 90% or more like a character's name | That character. Nobody is asked, and there is no note |
| All words of one name are in the other ("Corin" and "Corin Vale"), for just one character | That character. Nobody is asked, and the note is "Partial Match" (owner, 2026-12-31, decision 108) |
| The same, but the character's name is a single word and the posted one has more ("Ash" and "Ash Golem"). Titles don't count as more | That character, with a note. `/scene` asks, because it may be someone else (owner, 2026-12-31) |
| The same, for several characters | The one with the highest percentage, with a note. `/scene` asks. If it is a draw, this rule is passed over |
| The same, but they only share a title ("Lady" and "Lady Vale") | That character, with a note |
| The name is the start or end of a word in a character's name ("Des" or "Mona" and "Desdemona"), but not from the middle ("Ash" and "Natasha") | That character, with a note (owner, 2026-12-31, decision 108). With several, the highest percentage, as above |
| 75% or more | That character, with a note |
| Less, and the player has only one character | That character, with a note |
| Less, and the player has several | An NPC, with a note. The player chooses later with Assign XP |

- **`/scene` still asks** about anything below 90%, unless just one character has the same words. The question says who Default is, and its list shows the new percentages.
- **Upper and lower case, accents and punctuation don't count** any more, so "corin vale" isn't asked about. Titles do count: "Sir Aldric" is 77% like "Aldric", but has the same words.
- **What a player writes without Tupperbox** goes by the same rules. Before, a name like none of theirs was skipped.
- **What DMs notice:** in the character's field, only as information: "ℹ️ Unsure match: `Corin Bale`" with the name that wasn't clear, or "ℹ️ No close match" on an NPC. If the player has only one character, it is "ℹ️ Matched user's only character" instead (owner, 2026-12-30). Not if someone picked the character in the question. If only the percentage decided between several, the next one is named too: "ℹ️ Unsure match: `Des` (or `Desdemona`)" (owner, 2026-12-31). "ℹ️ Partial Match: `Corin`" is for a name that nobody was asked about because of its words (owner, 2026-12-31). An edit of that entry takes it away, and Reset brings it back.
- **Default in Edit** goes by the same rules (owner, 2026-12-30, decision 106). Without a character by the first eight rows, there is no Default button. The percentages in Edit's menu are still the old ones, which count upper and lower case.
- **Not changed:** profiles, tables, Assign XP and the menu in Edit still use the old matching.
- **Way back:** revert the pull request. The older version ignores what is new in the file.
- **Test in DEV,** as a player with several characters:
  1. Post under a slightly misspelled name of one of them, and close with `/scene`. The question says that Default is that character. Pick the character in the menu: no note. In another scene, let the time run out: "Unsure match".
  2. Post as someone who is like none of them, and let the time run out: an NPC with "No close match". Approve, and Assign XP works.
  3. Post under a character's name in lower case: no question and no note. Under only the first name: no question, and "Partial Match".
  4. "Conclude Scene (Auto)" on a scene with both kinds: the same as without an answer.
     Also as a player with only one character, under another name: "Matched user's only character".
  5. Edit the entry from 1: Default is that character. Give it to another one: the note goes. Reset brings it back.

#### Scene 8, part 5, step 3: the new rules in `/testnames` (built 2026-12-30; to be run on Replit and in DEV)

- `/testnames` shows for each Tupper name on record who it would become by the rules of step 2, and which note the approval post would have about it (owner, 2026-12-31): "Unsure match", "Matched user's only character", "No close match" for an NPC, "Partial Match", or none.
- **Why:** to see what the 75% and 90% limits do with real names before step 2 goes live. Nothing about awards changes.
- **For one player:** each name has a line "Closing a scene" above the two older ways of matching, and the note below it. The top counts each note. They are in this order: unsure, only character, NPC, partial, no note. Warnings that need the server, such as "No NPC role", aren't shown. At most 25 names are shown.
- **With `file: True`** (owner, 2026-12-30; only for Staff, Moderators and Builders, which is Claude's proposal): the reply has the counts and a file `names.json`, of every player, or of one if a user is picked. It has every name, also the ones that are 90% or more alike, with `closing` (the new rules), `note` (empty if there is none) and `closestMatch` (`findClosestMatch`, which everything else still uses). It is attached to the reply and not saved in the project. The file has real names, so it must not be committed.
- **Players without characters aren't listed,** as before. Their names always become an NPC.
- **DEV has its own characters,** so only the live bot can show what the limits do with all real characters. Step 2 is live by then, so run it straight after the merge.
- **Way back:** revert the pull request.
- **Test in DEV:** deploy the commands again first, because the option is new. Run `/testnames` for a player with several characters. Then with `file: True`, with and without a user. A Helper gets a refusal instead of the file.
- **Not part of it:** the thorough test that compares ways of matching. That stays with the later plan for the whole bot.

### Group duels

| Piece | What it does |
|---|---|
| **Duel 18: Reading group duels** | The reader understands fights with more than two characters. It also finds the right player when two have characters with the same name (decision 60) |
| **Duel 19: Teams** | Exp is shared out between teams, including partial victories. Gold for teams comes with Duel 22 |
| **Duel 20: Group maths view** | Calcs for teams |
| **Duel 21: Team editor** | Teams and winners can be changed when closing and on the approval post |

#### Duel 18 (done 2027-01-01)

Duels with more than two characters are still refused until Duel 19. What changes:

- **A name that several players use** goes to the player whose turn it was. Without a turn, it goes to the only one who wrote in the roleplay. If that isn't clear either, a menu asks, also with Nobody (a companion or a monster) and Cancel.
- **A player who never ran `!setup`** is told so, even if someone else has a character with that name.
- **Group turns** are read: with one player in an Avrae group, everyone in it is theirs.
- **Who was omitted** is saved with their player, HP, group and how much was written, for Duel 25.
- **If both are at 0 HP, it can be a draw** (owner, 2027-01-01, decision 128). `/duel` and the message menu still ask who won, now with Draw in the menu. Picking a winner gives 75% and 25% as before. An archived duel is a draw, which DMs can approve. Before, it was undecided.
- **A draw goes by the lower level** (decision 129, changed in Duel 19 by 131): both get half of that level's limit. Also when a DM makes it one with Edit. Level 20 against 5 is 250 each. Draws on posts from before keep their exp, and Calcs says that the rules changed.
- **Chosen while building, for the owner to confirm:** an archived duel with an unclear player stays open, and the debug channel is told. And nobody is asked about a shared name if none of its players wrote any roleplay: it is taken for a companion or a monster.
- **Test in DEV:** a normal duel. Two players with a character of the same name, one of them in the duel without a turn: once where only one of them writes, and once where both do. Pick a player, Nobody and Cancel. Archive one that isn't clear (Conclude (Auto)). Let an Avrae group take a turn, with one player and with two.
- **Test draws in DEV:** set both characters to 0 HP and end the combat.
  1. `/duel`: the menu has Draw. Pick it: the confirmation, the summary and the DMs' post say "⚖️ Draw", both get the same, and the post has the warning "Draw manually selected by". Approve it.
  2. Another one: pick a winner. It is 75% and 25%.
  3. "Conclude (Auto)": a draw, and Approve isn't greyed out. Edit: pick a winner, then Reverse. It is the same draw again.
  4. With both standing: the menu has no Draw.
  5. Use two different levels at least once. Both get half of the lower level's limit.

### Rewards

#### Duel 19: the parts

One pull request on `duel_teams`, in four parts. Duels with more than two characters stay refused until the last one, so the parts before it change nothing for players, apart from draws.

| Part | What | Status |
|---|---|---|
| **1** | The exp and gold for teams, partial victory, and the setting to turn it off | Done 2027-01-02 |
| **2** | Every post, Approve and Undo work with any number of characters | Done 2027-01-02 |
| **3** | Edit's Change Outcome can pick several winners | Built 2027-01-02, to be run on Replit and in DEV |
| **4** | Closing asks for the winning side, archived duels go by HP, more than 20 characters are refused (`DUEL.MAX_CHARACTERS` in `constants.js`), and group duels are switched on | |

- **Partial victory** is `PARTIAL_VICTORY` in `constants.js`: `true` or `false`. The comment there says what each does, with examples.
- **Draws change, for 1v1 too** (owner, 2027-01-02, decision 131): each side gets half of the other side's limit, or with teams, of their limits added up. Nobody gets more than their own limit. Before, both got half of the lower level's.
  - Level 5 against 20: 500 and 250. Before, 250 each. Level 6 against 6 stays 300 each. 2 v 1 at level 6: 150 each for the two, and 600 for the one.
  - `DRAW.POOL` in `constants.js` is the setting: `'opponent'` now, and `'lower'` to go back. Draws on posts from before keep their exp, and Calcs says that the rules changed.
  - Calcs shows a pool for each side if they differ.
  - **Test in DEV:** make a duel between two different levels a draw with Edit. Look at the exp and at Calcs, then approve it.

**Part 2: posts and decisions.**

- **Nothing changes for a 1v1.** With more characters, every post has a field for each, the winning side first, and the matchup in the title: "Duel Complete (2 v 1)". Calcs says "Not available for group duels yet" until Duel 20.
- **Test in DEV:** only 1v1s, because closing a group duel is still refused. Everything that posts or decides a duel was touched, so try each once:
  1. `/duel` to the end, and `/duel` with `private`. Look at the confirmation, the summary and the DMs' post.
  2. Approve, Undo, and approve again. Then Reject and Reopen another one.
  3. Edit: change the winner, set exp, and correct a level. Approve it: the exp log has the `!xp` reminder under the right character.
  4. "Conclude (Auto)" with both standing: both are "❔ Undecided", and Approve is greyed out.
  5. Calcs and Inspect.

**Part 3: several winners in Edit.**

- **Nothing changes for a 1v1.** With more characters, Change Outcome says "Select the Winner(s)", and everyone who isn't picked lost. At least one has to lose.
- **Draw** keeps the two sides as they are, because they decide the exp. While the duel is undecided, the winners have to be picked first, and then Draw.
- **Recalculate** makes everyone who still stands a winner. With all or none standing, it isn't possible.
- **Test in DEV:** only a 1v1, because closing a group duel is still refused. In Edit: change the winner, Draw, Recalculate, Reverse Last Change and Clear All Changes. Then Inspect.

#### Duel 22: Gold

Each duelist's gold is shown on the approval post and in the exp log. Players record it themselves with `!coins`. The maths
is already on `main` (`rules/gold.js`), and shadow mode showed it in the debug channel until live was switched `on`.

- **Until then:** `award.json` already holds the gold, but no post outside the debug channel shows it.
- **Settle first:** what happens to exp past the daily cap (Duel 23).
- **Daily cap:** if only half of a character's exp fits, they get half the gold.
- **Group duels:** gold is shared out between teams the same way as exp.
- **Corrections:** changing the winner also changes the gold, and DMs can set a gold amount by hand.
- **Test in DEV:** a normal duel; a group duel; one where the winner reaches their gold limit; one over the daily cap; a changed winner;
  approve → undo → approve.

#### Duel 23: Exp past the daily cap (on hold)

**Not decided.** The plan was to pay exp that doesn't fit under the daily cap as RPP, 1,000 for a full multiplier (a scene's day is three of those). The owner is
reconsidering, because players might exploit it. It is settled together with gold (Duel 22), and nothing is built before that.

- **Scenes pay it already,** without a limit (Scene 7 part 6, decision 92, 2026-12-27). Duels and tables stay here.
- **Until then:** exp over the cap is lost, as today.
- **Nothing else waits for it.** The cap record (Duel 6) notes how much didn't fit, so any answer can be built on it.
- **If it is paid out:** it would be the first piece that moves real currency. Every payment is recorded, so it is paid once and Undo takes it
  back once; DEV only logs payments; the first real one is checked by hand.
- **If it isn't:** this piece is dropped.

#### Duel 24: Cap waiver

Staff can let one character's award past the daily cap, fully or in part, without freeing the cap for other duels that day.

### More that DMs can change

#### Duel 25: Skip, and adding a character

Staff, Moderators and Builders can leave a character out and bring them back. Builders can add a missing one. Moved here from
Duel 12 (owner, 2026-12-21, decision 57), because it only makes sense once a duel can have more than two characters.

- **Bringing back who was omitted** (owner's idea, 2026-12-30, decision 107). The approval post lists everyone without a level under "🚫 Omitted (No Level)". Edit lets a DM pick one of them and add them to the duel, such as a character who was
  never `!setup`, or whose name in the initiative isn't their character's. The proposal (Claude's):
  - They stay a short list on the post, not a field each as skipped characters in a scene. Most are companions, summons and monsters, who belong there.
  - The bot looks up their level again, so a player can run `!setup` after the duel was closed. If it still finds none, the DM picks the player and one of their characters.
  - Everyone who may edit can do it, because the character really was in the duel. Adding someone who wasn't in it at all stays for Builders.
  - Once added, they leave the list and get a field like the others. Skip takes them out again.
- **Not earlier than group duels:** a duel between two needs both characters to have a level before it can be closed at all, so there is nobody to bring back.
- **Test in DEV:** in a group duel, skip a character and bring them back; add a missing character, then approve and undo. Close one with a character who isn't `!setup` yet, run `!setup`, and add them from the Omitted list. Do the same with one whose name in the
  initiative is different, by picking the character.

## Scenes

Each gets its own steps and tests written here, as the duels have, just before it is built.

#### Scene 1: Shadow mode (confirmed by the owner, 2026-12-22)

As Duel 1: after a scene is closed, the new code works out everyone's exp again and posts a comparison in the scene debug channel. It
saves and pays nothing. The live bot keeps closing, approving and paying scenes as today. The owner reviews each part's exact changes before
it is built.

- **Three parts,** each its own pull request. Part 2 stays on the branch `scene_refactor` (owner, 2026-12-22):
  1. **Fix auto-closing (merged 2026-12-22, PR 277).** When a thread is archived and one character's RP was posted under two names, the bot merges the two, then stops
     with an error while making the players' summary. By then the DMs have their approval post, but the thread gets no summary and no scene
     break, so the same RP can be awarded again later. `autoCloseScene` gets the copy of the list that `/scene` already works on. A few lines.
     (Found by reading the code, not seen happening.) The scene break
     is now sent even if the summary fails, and the summary lists the highest level first, as `/scene` does. Also repairs "Conclude Scene (Auto)", the message menu command for trying this in DEV:
     it now closes scenes in channels that belong to a player too, and says when it is done. Archiving still skips those channels.
  2. **Move the code that recognizes characters (merged, PR 278).** Who played whom, merging a character's names, and the questions about unknown characters
     move from `funcsScene.js` to `awards/participants/`, as `roleplay.js` and `prompts.js`. About 320 lines, moved and not rewritten. Nobody
     notices anything. Left out: a timer for how long questions take, whose result nothing uses. Built in two steps: first the tests
     (`sceneRoleplay.test.js`), which passed on the old code, then the move, which must pass them unchanged.
  3. **Compare (merged, PR 278).** The new scene maths (`rules/mult.js`, scene exp in `rules/exp.js`, everyone's amounts in `types/scene/calc.js`), and the
     comparison, taken from the old `shadow.js` (`types/scene/shadow.js`). A setting in both configs, `FEATURES.AWARDS.SCENE`, starts as `"shadow"`; `"off"` stops it.
     The award itself, with its status and file, comes with Scene 2, which is the first to use it (owner, 2026-12-22).
- **What is compared:** each character's player, level, multiplier and exp before the daily cap, the RPP an NPC gets without asking, and who is an NPC or skipped. The gathered
  roleplay is handed over, not read again, because reading it again would ask the players twice. So a mistake in recognizing who played whom
  shows in both results and isn't caught. That code only moves, so it can't get worse.
- **Also for scenes closed by archiving.** A fault in the comparison never stops a scene from closing.
- **Finished when:** 10 to 20 real scenes show no unexplained differences, including one over several days, one with an NPC, one with a
  character under two names, someone with too little RP, and an auto-closed one.
- **Way back:** parts 1 and 2: revert the pull request. Part 3: the setting.
- **Tests on Replit:**
  - Part 1: an auto-closed scene with a character under two names posts the approval post, one summary with that character once, and the scene break.
  - Part 2: a made-up scene gives the same characters, levels, days and lengths as before the move, with every answer to the questions
    (picked, Default, NPC, Skip, Cancel), with nobody to ask, and from the Edit and Assign NPC XP buttons.
  - Part 3: the new multiplier equals today's for 0 to 60,000 characters over 1 to 5 days, and the exp equals today's at every level. A
    difference put in on purpose is reported. A fault in the comparison leaves the scene closed.
- **Test in DEV:** part 1: run "Conclude Scene (Auto)" on a scene where one character posted under two names. Archiving itself only works on the
  live bot, so watch the first ones there. Part 2: close a scene with `/scene` that asks about a character, once for each answer, and one from
  the message menu (in DEV its questions take the default at once). Then try Edit and Assign NPC XP. Part 3: close a scene and look for "no differences" in the debug channel, then approve it as usual.

**Settled in the review (2026-12-22):**
- **Tables.** The plan was that part 2 also makes `roleplayUtils.js`, the broken copy tables use, point to the moved code. That is left
  to Table 1, because it changes what happens when a table is closed, and part 2 should change nothing.
- **Two tidy-ups planned before Scene 1.** Splitting `constants.js` isn't needed yet: it has about 190 lines, and was near 400 only on the
  shelf. One shared set of Discord stand-ins for the tests: not needed for part 3, as the scene tests' own could be used.

#### Scene 2: The award file (live on `main`, PR 279)

As Duel 5: a scene's approval posts carry an `award.json`, and the buttons read it instead of the long Data link. The amounts stay the same.
Scenes closed by archiving get it too. RPP is still paid, and the old daily cap still used, while the exp log post is made; that changes in Scenes 3 and 4.

- **Four parts,** reviewed one at a time, on `scene_award`:
  1. **The file (built; tests pass on Replit, 2026-12-23).** With `FEATURES.AWARDS.SCENE` on `"on"`, closing a scene makes an award and puts it on the approval post. The post
     looks the same, and its buttons still use the Data link. If the new code gets another result than the old code, or breaks, the post goes out without a
     file, as today, and the debug channel says why. Shadow posts stop: the debug channel only hears of problems.
  2. **Approve, Reject and Undo read the file (built; tests pass on Replit, 2026-12-23).** Reject asks with the private menu duels have. Travel stays clickable after a decision. A click that
     fails no longer leaves the post locked until a restart. DEV posts get the Break button.
     An approval that is cut off is never paid twice: the next click finishes it, or says what to check if nobody knows what was given. A reason typed
     for a rejection is saved as the note, and shown as a field instead of the footer. DEV posts decided before part 2 can't be undone, as their file still says pending. Live has none.
  3. **Edit and Assign NPC XP read the file (built; tests pass on Replit, DEV checks of Edit passed, 2026-12-23).** They ask the same questions as before, until Scenes 5 and 7 replace those.
     Edit works the exp out again, saves it in the file and on the post together, and keeps the note. It refuses a scene that is decided, was changed by
     someone else meanwhile, or whose approval was cut off. An NPC's exp or RPP is never given twice after a cut-off: the button then says to ask a
     DM, until the scene is undone. A failed click on either is reported in the debug channel, and no longer leaves the post locked. That also goes
     for posts without a file, so it changes the live bot.
  4. **Closing safely (built; tests and DEV checks pass, 2026-12-23).** The Data link goes from posts with a file. A scene whose approval post can't be sent stays open, and the debug channel gets a link
     to the channel and to the scene's last message. Staff get "officially or as a test" from the message menu, and DEV gets Send Approval and
     the `private` option of `/scene`, all as duels have them. Without that option, `/scene` in DEV is now public and posts the scene break, as on live.
     If a later post of a long scene, or the scene break, can't be sent, the approval posts are deleted again, so that nothing can be awarded twice.
     Failures of `/scene` are reported, but not refusals. All this also works, and is live, with the setting on `"shadow"`; only the file isn't there then.
- **Added to part 4 (owner, 2026-12-23): the spacer.** Scene posts and questions get the blank line that makes duel posts wide.
- **Test part 4 in DEV:** `/scene` with and without `private`; the message menu with all three choices, and no answer; approve a test with approval. Take away
  the bot's right to post in the DMs' channel and close a scene with `/scene`: it stays open, and the debug channel links to the channel and the last message.
  Then give it back and close it again. Do the same with "Conclude Scene (Auto)". Edit a post: no Data link comes back.
- **Added to part 1 (owner, 2026-12-23): auto-close failures are reported.** The scene debug channel gets the error, the channel and a link to the
  message. A scene without roleplay is refused with a reason, where it crashed before, and nothing is posted. "Conclude Scene (Auto)" closes the scene
  around the clicked message, so a scene can be tried again. Failures of `/scene` are reported from part 4 on.
- **Added to part 2 (owner, 2026-12-23, decision 67): the Note button,** as duels have it, on every scene post with a file.
  **In DEV:** add, change and remove a note, before and after approval, and see it on both posts.
- **Test part 3 in DEV:** edit an entry to another character, an NPC, Skip, and one that merges two; the note stays, and approving gives what the post
  shows. Cancel an edit. Approve while another DM's Edit is open. Assign an NPC's exp to a character, and take RPP for another. Edit a post without a file.
- **Long scenes** are split over several approval posts, each approved on its own, as today. Each post's file has only the characters on that post.
- **Decided (owner, 2026-12-23, decisions 64 to 66):** a scene that can't be posted stays open; scenes get the same test features as duels; and closing from
  the message menu keeps posting no scene break in the channel.
- **The Day Back button comes with Scene 3.** Until then a scene's cap goes by when its approval post was sent, so the button would do nothing.
- **Way back:** set `FEATURES.AWARDS.SCENE` to `"shadow"` or `"off"` and restart. From part 2 on, posts that already have a file keep working.
- **Test part 1 in DEV:** close a scene with `/scene`, one from the message menu, and one with "Conclude Scene (Auto)", including an NPC and a character under
  two names. Each approval post has an `award.json` with the characters shown on it. Approve, Reject, Edit and Assign NPC XP work as before. Take away the
  bot's right to attach files in the DMs' channel and close a scene: the post comes without a file, and the debug channel says why. Set the setting
  to `"shadow"`: no file, and the comparison is back.

- **Test part 2 in DEV:** on new posts: approve and undo; reject with a reason, None, Silent and Cancel; undo a rejection and reject again, which shows the
  reason in the pop-up. Travel works before and after each. Assign NPC XP still works on the exp log post. Edit a post, then approve it. Click Break
  and look at the debug channel. Decide a post from before part 1, without a file.

#### Scene 3: Cap record and Undo (steps agreed with the owner, 2026-12-24)

As Duels 6 and 7: approving a scene counts it in the cap record that duels use, and Undo takes it out again. RPP is still paid as today, and Undo
doesn't take it back. That is Scene 4.

- **Before it goes live:** `FEATURES.AWARDS.SCENE` has been `"on"` on live, and some real scenes were approved without errors in the debug channel.
  Only posts with a file use the record. Posts without one keep using the old cap.
- **What players notice:** a scene counts on the day it was closed, not the day its approval post was sent. NPC exp given to a character counts
  on the scene's day too, not the day the exp log was posted. The exp log post shows when it resets, as for duels.
- **Three parts,** reviewed one at a time, on a fresh branch from `main`:
  1. **Approving uses the record (built 2026-12-24; tests pass on Replit).** The daily cap for scenes is 3. The cap is counted before the exp log post is made, and the
     post shows the result. So for posts with a file, making the post no longer changes the cap. It still pays RPP.
     An approval cut off before its exp log post now carries on with the next click, because the cap is never counted twice. If the scene
     pays RPP, it still says what to check by hand, until Scene 4. DEV posts get the Day Back button.
     Also in this part, as each took only a line or two: Undo frees what the scene's own characters used, rejecting a scene whose approval was cut off frees it too, and `/expcap`
     shows scenes on past days. Added after the owner's review (2026-12-24): `/expcap` shows the reset once, above the characters, and the private reply to Test with
     Approval links to the scene's approval post.
  2. **Undo and Assign NPC XP use the record (built 2026-12-25; tests pass on Replit).** Undo also frees what an NPC's exp used on another
     character. Assign NPC XP counts only the exp that the NPC adds, on the character who gets it, as a separate entry, so it also works for a character who
     was in the scene. An assignment that was cut off still says to ask a DM.
     If the scene is undone while a player is still choosing, nothing is given.
     Fixed on the way, also for posts without a file: a second NPC given to a character who wasn't in the scene used the cap for the first one's exp again.
  3. **Midnight UTC, `/expcap` and the reset message (built 2026-12-25; tests pass on Replit).** The reset moves to midnight UTC for both types at once. `/expcap` shows each type's total for the
     day, also for scenes on past days, and the reset once for everything, not under each line. Sessions aren't listed one by one (owner, 2026-12-24,
     decision 68). At each reset the bot posts a short message that the daily caps have reset, with a countdown to the next one. It goes to `chan.xpLog`
     on live and `debug.xpLog` in DEV (owner, 2026-12-24, decision 43), and pings nobody. If the bot is down at midnight, that day's message is left out.
     Staff's reset has two menus: one or more characters, then Duels, Scenes, Both or Cancel for them. Only what has exp today is listed, and the
     character menu has a Cancel too (owner, 2026-12-24 and 2026-12-25, decisions 69 and 72).
     The Remove menu shares that code, so it has the same Cancel.
     Added after the owner's review (2026-12-25, decision 71): Remove asks "Remove X?" before it deletes anything, and `/expcap` shows at most 24 characters and says how
     many it leaves out. With 25 or more it failed before, because of Discord's limits.
     DEV checks passed (owner, 2026-12-25). The reset message and the reset menus were confirmed after that (owner, 2026-12-27).
- **Pull requests:** parts 1 and 2 are merged together, because approving without a matching Undo would leave the cap used. Part 3 is a pull request
  of its own if all three come to more than about 300 lines. The few lines that read a scene's total from the record for `/expcap` belong to part 1.
- **Found while planning: the move to UTC and awards from before it.** A duel closed between midnight and 6:00 UTC is kept under the day before. After the
  move, the bot would look under the wrong day: Undo would free nothing, and an approval that was cut off would count twice. So part 2 finds an award's
  entries by the award, on any day, and not by the day alone. This changes the code duels use too.
- **Known effects:** old usage isn't carried over (decision 31), so on the day this goes live a character could use the scene cap twice. The day of the move to
  UTC is 6 hours shorter. **Tell players about both beforehand.** Undoing a scene that was approved before this piece frees nothing, as today.
- **The file keeps what was given (owner, 2026-12-24, decision 70).** Approving saves each character's exp after the daily cap (`applied`) in the scene's `award.json`, as for
  duels, and Undo removes it (parts 1 and 2). Exp that a player assigns from an NPC later isn't in it until Scene 5.
- **Way back:** parts 1 and 2: revert the pull request. Setting the feature to `"shadow"` isn't enough for posts that already have a file: they keep using
  the record. Part 3: revert it. After that, the reset is at 6:00 UTC again.
- **Tests on Replit:**
  - Part 1: exp under, at and over the cap, rounded to 10; duels and scenes don't use each other's cap; a late approval counts on the day the scene was closed; a
    second click after a cut-off counts nothing twice, and never pays RPP twice; a rejection uses nothing; posts without a file still use the old cap;
    the file has the exp that was given, also when only part of it fitted.
  - Part 2: approve, undo, approve gives the same amounts; Undo takes the given exp out of the file; Undo frees an assigned NPC's exp and leaves the day's other awards alone; an NPC given to a character who was in
    the scene, and to one who wasn't; an award stored under the old day is still found.
  - Part 3: `/expcap` shows the totals of both types and one reset, today and on past days; Staff's reset frees duels, scenes or both as picked, and Cancel in either step frees nothing; Remove deletes only after its question; 30 characters fit in every step; the day changes at midnight UTC; the
    message is posted once per reset, also if the timer fires a moment early or the bot starts twice, and never at start-up; a failed message is reported and the next one still comes.
- **Test part 1 in DEV:** approve two scenes for one character that together go over the cap, and compare the exp log post with `/expcap`. Click Day Back, approve, and
  check that it counts on the day before. Reject one: `/expcap` stays the same. Approve a post without a file.
- **Test part 2 in DEV:** approve and undo a scene, and check `/expcap` after each. Give an NPC's exp to a character who was in the scene, and another NPC's to one who wasn't. Undo that
  scene: both characters get their cap back. Take RPP for an NPC: `/expcap` stays the same.
- **Test part 3 in DEV:** approve two duels and a scene, and check the totals and the one reset in `/expcap`. Undo one and look again. Step back a day. Use Staff's reset
  for duels, scenes and both, with one character and with several, and Cancel in each menu. Characters and types without exp today aren't listed. Remove a character: Cancel first, then Remove. Check that the reset is midnight UTC there and in both kinds of exp log post. Undo a duel that was approved before the update. Leave the bot running
  over midnight UTC: one message in the debug exp log channel.

#### Scene 4: RPP paid on approval (started 2026-12-25)

An NPC's RPP is paid as a step of its own when a DM approves, before the exp log post is made. Each payment is noted in the cap record, so that it is
paid once, and Undo takes back exactly that. Only posts with a file work this way. RPP for exp past the daily cap isn't part of this (Duel 23).

- **Two parts,** reviewed one at a time:
  1. **Approve, Reject and Undo (built 2026-12-25).** `payout.js` pays and takes back. Undo takes back the RPP that approving paid, and so does
     rejecting a scene whose approval was cut off. An approval with RPP that was cut off now carries on with the next click. If a payment fails, the approval stops,
     the DM is told, and the debug channel says whose payment it was. Before, that went unnoticed and the post said the RPP was given.
  2. **Take RPP on the exp log post (built 2026-12-25).** It uses the same payments, is refused when the scene was undone meanwhile, and Undo takes it back too.
     If the payment fails, the player is told and can click again. If the bot is cut off after paying, the button is refused until a DM undoes the scene, as with exp.
- **What players notice:** Undo takes RPP off their balance, which can go below 0 if they have spent it.
- **Known effects:** RPP that was paid before this update isn't noted in the file, so Undo doesn't take it back. If a payment goes through but can't be noted (the bot stops in that instant,
  or the answer is lost), the next click pays or takes it again. The notes are cleared after 30 days with the rest of the cap record.
- **Undo has no time limit (owner, 2026-12-25, decision 73).** Any DM can undo a scene at any age, and the bot takes the RPP back. The file says how much was paid. The database keeps
  a list of whose RPP was taken back, so that a second click after a fault skips them, and the file is saved once, at the end.
- **Before it goes live:** finish or reject any scene whose approval was cut off. Its RPP may have been paid without a note, and then the next click would pay it again.
- **Way back:** revert the pull request. The notes in the cap record then do nothing.
- **Tests on Replit:** a cut-off approval carries on and pays once; Reject after a cut-off and Undo take the RPP back, once; approve, undo, approve; a failed payment stops the approval or
  the Undo, and the next click finishes it; Undo still takes the RPP back, once, after the cap record is cleared; an Undo that stops between two players carries on with the second; DEV pays nobody.
- **Test part 1 in DEV:** close a scene with an NPC whose player has no characters. Approve, undo and approve it: the console says "not paid in DEV" each time, with a minus for Undo.
  `/expcap` stays the same for the NPC. Approve a scene without an NPC. Close another with such an NPC, set `LEDGER.DAYS_KEPT` to 2 for the test (not committed), click Day Back twice and approve it: Undo works as usual, with a minus in the console. **On live, check the first real payment by hand,** and undo and approve it once.
- **Test part 2 in DEV:** close a scene with an NPC whose player has characters, and approve it. Click Assign NPC XP and choose RPP: one console line with a plus, the exp log post shows the RPP, and
  `award.json` has it as `paid`. Undo: one line with a minus. Approve it again and give the exp to a character instead: no RPP. Open the menu, have a DM undo the scene, then choose RPP: nothing is given.

#### Scene 5: NPC and Level 20 choices (started 2026-12-25)

Once a DM has approved a scene, players choose what happens to the rewards of an NPC (a character of levels 3 to 20, or RPP) and of a Level 20 (the same, or
Keep). Until then nothing is paid or counted. Each entry gets one choice. Staff and Moderators can choose for anyone, change a choice, or reset it.

- **Two pull requests,** built in four parts that are reviewed one at a time. About 380 lines together:
  - *Pull request 1, NPCs:*
    1. **The nightly clean-up (built 2026-12-25; tests pass on Replit).** Scene 3's reset timer also removes cap days older than 30 days, at midnight UTC and at start-up. A day that
       something was added to in the last 30 days stays, so that a late approval that was cut off isn't paid twice.
    2. **The choice is saved in the award file (built 2026-12-25; tests pass on Replit):** what was chosen, when and by whom, and what it gave. The exp log post is made from the file and its text isn't
       read back any more. Approving marks each undecided entry in the file as waiting, and puts a waiting note in the cap record for Scene 6. A day with such a note is never cleared. Undo deletes the exp log post first.
    3. **Staff change or reset a choice (built 2026-12-26; tests pass on Replit, confirmed working by the owner 2026-12-27).** Changing it takes back what the old one gave first. A reset only takes it back, so that the NPC is pending again. If the character has other NPCs in the scene, those are worked out again. Undo keeps the choice, and approving again applies it.
       Older scenes no longer tell a player wrongly that they have no pending NPCs, or overwrite another player's NPC.
  - *Pull request 2, Level 20s:*
    4. **Level 20s wait too (built 2026-12-26; tests pass on Replit, basic testing in DEV done by the owner),** with Keep as an extra choice. The button is called Assign XP now. An NPC's exp that goes to a Level 20 whose own exp still waits
       also makes them keep that, and the question says so. Built on the same branch as parts 1-3 (owner, 2026-12-26), but as its own pull request, so it can be reverted without touching NPCs.
- **What players notice:** Level 20s no longer get their scene exp when a DM approves. They have to choose first. Players have been told (owner, 2026-12-27).
- **No answer changes nothing (decision 79).** Today the question picks something by itself after 30 seconds, which would use up the player's one choice. The Default button stays, because the
  question says what it picks.
- **Old Assign NPC XP buttons keep working as today until Scene 10 (decision 78).** They only offer entries that still say "Pending", so a finished one can't be assigned again. The new rules
  are only for entries that are marked as waiting in the file. Level 20s from before have no mark and were paid already, so they get no choice.
- **Edit after Undo** keeps the choices of the entries that the DM didn't pick, and forgets the choice of the one they did. The waiting post shows each choice as `Assigned:`. Reset in Edit puts an entry back as it was when the
  scene was closed, also after a merge. (82)
- **If the approval post was deleted,** its file is gone, so a player who clicks is told to ask a DM. A waiting note that is left over does no harm, and Scene 6's job removes it (decision 77).
- **Not in this piece (decision 76):** an Assign button on the approval post. DMs can already move an entry with Edit.
- **Way back:** revert the pull request. For part 4 alone: scenes in which a Level 20 already chose should not be undone and approved again after that, because the older code doesn't know Keep. Choices already made stay paid. Days that the clean-up removed don't come back, but nothing needs them.
- **Test part 2 in DEV:** close a scene with two NPCs whose player has characters, and approve it. `award.json` has `"reassign": null` for both. Click Assign NPC XP and wait 30 seconds: nothing
  changes. Give the first to a character: the exp log post shows them with the exp, and the file says who (`char`, `level`), how much, when and by whom. The answer ends with a small line: Updated, by whom. Take RPP for the second: one console line with a plus. Click again: the choice
  was already made. Undo: the exp log post goes, and one line with a minus. Approve again: the same choices come back. Open the question, have the scene undone, then answer: nothing is given. An exp log post from before this still works as it did.
- **Test part 3 in DEV:** after a player chose, click Assign NPC XP as Staff. Give the exp to another character: it moves on the exp log post and in `/expcap`. Change it to RPP and back: one console line with a plus, then one with a minus.
  Reset it: the NPC is pending again on the post, the exp or RPP is taken back, `reassign` is `null`, and the player can choose from scratch. Undo, edit another character, and approve: the choice is still there.
  Edit's answer shows the new level, NPC or Skip. Edit someone who posted under two names to NPC: they keep one name, and the post still says which names they were played as. Use scenes that were approved after this change: DEV scenes approved earlier have an older `reassign` that the bot refuses to read.
  Undo a scene with a choice: the approval post shows `Assigned:` under the NPC. Edit it and pick NPC: the line goes, and approving leaves the NPC pending. Edit an NPC to a character who is already in the scene, so that they merge.
  Edit that character: Reset is beside Skip, and brings both back. An entry that wasn't edited has no Reset.
  For the older way, close a scene with `FEATURES.AWARDS.SCENE` set to `"off"` (not committed), with NPCs of two players and a character who wrote 100 to 500 letters. After the first player chose, the second can still choose.
- **Test part 4 in DEV:** close a scene with a Level 20 and an NPC of the same player, and approve it. The Level 20 says `Level 20 (Pending)`, and `/expcap` shows nothing used. Click Assign XP: the menu has both. Pick the Level 20, then Keep: the exp
  shows, also in `/expcap`, and `award.json` has `"char": "keep"`. As Staff, change it to another character, to RPP (one console line with a plus), and Reset it. Then give the NPC to the Level 20 while they wait: the answer has two lines, and both are one entry on the
  exp log post. Undo: the approval post shows `Assigned:` under both, and approving gives the same again. Approve a scene with a Level 20 but no NPC: the button is there. An exp log post from before this: a Level 20 who got the exp isn't in the menu.
- **Test part 1 in DEV:** start the bot: no fault in the scene debug channel. To see it clear something, set `LEDGER.DAYS_KEPT` to 1 for the test (not committed, and only in DEV) and start it again. In
  `rewardLedger_dev`, everything from before yesterday is gone, and `/expcap` still shows today. Start it once more: nothing changes. This empties DEV's older days for good.

#### Scene 6: The choice deadline (started 2026-12-26)

An NPC or Level 20 that nobody chose for becomes RPP 30 days after the scene was closed. After that, nobody can choose, change or reset anything on that scene, not even Staff. Only Undo of the whole scene still works.

- **One pull request, two parts.** They must go live together, because with part 1 alone a pending entry would be stuck after its deadline.
  1. **The deadline (built 2026-12-26; tested on Replit and in DEV).** The exp log post says until when a player can choose. Clicks after that are refused. A scene that is approved after the deadline gives RPP at once.
  2. **The nightly job (built 2026-12-27; tested on Replit and in DEV).** It runs with the clean-up, at midnight UTC and at start-up. It finds expired entries by their waiting notes, pays the RPP once, and changes the file and the exp log post. If one scene fails, it is tried again the next night.
- **The days count from closing, not from approving.** A scene that is approved on day 29 leaves one day to choose.
- **If the exp log post is gone** (a cut-off Undo, or deleted by hand): nothing is paid, nobody is told, and the waiting note goes. The entry stays pending in the file, so Undo and Approve award the RPP (decision 83).
- **If the approval post is gone:** the RPP is paid from the waiting note, and the exp log post shows it (decision 84). The debug channel isn't told. Until then nobody can choose any more, and players are told so. Notes
  from before 2026-12-27 don't have what this needs: then the debug channel asks for the RPP to be given by hand.
- **Way back:** revert the pull request. But the older code refuses to read files with RPP that was given automatically, so Undo wouldn't work on those scenes.
- **Test in DEV:** the bot has to start with `LEDGER.DAYS_KEPT` set to 1 (not committed, and only in DEV: it empties DEV's older cap days for good). First, with 30:
  1. Close and approve a scene with an NPC and a Level 20: both say when they automatically award RPP.
  2. Close three more with an NPC, click Day Back once on each, and approve them. In the second, delete the exp log post by hand. In the third, delete the approval post.
  3. Set `DAYS_KEPT` to 1 and start the bot. The first and third exp log posts say "Awarded Automatically", with one console line with a plus for each. The third has no button any more. The scene debug channel has no
     message. Nothing is paid for the second. Use scenes that were approved with this version: older notes only give a message to pay by hand.
  4. Start it again: nothing new is posted or paid.
  5. Click Assign XP on the first, also as Staff: "This option has expired". Undo: a line with a minus. Approve: the RPP comes back at once.
  6. Undo and approve the second: its NPC gets the RPP at once.

#### Scene 7: the parts

Agreed with the owner on 2026-12-27 (decision 86). Each part is a piece of its own. Parts 3 and 4 were dropped. All others are on `main`. The details are under Scene 7 in
`plan_awards_details.md`.

| Part | What it is about | Status |
|---|---|---|
| **1** | What the old Edit did, with new questions, and each name's roleplay in the file | Live, see below |
| **2** | Splitting merged characters: a DM takes one name out of an entry | Live, see below |
| **3** | Giving RPP for an entry through Edit | Dropped by the owner (2026-12-27, decision 88) |
| **4** | Reversing a single change, as duels can. Scenes have Reset, which undoes every edit of an entry | Dropped by the owner (2026-12-27, decision 89) |
| **5** | Change Player: a DM corrects whose entry it is, and `/scene` asks for an unknown player with the same menu. No Raw | Live (PR 288, 2026-12-27), see below (decision 90) |
| **6** | RPP for a scene's exp over the daily cap. Setting a scene's exp by hand was dropped | Live (PR 289, 2026-12-28), see below (decisions 91 and 92) |
| **7** | Edit's menu only has characters, and the other options are buttons below it | On `main` (PR 290, 2026-12-28), see below (decision 93) |

The first two commits, "7.1 - Edits (part 1)" and "7.2 - Edits (Part 2)", are the two steps of part 1. "7.2 - Splitting merged characters" is part 2.

#### Scene 7, part 1: DM edits (started 2026-12-27)

Edit could already move, merge, skip and reset an entry on posts with a file, but with the old questions. Two steps, in one pull request:

1. **New questions (built 2026-12-27; tested by the owner).** Two menus that only the DM who clicked sees: who should change, and who they should be. Everyone in the DMs' channel is then told who changed what
   (decision 85). No answer changes nothing, where before it could pick a character by itself. Two players' NPCs with the same name can both be edited.
2. **`parts` (built 2026-12-27; tested by the owner).** The file keeps each name's own roleplay, from closing on and through merges and Reset, so that part 2 can split them. DMs notice nothing: no post
   or amount changes. Scenes that were closed before this don't have it, so part 2 can't split what was merged while closing those.

- **What DMs notice:** only Staff, Moderators and Builders can edit a scene (decision 51). Helpers without one of those roles no longer can. They can still approve, reject, undo and write the note.
- **Posts without a file** keep the old Edit, with its questions in the channel and without the role check, until Scene 10.
- **Way back:** revert the pull request. The older code ignores `parts` in files that have it.
- **Test step 1 in DEV:** close a scene with a character, two NPCs of one player, and someone skipped.
  1. Click Edit without one of the three roles: it is refused.
  2. Edit an entry to another character, to an NPC, to Skip, and into one that is already there (the menu says that they are merged). Look with a second account: the menus can't be seen, but "Edit Complete" can.
  3. Reset each of them: the post is as it was.
  4. Pick an entry, then don't answer until the menu goes away: "Nothing was changed". Do the same with Cancel.
  5. If you can, give two players an NPC with the same name, and edit the second one.
  6. Approve: the exp log post gives what the approval post shows.
- **Test step 2 in DEV:** close a scene where one character was played under two names, and there are two NPCs of one player. Open `award.json` on the approval post after each step.
  1. The character has `parts` with both names, each with its own posts, length and dates. They add up to `rp`. Nobody else has `parts`.
  2. Merge the two NPCs with Edit: the merged one has `parts` too. Reset it: both are back, without `parts`, and the character still has theirs.
  3. On a waiting post from before this step, Edit, Reset and Approve still work.

#### Scene 7, part 2: Split Merged (built 2026-12-27; tested by the owner)

One step. Edit's second menu has **Split Merged** for an entry that was merged from several names, by the bot at closing or by a DM. Two more menus ask which name to take out, and who that one should be.

- **What DMs notice:** the new option, and "Split from Corin Vale: Corin → Brann (3)" in the DMs' channel. Entries with one name, and what was merged while closing a scene before part 1, don't have it.
- **The name that the entry goes by stays,** so it isn't in the menu. To give that one to someone else, take the others out, or edit the entry afterwards.
- **Reset after a split** works on each half by itself: it becomes who it was at closing, and is merged with the other half if that is still the same character. So resetting the name that was taken out undoes the split.
- **Also changed:** if an entry is merged into a character who was skipped, the result now always has the level that the DM picked. Before, it could stay skipped, depending on the order in the list.
- **Way back:** revert the change. It adds nothing new to the file.
- **Test in DEV:** close a scene where one player's character was played under two names.
  1. Edit an entry with one name: there is no Split Merged.
  2. Split the second name off to another character: the post has both, each with its own exp. Edit the new one and pick Reset: the post is as it was.
  3. Split it off again, as an NPC. Then make the other half someone else. Reset one, then the other: they are one again.
  4. Merge two entries with Edit, then take one out again with Split Merged.
  5. Split, approve, undo and approve: the exp log post gives what the approval post shows, and `/expcap` counts each character.
  6. Cancel in the third and in the fourth menu: "Nothing was changed".

#### Scene 7, part 5: Change Player (started 2026-12-27)

1. **Change Player in Edit (built 2026-12-27; to be run on Replit and in DEV).** Edit's second menu has it for every entry. Discord's member menu asks who played the entry, then the usual menu asks which of that player's characters it is, or NPC or Skip.
2. **The same question in `/scene`,** instead of the typed ping (built 2026-12-27; to be run on Replit and in DEV). Below the member menu are Skip and Cancel. Anyone in the channel may answer, within 2 minutes instead of 30 seconds. The channel then sees for a minute
   who was picked, and by whom.

- **What DMs notice in step 1:** the new option, and "played by @new instead of @old" in the DMs' channel.
- **What players notice in step 2:** the new question when `/scene` doesn't know who played a name. Closing by itself still asks nobody.
- **Reset gives the entry back to the first player,** also after several changes, a merge or a split.
- **Way back:** revert the pull request. The older version can read the changed files, and Reset there still gives back the player, because `original` has it.
- **Test step 1 in DEV:** close a scene with an NPC. The new button Unknown (DEV) on the approval post makes the player of an entry unknown, as if the scene had closed by itself.
  1. Click Unknown (DEV) and pick an entry. Edit it: only Skip and Change Player are offered. Pick a player, then a character. The post has that player's name and the exp. Reset makes the player unknown again.
  2. Search for a member in the menu by typing. Pick a bot: it asks again.
  3. Change the player of the NPC, once to an NPC of the new player, once to a character who is in the scene already (they merge). Reset each: the post is as it was.
  4. Cancel at the member menu, and once don't answer: "Nothing was changed".
  5. Approve: the exp log post mentions the new player. Only they can use Assign XP. Undo, and approve again.
- **Test step 2 in DEV:** this needs a name that the bot can't match, such as one posted through Tupperbox where the Tupper log has no record of it. Close the scene with `/scene`, not in private.
  1. The question has the member menu, Skip and Cancel. Answer with a second account that didn't run the command. The channel sees who was picked and by whom, and that goes away after a minute.
  2. Close it again: Skip, then no answer for 2 minutes, both leave the name with an unknown player. Cancel stops the command, and the scene stays open.
  3. With two such names, both are asked for, one after the other.
  4. With `private`, the question works and the channel sees nothing.

#### Scene 7, part 6: RPP for exp over the daily cap (started 2026-12-27)

1. **A character's own exp (built 2026-12-27; to be run on Replit and in DEV).** Whatever doesn't fit under the scene cap when a DM approves is paid as RPP, 1000 for a full multiplier. No limit (owner). The exp log post shows it under the exp.
2. **Exp that a player gives to a character,** from an NPC or a Level 20, and what a Level 20 keeps (built 2026-12-27; to be run on Replit and in DEV). The same rule. If Staff change or reset the choice, the RPP is put right.

- **What players notice:** a line "500 for RP over the daily cap" on the exp log post, and the RPP on their balance. After Assign XP, the answer says it too: "Guard → Brann (3) · 80 exp · 500 RPP".
- **A change can also correct others:** if Staff take exp away from a character, there may be room under the cap for other exp that was given to that character in the same scene. That then becomes exp, and its RPP goes back.
- **Not for scenes approved before choices were saved in the file (Scene 5), or posts without a file:** Assign XP there still loses what is over the cap, until Scene 10 removes that code.
- **What DMs notice:** nothing on the approval post. It doesn't say beforehand that the cap is reached, because the cap is only counted on approval.
- **Undo takes the RPP back,** and approving again pays what is over the cap then.
- **A reset with `/expcap`** frees the cap for later scenes. RPP that was paid stays paid.
- **Way back:** revert the pull request. The older version's Undo takes back this RPP too, because the amount is in the file. Until then, an exp log post that it makes again shows only the RPP for such a character.
- **Test step 1 in DEV** (DEV writes payments to the console and pays nobody):
  1. Approve scenes for one character until the cap is passed. The scene that passes it shows both the exp and the RPP, and the next one `0` exp and all of it as RPP. `/expcap` shows the full cap.
  2. Undo the last one: the console has the same amount with a minus. Approve again: the same amount as before.
  3. A scene under the cap shows no such line.
  4. In a capped scene with an NPC, let the player give the NPC's exp to another character: the capped character's RPP line stays.
- **Test step 2 in DEV,** with an NPC in the scene and a character of the same player who has reached the cap (level 3 to 19):
  1. Give the NPC's exp to that character. The answer, the exp log post and the console show the RPP.
  2. As Staff, change it to RPP. The console only shows the difference. Then reset it: all of it goes back.
  3. Choose the capped character again, then Undo the scene: the same amount with a minus. Approve again: the choice and its RPP are back.
  4. A Level 20 who has reached the cap and keeps the exp gets RPP in the same way.

- **Also on this branch (owner, 2026-12-28): the Builders are pinged in the debug channels** when something needs a look, for duels and scenes: an error, a refused duel, and RPP that must be given by hand. In DEV the role is shown, but nobody is notified,
  because DEV uses the same channels and has a button that causes errors. Shadow comparisons ping nobody.
  - **Test in DEV:** click Break on an approval post. The error in the debug channel has the Builder role above it, and nobody is notified.

#### Scene 7, part 7: buttons in Edit (built 2026-12-28; to be run on Replit and in DEV)

The menu "Who should ... be?" has up to six options that aren't characters, more than most players have characters. They are buttons now, as `/scene` and Assign XP already have.

- **Menu:** only the player's characters, up to 25 instead of 19.
- **First row, what they become:** Default, NPC, Skip, and Cancel. Default is the character whose name is closest, or the player's only one. The text above says who that is. It is missing if no name is close enough. It got lost when Edit got its own menu, and came back on 2026-12-30 (owner).
- **Second row, other actions:** Split Merged, Change Player, Reset. Split Merged and Reset only if they apply, as before. NPC isn't there if nobody knows who the player is.
- **Descriptions:** buttons have none, so the text above the menu says what NPC means for this player, and what Skip and Reset do. Split Merged and Change Player aren't explained there, because each asks something next.
- **No characters:** only the buttons, because Discord refuses an empty menu.
- **The last question of Split Merged and Change Player** has one row: NPC, Skip, Cancel. "Who should change?" and "Which name should be taken out?" stay menus.
- It only changes how Edit looks. What each option does stays the same. Duels, and Edit on posts without a file, aren't touched.
- **Way back:** revert the pull request. Nothing is saved differently.
- **Test in DEV,** with Edit on a scene's approval post:
  1. Pick someone with characters: the menu has only characters, with NPC, Skip and Cancel in the first row, and Change Player in the second. Pick a character, and the entry changes.
  2. Edit the same entry again: Reset is there too, and the text says what it does. Click it, and the entry is as it was.
  3. On a merged entry, click Split Merged, and pick a name: the last question has NPC, Skip and Cancel in one row. Cancel changes nothing.
  4. Click Change Player, and pick someone without characters: there are only buttons, and the text says that an NPC gets RPP. Click NPC.
  5. Click Unknown on an entry, then Edit it: the first row only has Skip and Cancel.

#### Scene 9, part 1: Auto-close with the new rules (live on `main`, PR 296, 2026-12-31)

Most of it was live already: archived scenes get an award file since Scene 2, and the bot's choices follow the new rules and are noted since Scene 8 part 5. What is new:

- **What DMs notice:** a warning on every scene that closed by itself, "Auto-closed (unconfirmed)", above the other warnings. So every such post is orange. It stays through Edit, Approve and Undo.
- **The thread always ends archived.** The bot's posts open it, and before, it stayed open if something failed after the first post. If it can't be archived again, that is reported, and the scene stays closed.
- **Never closed twice at once.** If a thread is archived while `/scene` is still waiting for its players, only `/scene` goes on. Before, the DMs could get two posts for the same scene. If that `/scene` is canceled, the scene stays open.
- **Nothing is posted if everyone wrote too little** to be counted (under 100 letters each). Before, the DMs got a post without any characters. The debug channel gets "No roleplay to award", as it already did if there was no roleplay at all.
- **Not changed:** who is who, the exp, the players' summary, and that channels with an owner are skipped. A scene closes only if the last message is a player's or Tupperbox's.
- **Only the live bot closes archived threads** (owner, 2026-12-31, decision 110). DEV is on the same server, so both would close every archived scene. In DEV it is tried with "Conclude Scene (Auto)".
- **Way back:** revert the pull request. The older version ignores the warning.
- **Test in DEV:**
  1. "Conclude Scene (Auto)" on a scene in an open thread: the DMs' post is orange with "Auto-closed (unconfirmed)", and the thread stays open.
  2. Edit, Approve and Undo on that post: the warning stays, and the exp log post doesn't have it.
  3. Run `/scene`, and while it waits for 👍, "Conclude Scene (Auto)" in the same channel: no second post for the DMs. The menu still answers "Scene closed."
  4. If Discord offers the menu in an archived thread, use it there: the thread ends archived.
- **Watch on the live bot,** because DEV can't show it: the first archived scene. The DMs' post has the warning, the thread has the summary and the scene break, and it is archived.

#### Scene 9, part 2: Avrae's `!br` (live on `main`, PR 296, 2026-12-31)

**Why:** the bot takes any scene break as the end of a scene, whoever posted it. After Avrae's, `/scene` finds no roleplay and answers with a break, which looks as if it had closed the scene. Archiving does nothing, because the last message is a bot's. If the players write on, only the later part is awarded.
(Found by reading the code.)

- **What players notice:**
  - Avrae's break is deleted in channels and threads that award scene exp. Duel, mechanics and table channels are left alone.
  - If there was roleplay to award, a short post tells them to use `/scene`. It deletes itself after a minute, because a bot's post as the last message would stop the thread from closing when it is archived.
  - `/scene` says "No Scene To Close" if there is nothing to award since the last break, instead of answering with a break. Also if everyone wrote too little to be counted: before, the DMs got a post without any characters. In RP channels that award no exp, it still answers with a break. That also helps with an Avrae break from while the bot was offline.
- **The scene isn't closed by it** (decision 111). It stays open for `/scene`, or until the thread is archived.
- **Only the live bot deletes breaks,** because DEV is on the same server (as decision 110). `/scene`'s new answer can be tried in DEV.
- **The scene status** no longer counts the scene as ended after such a break, and keeps who is in it.
- **Staff can still split a scene on purpose** by typing the break themselves. Only Avrae's is deleted.
- **If the break can't be deleted,** as without the right to manage messages in a channel, the scene debug channel gets a report, and the break stays.
- **Known gap:** if the thread is archived within that minute, or the bot restarts in it, the advice is the last message, and the scene doesn't close by itself.
- **Way back:** revert the pull request.
- **Test in DEV:** `/scene` right after a scene was closed: "No Scene To Close", and no break.
- **Watch on the live bot,** because DEV doesn't delete breaks: use `!br` in a scene. The break goes, the advice comes and goes after a minute, and `/scene` then closes the whole scene. If the break stays without a report, Avrae's post has more in it than the break (`isOnlySceneBreak` in `messageUtils.js`).

#### Scene 10: Remove the old scene code (on `main`, PR 297, 2026-12-31)

Mostly deletions: everything that worked from the Data links in an approval post. Scene award files have been on for the live bot since 2026-12-24, so the week is over.
The week counts from there, not from Scene 9, which replaced none of this (decision 112). Three things change besides:

- **A scene without an award file stays open,** as a duel does (decision 113). Before, the DMs got a post with the old buttons. If the award can't be made or the file can't be sent, nothing is posted, whoever
  ran `/scene` is told "Scene Not Closed", and the debug channel has the reason, once. It can be closed again after that is fixed. A thread that was archived stays archived, so that scene has to be closed by hand.
- **Buttons on old posts say that they have expired.** That goes for Approve, Reject, Edit, Note and Undo on a post without a file, and Assign XP on a scene from before Scene 5 (decision 78). Nothing is given. All old
  posts have been assigned (owner, 2026-12-31).
- **The setting `FEATURES.AWARDS.SCENE` no longer does anything:** scenes always use the award file and the cap record, also in `/expcap`. It goes in Finish 1. The comparison after closing (shadow mode) is gone too. The
  check before closing stays: if the approval post and the award would say different things, the scene stays open.

What DMs and players read stays the same. An approval post has at most 12 characters, about as many as fitted when each one had a Data link. Only DEV loses something: the private "XP: +600" messages after Approve.

- **Test in DEV:** close a scene with `/scene`, and approve, undo and reject it. Use Edit and Assign XP. Close one with "Conclude Scene (Auto)". Take away the bot's right to attach files in the
  DMs' channel and close a scene: nothing is posted, and it can be closed once the right is back. Look at `/expcap`. Click a button on an old post without a file, if there still is one.
- **Way back:** revert the pull request. Setting the feature to `"off"` does nothing any more.

#### Scene 11: Paired channels (started 2026-12-31)

Two channels can be paired for good. Their roleplay then counts as one scene: closing it in either one closes it in both, with one award and one approval. Includes the old Scene 12 (decision 115). Three parts,
on one branch. They go live together, because a scene with one player in each channel mustn't be greyed out.

1. **Finding the partner (built 2027-01-01; tests pass on Replit).** The pairs are a list in both configs, `pairChannels`, like `duelChannels`. `getPairedRPChannel` in `channelUtils.js` finds a channel's partner.
   - The owner filled in four pairs. The tests check that each pair that is filled in has two ids, no duel channel, and no channel that is in another pair.
   - Setting pairs in `/chanmeta` comes later, with the location menus (decision 118).
2. **One scene in both channels (built 2027-01-01; tests pass on Replit).** `/scene`, the message menu and both channels' posts:
   - Both channels are locked while the scene is closed, so nobody can close it in the other one.
   - The roleplay since the last scene break in each is read together, so a character in both is one entry with one daily cap. A partner without new roleplay is left alone.
   - Whoever closes the scene may not know what went on in the other channel, so that one is closed like an archived thread (decision 121): no questions, its own "Scene Auto-Closed" summary, and a scene break. Neither channel's summary mentions the other.
   - If one break can't be sent, the other is deleted again, and the scene stays open in both.
   - The approval post links to both starts and has the note "From 2 paired channels". A partner that can't be read gives a warning instead.
   - In a channel where nobody wrote, the answer is "No Scene To Close", and the partner stays open too. Otherwise someone would close a scene that they know nothing about.
   - **Test in DEV:** DEV is on the same server, so `/scenedev` posts in both real channels. Start with its "private" option or "Just a test", or pair two test channels in the DEV config.
3. **Only one participant (built 2027-01-01; to be run on Replit and in DEV).** The scene is still closed, with the warning, but Approve is greyed out. The players of both channels count. If a DM changes the player of a character with Edit, so that there are two, Approve works again.
   If Reset or another edit then leaves one player again, it is greyed out again. Archived threads do the same.
   An unknown player counts as a second one. If a DM sets them to the same person with Change Player, Approve is greyed out after all (decision 122).
   - **Test in DEV:** alone, a scene can't be approved any more. Use two characters, and give one to another player with Change Player, or click Unknown (DEV) for it. Then set that one to yourself with Change Player: Approve is greyed out again.

Things to know:
- **A thread isn't part of a pair,** because nothing says which thread belongs to which. A thread of a paired channel closes by itself, as now. Only threads are archived, so archiving never closes a partner (changes decision 5).
- **Pair only channels that always share a scene.** If two separate scenes are going on in them, closing one closes both as one scene.
- **Two players with the same name** are two characters, also within one channel: each player's roleplay is kept apart (decision 119). That goes for duels' roleplay too, because it is read the same way.
- **Each channel only shows its own characters** in the summary, and only those players are asked to confirm (decision 120). The DMs, and staff in a private test, see everyone.
  Questions are only asked about names that were used in the command's own channel. For the others the bot chooses, and the DMs see a note about it.
- Each config has its own list, so DEV can have a pair to test with that the live bot doesn't have. A change needs a restart of the bot.

#### All scene pieces

| Piece | What it does |
|---|---|
| **Scene 1: Shadow mode** | As Duel 1. Also moves the code that reads roleplay to where tables can share it |
| **Scene 2: The award file** | As Duel 5, including scenes closed by archiving. The Travel button stays, and always works. Assign NPC XP and Edit must keep working on the new posts until Scenes 5 and 7 replace them. Expect several parts |
| **Scene 3: Cap record and Undo** | As Duels 6 and 7, with the scene cap. Duels and scenes then both reset at midnight UTC, and `/expcap` shows that reset once. A message is posted at each reset |
| **Scene 4: RPP paid on approval** | NPC awards' RPP is paid when a DM approves, not while a message is being built, which happens today. RPP past the cap comes with Scene 7 part 6 |
| **Scene 5: NPC and Level 20 choices** | NPC awards go to a character or become RPP. Level 20s can also keep theirs. One choice each, and Staff can change or reset it. Also the nightly clean-up of old cap days, added to Scene 3's reset timer. See above |
| **Scene 6: The choice deadline** | After 30 days an undecided award becomes RPP and is locked. Players are only pinged when the exp log post goes up, not at the deadline. The nightly job finds them by the waiting notes from Scene 5, so it opens only the files it has to change |
| **Scene 7: DM edits** | Part 1, what today's Edit does: move an entry to another of the player's characters, merge it into one that is already there, mark it as an NPC, or leave it out. Part 2: split merged characters. Parts 3 and 4, RPP through Edit and reversing single changes, were dropped. Part 5: change whose entry it is. Part 6: RPP for exp over the daily cap. Part 7: buttons in Edit. See [the parts of Scene 7](#scene-7-the-parts) |
| **Scene 8: Warnings for DMs** | As Duel 14, plus unknown players, poor name matches, missing levels and solo scenes |
| **Scene 9: Auto-close with the new rules** | Archived scenes are closed without asking anyone, and what the bot had to guess is shown as a warning |
| **Scene 10: Remove the old scene code** | Mostly deletions, after a week live. Assign NPC XP on old posts then answers that it has expired. A scene that can't get its award file stays open (decisions 78 and 113) |
| **Scene 11: Paired channels** | RP from two paired channels counts as one scene, and both get the summary and the scene break. A scene with only one player is closed, but can't be approved (decisions 114 to 116) |
| **Scene 12** | Part of Scene 11 (decision 115) |
| **Scene 13: A log post per player** | Dropped (decision 123). A paired scene has one exp log post for everyone, like any other scene |

## Tables

Table rewards don't work today: `roleplayUtils.js` uses names that are never defined. So there is nothing to compare with,
and the first piece posts to the debug channel only.

| Piece | What it does |
|---|---|
| **Table 1: In the debug channel** | Works out exp for a closed table, using each player's `!vsheet` character. The table DM earns like a player |
| **Table 2: Live** | Closing or archiving a table posts it for approval, with everything duels and scenes already have. `/expcap` gets a table line |
| **Table 3: Gold and loot** | Waiting for the owner's values (see [Still open](#still-open)) |
| **Table 4: Remove the old table code** | Only deletions |

## Finishing up

| Piece | What it does |
|---|---|
| **Finish 1** | Removes the on/off settings and shadow mode |
| **Finish 2** | Removes the old cap store (`dailyExp`) |
| **Finish 3** | Adds an admin check that the cap record matches the approved awards |
| **Finish 4** | Writes a guide to adding a new award type, such as quests |
| **Finish 5** | Writes a plan for Discord's newer message style (components v2), to review only |
| **Finish 6** | Makes `award.json` as small as it can be: no data that isn't needed, and short keys, so the bot sends less to Discord and uses less of its host's quota |

Two test tools, the Copy button (on hold) and made-up awards (`/awardecho`), are for DEV only and don't go to `main`.

## Decisions that still hold

Settled with the owner since 2026-12-10. This is the short version. All of them are in full in §16 of
`plan_awards_details.md`, under the same numbers.

**All types**
- `award.json` on the DM approval post is the only full copy of an award. The post's text is never read back. (R1, 10)
- While an approve, reject or undo runs, its progress is kept in a small Mongo record (`rewardStatus`), not in the file. The file is
  edited once, at the end, and the record is then deleted. A click after a restart carries on from the record. (45)
- The daily cap limits exp, gold and loot together. (2, 12) Paying what doesn't fit as RPP is open again, see below.
- The cap day is the day the session was closed. Days change at midnight on the bot's server clock, the one its duel footers show. (7, 8)
  From Duel 6 the new code uses a fixed UTC−6 for that, and from Scene 3 midnight UTC, for players around the world. (42)
- At each reset, a message in the exp log channel tells players their caps have reset (Scene 3). (43)
- `/expcap` shows each type's total for the day and one reset for all. It doesn't list each session. (68)
- Staff's `/expcap` reset frees a character's duels, scenes or both for the day. (69) There is no choice of one session to forgive: Undo and the
  cap waiver cover that. (44)
- Caps keep 30 days of history, for late approvals. (8, 74) Older days are cleared when a record is saved; the nightly clean-up comes
  with Scene 5. (40)
- A level-up mid-day keeps the share of the day already used; what is left is worth exp at the new level. (38)
- Old cap usage isn't carried over when a type switches. (31)
- Rejected awards can be reopened. (17)
- `award.json` is to be made as small as possible in the end, with short keys and nothing that isn't needed, because every save sends it to
  Discord again (Finish 6). Until then, pieces don't add data that nothing reads. (41)
- A rejection's reason is asked with a menu and a pop-up, the same for every type, never typed in the channel. (39) It is saved as
  the award's note. (48)
- A duel has one note, which any DM can add, edit or remove. (47) DMs reverse their own changes; Builders and Moderators can reverse anyone's. (33)
- Standard embeds only, no components v2. (22)

**Duels**
- The exp caps stay as they are, and exp isn't rounded to 10. (21, 27)
- Level 20 characters earn normally. (3)
- 👑 ⏸️ 💀 🔀 are replaced, not copied. (16)
- The winner is picked from a menu, not typed. The duel can also be ended there with no award. (34)
- Closing asks and answers through the interaction, so a private command stays private. (36)
- From the message menu, staff choose last whether to close for real or only as a test. (37)
- No "mult" is shown to DMs or changed by hand. (29)

**Scenes and tables**
- NPC and Level 20 awards wait for the player's choice. After 30 days they become RPP and are locked. (18, 20, 74)
- A player chooses once per award. Staff can reset that, which takes back what was given. (15, 81) No answer changes nothing. (79)
- When Staff choose for a player, that is final for the player too. Staff can re-assign it. (80)
- An NPC's exp uses the daily cap of the character who gets it. Several NPCs given to one character share that one cap.
- Old Assign NPC XP buttons say that they have expired, from Scene 10 on. (78)
- A scene without an award file stays open. (113)
- Paired channels are fixed pairs, listed in the configs for now. Threads have no pair. (114, 118)
- Characters with the same name are kept apart by their player. In paired channels, each summary only shows who wrote there. (119, 120)
- In paired channels, the other channel is closed like an auto-closed scene. Only the DMs see both as one. (121)
- A scene with only one player is closed, but Approve is greyed out. (116)
- There is no Assign button on the approval post. (76)
- A moved award is worked out again at the new character's level. (13)
- Tables have cap and exp settings of their own, and the table DM earns like a player. (1, 14)
- Travel stays on scenes. Duels don't get it. (24, 124)
- A scene whose approval post can't be sent stays open, and the debug channel gets links to it. (64)
- Scenes get the same test and debug features as duels. (65)
- Closing a scene from the message menu posts no scene break in the channel. That is intended. (66)
- Scenes have the same note as duels, with the Note button. (67)
- Only the live bot closes archived threads. DEV has "Conclude (Auto)" to try it. (110)
- An archived duel that is still going on, or isn't a 1v1, stays open, and the debug channel is told. (126)
- Only Staff, Moderators and Builders set the winner of an auto-closed duel without one. (127)
- An Avrae `!br` in a scene is deleted, and players are pointed to `/scene`. It doesn't close the scene. (111)

**Changed by this plan:** how the work is split and merged (9 and 27). Scenes come before the rest of the duels (63); tables are still last. Posts made
the old way keep working until Duel 13, so DMs no longer have to clear them before a switch (6), only before
the old code goes.

### Still open

- **What happens to exp past the daily cap** (R3, 2, 12, 27). Paying it as RPP may be exploitable. Settled with gold, before Duel 22 is built.
- **Table gold and loot per level** (11), and whether loot is in whole numbers or has one decimal (19). Needed for Table 3.
- **Tidier mults in `award.json`.** They are kept exact for now, so some have repeating digits. Rounding them later is still wanted, if the daily
  cap can be kept exact (see the tidy-ups in `plan_awards_details.md` §14).
- **More robust name matching for the whole bot** (owner, 2026-12-28 and 2026-12-30). Later, outside the award pieces (decision 105): matching as a black box whose methods can be swapped, and a thorough test in `/testnames` to compare them. It also revisits `characterMeta`, the saved profiles, which no matching uses today (owner, 2026-12-31). Part 5 of the warnings only adds what it needs, in `utilities/charMatchUtils.js` (decision 100). See "Later: name matching for the whole bot" in `plan_awards_details.md` §14.
- **One location menu for the whole bot** (owner, 2027-01-01). Later, after the award pieces (decision 117), and not urgent: room for more than 25 locations, a user picker for channel owners, one shared menu instead of four, and pairing channels in `/chanmeta` (decision 118). See "Later: one location menu" in `plan_awards_details.md` §14.
- **Stop saving `rp.days` in scene files.** Since Scene 7 part 1 nothing reads it: the days are counted from `dates`. It is still saved, so that reverting that pull request leaves every file readable. It can go once that
  isn't needed any more, at the latest with Finish 6.

## The parts shelf

`_dev_approvalUtils` holds the finished code of the old, bigger plan. It is tested, but larger than these pieces need.

- **Never merge it into `main`, and never merge `main` into it.** Both have their own versions of the same files.
- **Copy only what a piece needs, and simplify it on the way.** Most of it handles scenes, tables and cases a piece doesn't
  have yet.
- Read a file with `git show origin/_dev_approvalUtils:<path>`.

| Piece | Where to look in `utilities/awards/` on the shelf | Lines there |
|---|---|---|
| Duel 3 | `prompts.js` | 61 |
| Duel 4 | `confirm.js` | 51 |
| Duel 5 | `store.js`, `record.js` | 529 |
| Duel 6 | `ledger.js`, `ledgerStore.js`, `rules/caps.js`, `time.js` | 557 |
| Duel 7 | `approval.js` | 342 |
| Duel 9 | `notes.js` | 155 |
| Duel 10 | `ask.js`, `edits.js` | 256 |
| Duel 14 with Scene 8 | `issues.js` (part 1 has taken what it needs) | 115 |
| Duel 15 | `details.js` | 133 |
| Duel 22 | `render.js` | 332 |
| Duel 23 | `payout.js` | 128 |
| Scene 5 | `rules/reassign.js`, `resetJob.js` | 160 |

The shelf also has notes on every function in `utilities/awards/docs/`.
