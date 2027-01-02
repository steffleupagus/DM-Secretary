///
/// Changing a duel by hand before it is approved. cmd_EndDuel.js sends a click on the ✏️ Edit button here. Only a waiting post
/// with an award file has that button: a decided duel has to be undone or reopened first. Only Staff, Moderators and Builders
/// may use it.
///   editDuel       the Edit button: asks what to change and why, then saves it
///   changeOutcome  Change Outcome: makes another character the winner, or the duel a draw, and works out what both earn from the
///                  start. With more than two characters, several can win. Also Recalculate, in this menu and Set Exp's: the same, with the winner by HP
///   setExp         Set Exp: sets one character's exp, or goes back to the calculated one
///   setLevel       Level Correction: sets one character's level for this duel, and works out what both earn again
///   placeEditedMark     puts the "Manually updated" line in an embed, or takes it out: the approval post's, or the exp log post's
///   placeLevelReminder  adds a line to the exp log post for a character whose level was corrected: run !xp
/// Taking changes back, also in Edit's menu, is in reverse.js.
/// Every change is kept in the award's corrections, with its reason: { user, at, field, from, to, reason }. The reason is only in
/// the file, and DMs see it with Inspect (types/duel/details.js). The posts just say that the duel was changed, in one line however many changes there are, so they stay short.
///
const { EmbedBuilder } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const Mutex = require('../mutexUtils.js');
const DuelUtils = require('../funcsDuel.js');
const Utils = require('../utilFuncs.js');
const { CAP, EDIT, LAYOUT, STATUS } = require('./constants.js');
const { askDuelEditDetails } = require('./approvalPrompts.js');
const { placeIssues } = require('./issues.js');
const { sendClickReply } = require('./posts.js');
const { getRewardBeforeCap } = require('./record.js');
const { CLICK_REPLY } = require('./replies.js');
const { reportFault } = require('./report.js');
const { reverseAllEdits, canReverseEdits, getReverseOptions, reverseLatestEdit } = require('./reverse.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('./statusRecordDB.js');
const { readAwardForChange, saveAwardToPost } = require('./awardFile.js');
const { populateDuelRewards, findWinnersByHp, getDuelSides } = require('./types/duel/calc.js');

/// The highest level a character can have: the last one in the exp table
const MAX_LEVEL = CAP.DUEL.EXP.length - 1;

/// Who may edit a duel or a scene (types/scene/edit.js). Everyone else who sees the approval post can still approve, reject and write the note
const EDITOR_ROLES = [config.role.Staff, config.role.Moderator, config.role.Builder];

///
/// The Edit button: ask what to change and why, or what to take back, then save it.
/// Works in three steps: check who clicked and that the duel can still be changed, ask, then lock the post, read and check it
/// again, and save. Asking happens before the lock, so it holds up nobody, but the duel may be decided or changed meanwhile.
/// @interaction: The click on Edit, already answered privately (deferReply)
///
async function editDuel(interaction)
{
	const { message, client, user } = interaction;
	if (!Utils.hasAnyRole(interaction.member, EDITOR_ROLES))
		return await sendClickReply(interaction, CLICK_REPLY.DUEL_EDIT.NOT_ALLOWED);
	// One click on a post at a time, as for every other button
	if (Mutex.test(message.id))
		return await sendClickReply(interaction, CLICK_REPLY.COMMON.BUSY);
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAwardForChange(message);
		const early = await getDuelEditRefusal(message, award);
		if (early)
			return await sendClickReply(interaction, early);

		const answer = await askDuelEditDetails(interaction, [...getEditOptions(award), ...getReverseOptions(award)]);
		if (!answer)
			return await sendClickReply(interaction, CLICK_REPLY.COMMON.NOTHING_CHANGED);
		const impossible = getPickRefusal(award, [answer.who].flat());
		if (impossible)
			return await sendClickReply(interaction, impossible);
		// Set Exp for a character who can't earn any. Recalculate, in the same menu, isn't for one character, so it finds nobody here
		const person = answer.what === EDIT.EXP.value ? award.participants[Number(answer.who)] : null;
		if (person && !canEarnDuelExp(person))
			return await sendClickReply(interaction, CLICK_REPLY.DUEL_EDIT.CANNOT_EARN_EXP);
		// The changes that would be taken back: the latest, all of them, or none for any other choice
		const undone = answer.what === EDIT.REVERSE.value ? award.corrections.slice(-1)
			: answer.what === EDIT.CLEAR.value ? award.corrections : [];
		if (!canReverseEdits(interaction.member, user.id, undone))
			return await sendClickReply(interaction, CLICK_REPLY.DUEL_EDIT.NOT_YOUR_CHANGE);
		// The typed number: a level for Level Correction, otherwise exp
		const isLevel = answer.what === EDIT.LEVEL.value;
		const amount = answer.amount === null ? null : isLevel ? parseLevel(answer.amount) : parseExp(answer.amount);
		if (Number.isNaN(amount))
			return await sendClickReply(interaction, isLevel ? CLICK_REPLY.DUEL_EDIT.BAD_LEVEL(MAX_LEVEL) : CLICK_REPLY.DUEL_EDIT.BAD_EXP);

		// From here on, nobody else can decide or change the duel
		if (Mutex.test(message.id))
			return await sendClickReply(interaction, CLICK_REPLY.COMMON.BUSY);
		Mutex.lock(message.id);
		try
		{
			// Read again. If the changes aren't the same as when the menu was shown, this one was made without seeing that. They are
			// compared whole, because one taken back and another made would leave as many as before
			const seen = JSON.stringify(award.corrections);
			award = await readAwardForChange(message);
			const late = await getDuelEditRefusal(message, award) ?? (JSON.stringify(award.corrections) !== seen ? CLICK_REPLY.DUEL_EDIT.CHANGED_MEANWHILE : null);
			if (late)
				return await sendClickReply(interaction, late);

			if (!applyDuelEdit(award, answer, amount, user.id))
				return await sendClickReply(interaction, CLICK_REPLY.DUEL_EDIT.ALREADY_SET);
			// The file, the post's text and its buttons in one edit. Approve is greyed out if nobody gets anything now
			await saveAwardToPost(message, award, { embeds: [buildEditedDuelEmbed(message.embeds[0], award)],
				components: DuelUtils.getApprovalButtons(award) });
		}
		finally
		{
			Mutex.unlock(message.id);
		}
		// The changed post says it all
		await interaction.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: 'edit', award });
		await sendClickReply(interaction, CLICK_REPLY.COMMON.FAILED);
	}
}

