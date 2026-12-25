///
/// Taking a DM's decision on a duel back, from the award file on its approval post. cmd_EndDuel.js sends the clicks here:
///   Undo     on an approved duel: gives back the daily cap it used, then as below
///   Reopen   on a rejected duel: nothing was counted against the cap, so only as below
/// Both then delete the decision's exp log post (a silent rejection has none), take the bot's reaction off the initiative post,
/// and put the approval post back as it was before the decision, with its buttons and a waiting file, so a DM can decide again.
///
/// Neither keeps a rewardStatus record (decided in Duel 7): until the last edit the file still says decided and keeps its button,
/// and every step does nothing the second time, so a click after a restart starts again from the top and finishes it. A reaction that
/// can't be taken off is only logged, so it can't keep a duel from being undone.
///
const { EmbedBuilder } = require('discord.js');
const Mutex = require('../mutexUtils.js');
const DuelUtils = require('../funcsDuel.js');
const { STATUS } = require('./constants.js');
const { createLedger } = require('./capTracker.js');
const { deleteMessage, removeReaction, sendClickReply } = require('./posts.js');
const { CLICK_REPLY } = require('./replies.js');
const { reportFault } = require('./report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('./statusRecordDB.js');
const { readAwardForChange, saveAwardToPost } = require('./awardFile.js');
const time = require('./time.js');

/// What each button undoes, and what the DM is told when it can't, or is cut off
const UNDO_TYPE =
{
	undo:
	{
		from: STATUS.APPROVED,
		WRONG: CLICK_REPLY.DUEL_UNDO.NOT_APPROVED,
		AGAIN: CLICK_REPLY.COMMON.CLICK_UNDO_AGAIN,
	},
	reopen:
	{
		from: STATUS.REJECTED,
		WRONG: CLICK_REPLY.DUEL_UNDO.NOT_REJECTED,
		AGAIN: CLICK_REPLY.DUEL_UNDO.CLICK_REOPEN_AGAIN,
	},
};

/// Undo an approved duel. @interaction: The click on Undo, already answered privately (deferReply)
async function undoDuel(interaction)
{
	await reverseDecision(interaction, 'undo');
}

/// Put a rejected duel back up for approval. @interaction: The click on Reopen, already answered privately (deferReply)
async function reopenDuel(interaction)
{
	await reverseDecision(interaction, 'reopen');
}

///
/// Take a decision back (see the top of this file).
/// Works in two steps: take back what the decision did, then put the post back in one edit, with the file saying it is waiting
/// again. Nothing is worked out again: a change made with Edit (edit.js) is already in the file's amounts, and stays.
/// @interaction: The click, already answered privately
/// @type: 'undo' or 'reopen', a key of UNDO_TYPE
///
async function reverseDecision(interaction, type)
{
	const { message, client } = interaction;
	const { from, WRONG, AGAIN } = UNDO_TYPE[type];
	// The same lock as deciding, so that this and an Approve can't run at once
	if (Mutex.test(message.id))
		return await sendClickReply(interaction, CLICK_REPLY.COMMON.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAwardForChange(message);
		if (award.status !== from)
			return await sendClickReply(interaction, WRONG);
		// A record left over from deciding, if the bot stopped after its last edit. Deciding again must start afresh, not carry on
		// with this one's action, exp log post and reason. The reaction it may not have added is taken off below anyway
		await StatusRecordDB.awardStatusDB().deleteStatus(message.id);

		// Give back the cap, under the same post the approval counted it under. A rejection used none
		if (from === STATUS.APPROVED)
			await createLedger().refundAwardCap({ awardId: message.id, users: award.participants.map(p => p.user) });
		// Take back what the decision posted
		const { log, button } = award.decision;
		if (log)
			await deleteMessage(client, log);
		const [{ channel, start }] = award.sources;
		await removeReaction(client, { channel, id: start }, DuelUtils.getDuelDecisionLabel(button).emoji);

		// Waiting for a DM again: no decision, and no exp given yet. The view is worked out before the decision is cleared, which
		// it needs. The note stays, also when it was written as a rejection's reason: any DM can change or remove it
		const view = buildDuelApprovalPost(message, award);
		award.status = STATUS.PENDING;
		delete award.decision;
		for (const p of award.participants)
			delete p.reward.xp.applied;
		await saveAwardToPost(message, award, view);
		await interaction.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, post: message.url, step: type, award });
		// If it stopped while the duel was still decided, part of it may be taken back already, and another click finishes it
		await sendClickReply(interaction, award?.status === from ? `${CLICK_REPLY.COMMON.FAILED}\n${AGAIN}` : CLICK_REPLY.COMMON.FAILED);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// The approval post as it was before the duel was decided: the same text without the decision's field, the footer that says
/// what the buttons do, and the buttons back, Note included. The note stays. The decision's field is the one
/// that links to the exp log post. A silent rejection has no exp log post, so its field is found by its name instead, such as
/// "❌ Duel Rejected"
/// @message: The DM approval post
/// @award: The award, still with its decision
/// → { embeds, components }
///
function buildDuelApprovalPost(message, award)
{
	const { log, button } = award.decision;
	const { emoji, reply } = DuelUtils.getDuelDecisionLabel(button);
	const isDecision = (field) => (log ? field.value.includes(log.id) : field.name === `${emoji} ${reply}`);
	const embed = EmbedBuilder.from(message.embeds[0]);
	const fields = (embed.data.fields ?? []).filter(field => !isDecision(field));
	embed.setFields(fields).setFooter({ text: DuelUtils.buildDuelApprovalFooter(time.toServerClock(award.loggedAt)) });
	return { embeds: [embed], components: DuelUtils.getApprovalButtons() };
}

module.exports = { undoDuel, reopenDuel };
