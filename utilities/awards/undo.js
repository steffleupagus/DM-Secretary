///
/// Taking a DM's decision on a duel back, from the award file on its approval post. cmd_EndDuel.js sends the clicks here:
///   Undo     on an approved duel: gives back the daily cap it used, then as below
///   Reopen   on a rejected duel: nothing was counted against the cap, so only as below
/// Both then delete the decision's exp log post (a silent rejection has none), take the bot's reaction off the initiative post,
/// and put the approval post back as it was before the decision, with its buttons and a waiting file, so a DM can decide again.
///
/// Neither keeps a rewardStatus record (decided in Duel 7): until the last edit the file still says decided and keeps its button,
/// and every step does nothing the second time, so a click after a restart starts again from the top and finishes it.
///
const { EmbedBuilder } = require('discord.js');
const Mutex = require('../mutexUtils.js');
const DuelUtils = require('../funcsDuel.js');
const { STATUS } = require('./constants.js');
const { createLedger } = require('./ledger.js');
const { REFUSAL, deleteMessage, removeReaction, tell } = require('./posts.js');
const { reportFault } = require('./report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusStore = require('./statusStore.js');
const { readAward, saveAward } = require('./store.js');
const time = require('./time.js');

/// What each button undoes, and what the DM is told when it can't, or is cut off
const TAKE_BACK =
{
	undo:
	{
		from: STATUS.APPROVED,
		WRONG: 'This duel isn\'t approved, so there is nothing to undo.',
		AGAIN: 'Click Undo again to finish undoing it.',
	},
	reopen:
	{
		from: STATUS.REJECTED,
		WRONG: 'This duel isn\'t rejected, so there is nothing to reopen.',
		AGAIN: 'Click Reopen again to finish reopening it.',
	},
};

/// Undo an approved duel. @interaction: The click on Undo, already answered privately (deferReply)
async function undoDuel(interaction)
{
	await takeBack(interaction, 'undo');
}

/// Put a rejected duel back up for approval. @interaction: The click on Reopen, already answered privately (deferReply)
async function reopenDuel(interaction)
{
	await takeBack(interaction, 'reopen');
}

///
/// Take a decision back (see the top of this file).
/// Works in two steps: take back what the decision did, then put the post back in one edit, with the file saying it is waiting
/// again. Nothing is worked out again: no duel amount can be changed before a DM decides (until Duel 10).
/// @interaction: The click, already answered privately
/// @kind: 'undo' or 'reopen', a key of TAKE_BACK
///
async function takeBack(interaction, kind)
{
	const { message, client } = interaction;
	const { from, WRONG, AGAIN } = TAKE_BACK[kind];
	// The same lock as deciding, so that this and an Approve can't run at once
	if (Mutex.test(message.id))
		return await tell(interaction, REFUSAL.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach it
	let award = null;
	try
	{
		award = await readAward(message);
		if (award.status !== from)
			return await tell(interaction, WRONG);
		// A record left over from deciding, if the bot stopped after its last edit. Deciding again must start afresh, not carry on
		// with this one's action, exp log post and reason. The reaction it may not have added is taken off below anyway
		await StatusStore.mongoStatus().remove(message.id);

		// Give back the cap, under the same post the approval counted it under. A rejection used none
		if (from === STATUS.APPROVED)
		{
			const entries = award.participants.map(p => ({ user: p.user, char: p.char }));
			await createLedger().release({ awardId: message.id, type: 'duel', closedAt: award.loggedAt, entries });
		}
		// Take back what the decision posted
		const { log, button } = award.decision;
		if (log)
			await deleteMessage(client, log);
		const [{ channel, start }] = award.sources;
		await removeReaction(client, { channel, id: start }, DuelUtils.decisionLabel(button).emoji);

		// Waiting for a DM again: no decision, no exp given yet, and no rejection's reason. Worked out before the decision is
		// cleared, which it needs
		const view = pendingView(message, award);
		award.status = STATUS.PENDING;
		delete award.decision;
		for (const p of award.participants)
			delete p.reward.xp.applied;
		dropRejection(award);
		await saveAward(message, award, view);
		await interaction.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, step: kind, award });
		// If it stopped while the duel was still decided, part of it may be taken back already, and another click finishes it
		await tell(interaction, award?.status === from ? `${REFUSAL.FAILED}\n${AGAIN}` : REFUSAL.FAILED);
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

///
/// Remove a rejection's reason from the award's comments (the entry with `reject: true`, see saveDecision in approval.js).
/// Without any comment left, the list goes too, as in a file that never had one
///
function dropRejection(award)
{
	if (!award.comments)
		return;
	award.comments = award.comments.filter(c => !c.reject);
	if (award.comments.length === 0)
		delete award.comments;
}

///
/// The approval post as it was before the duel was decided: the same text without the decision's field, the footer that says
/// what the buttons do, and the buttons back, Note included. Notes stay, with their count field. The decision's field is the one
/// that links to the exp log post. A silent rejection has no exp log post, so its field is found by its name instead, such as
/// "❌ Duel Rejected"
/// @message: The DM approval post
/// @award: The award, still with its decision
/// → { embeds, components }
///
function pendingView(message, award)
{
	const { log, button } = award.decision;
	const { emoji, reply } = DuelUtils.decisionLabel(button);
	const isDecision = (field) => (log ? field.value.includes(log.id) : field.name === `${emoji} ${reply}`);
	const embed = EmbedBuilder.from(message.embeds[0]);
	const fields = (embed.data.fields ?? []).filter(field => !isDecision(field));
	embed.setFields(fields).setFooter({ text: DuelUtils.approvalFooter(time.toServerClock(award.loggedAt)) });
	return { embeds: [embed], components: DuelUtils.getApprovalButtons(true) };
}

module.exports = { undoDuel, reopenDuel };