/// Why a duel can't be changed now: it is decided, or a decision was cut off part way and has to be finished first. null if it can
async function getDuelEditRefusal(message, award)
{
	if (award.status !== STATUS.PENDING)
		return CLICK_REPLY.DUEL_EDIT.UNDO_FIRST;
	return await StatusRecordDB.awardStatusDB().loadStatus(message.id) ? CLICK_REPLY.DUEL_EDIT.DECISION_CUT_OFF : null;
}

///
/// Why what was picked in the second menu can't be done: Recalculate without clear HP, or with more than two characters, Draw while nobody has won, or several
/// things that don't go together. null if it can
/// @picked: The values that were picked, in a list
///
function getPickRefusal(award, picked)
{
	const isRecalculating = picked.includes(EDIT.RECALCULATE().value), isDraw = picked.includes(EDIT.DRAW_OPTION.value);
	if (picked.length > 1 && (isRecalculating || isDraw))
		return CLICK_REPLY.DUEL_EDIT.MIXED_OUTCOME;
	if (isRecalculating && !findWinnersByHp(award.participants))
		return CLICK_REPLY.DUEL_EDIT.WINNER_UNCLEAR;
	return isDraw && !canBecomeDraw(award) ? CLICK_REPLY.DUEL_EDIT.DRAW_NEEDS_SIDES : null;
}

/// Whether a draw can be worked out. In a 1v1 always. With more than two characters, only once one side was marked as the winners, because nothing
/// else says who fought on which side
const canBecomeDraw = (award) => award.participants.length === 2 || !getDuelSides(award).isUndecided;

///
/// Do what was picked in Edit's menus. Changes the award it is given.
/// @answer: What askDuelEditDetails gave back
/// @amount: The typed exp or level as a number, or null
/// @user: The id of who picked it
/// → false if nothing was changed, because it was like that already
///
function applyDuelEdit(award, { what, who, reason }, amount, user)
{
	// Taking back always changes something: it is only offered for a duel that was changed
	if (what === EDIT.REVERSE.value)
	{
		reverseLatestEdit(award);
		return true;
	}
	if (what === EDIT.CLEAR.value)
	{
		reverseAllEdits(award);
		return true;
	}
	// For whom: the characters' places in the award (only Change Outcome can have several), a draw, or Recalculate, which is the same change in Change
	// Outcome's menu and Set Exp's
	const picked = [who].flat(), recalculating = picked.includes(EDIT.RECALCULATE().value);
	const chosen = recalculating ? findWinnersByHp(award.participants)
		: picked.includes(EDIT.DRAW_OPTION.value) ? null : picked.map(place => award.participants[Number(place)]);
	const why = { user, at: Date.now(), reason };
	if (recalculating || what === EDIT.OUTCOME.value)
		return changeOutcome(award, chosen, why, recalculating);
	return what === EDIT.LEVEL.value ? setLevel(award, chosen[0], amount, why) : setExp(award, chosen[0], amount, why);
}

/// Whether a character's level can earn exp from duels. Levels 0-2 have a limit of 0, so approving would cut any exp set for them to 0
function canEarnDuelExp({ level })
{
	return CAP.DUEL.EXP[level] > 0;
}

///
/// What Edit's menus offer: Change Outcome and Set Exp, each with every character and Recalculate, and a draw for the outcome. Then
/// Level Correction, with only the characters. A character's value is their place in the award. Without a winner there is no Set Exp: picking one
/// clears exp set by hand, and the duel can't be approved before that. With more than two characters, several winners can be picked, but not everyone
/// → the kinds of change, as askDuelEditDetails takes them
///
function getEditOptions(award)
{
	const winners = award.participants.map((p, i) => ({ ...EDIT.WINNER_OPTION(p.char, p.win, award.meta.draw), value: String(i) }));
	const amounts = award.participants.map((p, i) =>
	{
		const { calc, override } = p.reward.xp;
		// The box starts with the amount set by hand, if there is one. Emptying it goes back to the calculated one
		const amount = { label: EDIT.EXP_LABEL(calc), value: override === undefined ? null : String(override) };
		const option = { ...EDIT.EXP_OPTION(p.char, calc, override), value: String(i), amount };
		// For a level that can't earn any, the menu says so, and nothing more is asked
		return canEarnDuelExp(p) ? option : { ...option, description: EDIT.EXP_UNAVAILABLE(p.level), blocked: true };
	});
	// The box starts with the level as it is
	const levels = award.participants.map((p, i) => ({ ...EDIT.LEVEL_OPTION(p.char, p.level), value: String(i),
		amount: { label: EDIT.LEVEL_LABEL(MAX_LEVEL), value: String(p.level) } }));
	// If the HP doesn't show who won, the menu says so, and no reason is asked
	const byHp = findWinnersByHp(award.participants);
	const recalculate = { ...EDIT.RECALCULATE(byHp?.map(p => p.char)), blocked: !byHp, alone: true };
	const canSetExp = !getDuelSides(award).isUndecided;
	const isTeams = award.participants.length > 2, canDraw = canBecomeDraw(award);
	const draw = { ...EDIT.DRAW_OPTION, ...(isTeams && { description: canDraw ? EDIT.DRAW_TEAMS : EDIT.DRAW_UNAVAILABLE }), blocked: !canDraw, alone: true };
	const outcome = { ...EDIT.OUTCOME, ...(isTeams && { ...EDIT.OUTCOME_TEAMS, max: award.participants.length - 1 }), people: [...winners, draw, recalculate] };
	return [outcome, ...(canSetExp ? [{ ...EDIT.EXP, people: [...amounts, recalculate] }] : []),
			{ ...EDIT.LEVEL, people: levels }];
}

///
/// Read typed exp: a whole number such as "1200" or "1,200". At most five digits, to catch typing mistakes: the most a duel gives
/// is 5,700. "1,5" is refused, because it could mean 15 or 1.5.
/// → the number, null for an empty box (back to the calculated exp), or NaN for anything else
///
function parseExp(text)
{
	const typed = text.trim();
	if (!typed)
		return null;
	return /^(\d{1,5}|\d{1,2},\d{3})$/.test(typed) ? Number(typed.replace(',', '')) : NaN;
}

/// Read a typed level: a whole number from 1 to the highest level. → the number, or NaN for anything else, an empty box included
function parseLevel(text)
{
	const typed = text.trim();
	const level = /^\d{1,2}$/.test(typed) ? Number(typed) : NaN;
	return level >= 1 && level <= MAX_LEVEL ? level : NaN;
}

///
/// Make one or more characters the winners, whatever the HP says, or the duel a draw, and work out both sides' amounts from the start. Everyone else lost. Changes the
/// award it is given.
/// A draw is marked in award.meta.draw. The winner and the loser stay marked as they were, because with DRAW.POOL 'loser' (constants.js) that level decides how much
/// exp there is to share, and with more than two characters they say who fought on which side. If nobody had won yet in a 1v1, the first character is marked as the winner for that.
/// Exp set by hand is cleared for everyone, because it was meant for the result as it was: 0 for the loser makes no sense once they
/// won. The log keeps what was cleared.
/// @chosen: The new winners, a list of the award's participants, or null for a draw
/// @why: Who changed it, when, and the reason: { user, at, reason }
/// @recalculating: For Recalculate. Exp set by hand is then cleared even if the outcome stays the same
/// → false if that is the outcome already, and nothing was changed
///
function changeOutcome(award, chosen, { user, at, reason }, recalculating = false)
{
	// The winners, or null for a draw, as in `chosen`. undefined while nobody has won
	const { sides, winner, draw, isUndecided } = getDuelSides(award);
	const marked = sides.filter(p => p.win);
	const before = draw ? null : isUndecided ? undefined : marked;
	const isSame = chosen && before ? chosen.length === before.length && chosen.every(p => before.includes(p)) : chosen === before;
	const byHand = award.participants.some(p => p.reward.xp.override !== undefined);
	if (isSame && !(recalculating && byHand))
		return false;
	if (chosen)
		delete award.meta.draw;
	else
		award.meta.draw = true;
	// Kept before the marks change
	const markedWinners = marked.map(p => p.char);
	if (chosen || isUndecided)
		for (const p of award.participants)
			p.win = (chosen ?? [winner]).includes(p);
	const cleared = clearExpOverrides(award);
	populateDuelRewards(award);
	// The winner's name, a list of names for several, or Draw. `from` is null if nobody had won. `recalculated` is only there for Recalculate
	const nameOf = (winners) => (!winners ? EDIT.DRAW_OPTION.label : winners.length === 1 ? winners[0].char : winners.map(p => p.char));
	addCorrection(award, { user, at, field: 'winner', from: isUndecided ? null : nameOf(before), to: nameOf(chosen), ...cleared,
						   // The sides of a draw that ends, so that Reverse can bring them back
						   ...(draw && award.participants.length > 2 && { markedWinners }),
						   ...(recalculating && { recalculated: true }), reason });
	return true;
}

///
/// Set one character's exp by hand. The calculated exp stays next to it, so it can be gone back to. Changes the award it is given.
/// @chosen: One of the award's participants
/// @amount: The exp, or null to go back to the calculated one
/// @why: Who changed it, when, and the reason: { user, at, reason }
/// → false if it is set to that already, and nothing was changed
///
function setExp(award, chosen, amount, { user, at, reason })
{
	const { xp } = chosen.reward;
	const before = xp.override ?? null;
	if (amount === before)
		return false;
	if (amount === null)
		delete xp.override;
	else
		xp.override = amount;
	// In from and to, null means the calculated exp, which is kept in calc so that the log can be read on its own
	addCorrection(award, { user, at, field: 'xp', char: chosen.char, calc: xp.calc, from: before, to: amount, reason });
	return true;
}

///
/// Correct one character's level, and work out both sides' amounts again: the loser's level decides them (in a draw maybe both), and each side's own level
/// limits them. Exp set by hand is cleared for everyone, because it was meant for the old level: staff can set it again if it is still
/// needed. The log keeps what was cleared. The winner or a draw stays. Only this award changes, not the level the bot has on record.
/// Changes the award it is given.
/// @chosen: One of the award's participants
/// @level: The right level
/// @why: Who changed it, when, and the reason: { user, at, reason }
/// → false if that is their level already, and nothing was changed
///
function setLevel(award, chosen, level, { user, at, reason })
{
	const before = chosen.level;
	if (level === before)
		return false;
	chosen.level = level;
	const cleared = clearExpOverrides(award);
	populateDuelRewards(award);
	addCorrection(award, { user, at, field: 'level', char: chosen.char, from: before, to: level, ...cleared, reason });
	return true;
}

///
/// Clear exp set by hand for everyone, for a change that works out both sides' exp from the start. Changes the award it is given.
/// → what was cleared, for the change's line in the log, so that Reverse can bring it back: { cleared: [{ char, xp }] }, or {} if
///   there was none
///
function clearExpOverrides(award)
{
	const cleared = [];
	for (const { char, reward: { xp } } of award.participants)
	{
		if (xp.override !== undefined)
			cleared.push({ char, xp: xp.override });
		delete xp.override;
	}
	return cleared.length ? { cleared } : {};
}

/// Add a change to the award's log, which a duel nobody changed doesn't have
function addCorrection(award, correction)
{
	award.corrections = [...(award.corrections ?? []), correction];
}

///
/// The approval post after a change: the characters' fields written again, which are its first ones, and the title, with
/// too little roleplay put back (issues.js), and the "Manually updated" line. The rest stays, also the warnings and notes in the description.
/// @embed: The post's embed as it is
///
function buildEditedDuelEmbed(embed, award)
{
	// A character in the shape buildDuelResultFields in funcsDuel.js needs
	const describe = (p) => ({ uid: p.user, char: p.char, level: p.level, win: p.win, rp: p.rp, hp: p.hp, maxHp: p.maxHp,
							   xp: { xp: getRewardBeforeCap(p, 'xp'), cap: CAP.DUEL.EXP[p.level] } });
	const { sides, draw } = getDuelSides(award);
	const json = embed.toJSON();
	const fields = [...DuelUtils.buildDuelResultFields(sides.map(describe), draw), ...json.fields.slice(sides.length)];
	return placeEditedMark(placeIssues(new EmbedBuilder({ ...json, title: DuelUtils.getDuelTitle(sides), fields }), award), award);
}

///
/// Put the "Manually updated" line in an embed's description, just above the spacer that ends it. Only once, and only if the award
/// was changed by hand. Once every change is taken back, the line is taken out again.
/// @embed: The embed. It isn't changed
/// → a new embed, as an EmbedBuilder
///
function placeEditedMark(embed, award)
{
	const json = embed.toJSON();
	const text = json.description ?? '';
	const changed = award.corrections !== undefined;
	// The line is there if it should be, and isn't if it shouldn't
	if (changed === text.includes(EDIT.EDITED_MARK))
		return new EmbedBuilder(json);
	// What was there before the mark and the spacer, if anything, then the mark if it is needed, then the spacer again
	const before = text.replace(EDIT.EDITED_MARK, '').replace(LAYOUT.SPACER, '').trim();
	return new EmbedBuilder({ ...json, description: [before, changed && EDIT.EDITED_MARK, LAYOUT.SPACER].filter(Boolean).join('\n') });
}

///
/// Remind a player whose character's level was corrected to run !xp, in a line under that character's exp in the exp log post. A
/// correction only changes this duel, and the bot takes the level for the next one, and for /expcap, from its own record, which
/// Avrae's answer to !xp updates. There is no line if the level ended up as it was when the duel was closed.
/// @embed: The exp log post's embed. Its first fields are the characters', in the order of getDuelSides. It isn't changed
/// → a new embed, as an EmbedBuilder
///
function placeLevelReminder(embed, award)
{
	const json = embed.toJSON();
	const { sides } = getDuelSides(award);
	const fields = json.fields.map((field, i) =>
	{
		// Nobody for the fields below the characters
		const p = sides[i];
		// The first correction of a character's level says what it was when the duel was closed
		const first = p && award.corrections?.find(c => c.field === 'level' && c.char === p.char);
		return first && first.from !== p.level ? { ...field, value: `${field.value}\n${EDIT.LEVEL_REMINDER(config.chan.xpSpam)}` } : field;
	});
	return new EmbedBuilder({ ...json, fields });
}

module.exports = { EDITOR_ROLES, editDuel, placeEditedMark, placeLevelReminder };
