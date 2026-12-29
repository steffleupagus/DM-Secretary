///
/// The nightly job for the choices that nobody made: once the time to choose is over (time.getChoiceDeadline), an NPC or Level 20 that still waits becomes
/// RPP. handlers/timers/capReset.js runs it at each reset of the daily caps and when the bot starts, just before old days are cleared.
///
/// It finds them by their waiting notes in the cap record (capTracker.js), so it only opens the award files that it has to change. For each scene it pays
/// the RPP, saves the file, changes the exp log post and removes the notes, in this order. Every step can be done again, and a day with a waiting note is
/// never cleared. So after a fault or a restart, the next run does what is left, and pays nothing twice.
///
/// If a post is gone:
///   the approval post   the award file is gone with it, but the note says how much RPP it is and where the exp log post is. So the RPP is paid from the
///                       note, and only the exp log post says so
///   the exp log post    nothing is paid, and the notes are removed. Someone deleted it, or an Undo was cut off, which the DM was told then
///
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const Mutex = require('../../../mutexUtils.js');
const { readAwardForChange, saveAwardToPost } = require('../../awardFile.js');
const { createLedger } = require('../../capTracker.js');
const { STATUS } = require('../../constants.js');
const { payAwardRpp } = require('../../payout.js');
const { fetchMessage } = require('../../posts.js');
const { BUILDER_PING, reportFault } = require('../../report.js');
const time = require('../../time.js');
const { showChoices } = require('./assignExp.js');
const { giveRppToWaiting, isPastDeadline, isWaiting } = require('./choices.js');
const { buildPaidLogPost, showsAsPending } = require('./logPost.js');

/// The channel with the DMs' approval posts, the same one as in funcsScene.js
const APPROVAL_CHANNEL = config.DEV ? config.debug.dmPing : config.chan.dmPing;
/// And the one with the exp log posts
const XP_LOG = config.DEV ? config.debug.xpLog : config.chan.xpLog;

///
/// Do it for every scene with expired waiting notes, one at a time. A fault in one scene is reported and doesn't stop the others. Throws only if the cap
/// records can't be read.
///
async function convertExpiredScenes(client)
{
	const notes = await createLedger().getExpiredWaitingNotes('scene');
	for (const [awardId, its] of Object.entries(Object.groupBy(notes, note => note.awardId)))
	{
		try
		{
			await convertScene(client, awardId, its);
		}
		catch (error)
		{
			await reportFault(error, { client, type: 'scene', channel: APPROVAL_CHANNEL, step: 'choice deadline', data: its });
		}
	}
}

///
/// Do it for one scene. The approval post is locked meanwhile, so that no DM can undo the scene halfway. If a DM is changing it right now, it is left for
/// the next run.
/// @awardId: The approval post
/// @notes: The scene's expired waiting notes, from getExpiredWaitingNotes
///
async function convertScene(client, awardId, notes)
{
	// The channel is fetched apart: if that fails, it is a fault, and doesn't mean that the post was deleted
	const channel = await client.channels.fetch(APPROVAL_CHANNEL);
	const post = await fetchMessage(client, { channel: channel.id, id: awardId });
	if (!post)
		return await convertWithoutFile(client, awardId, notes);
	if (Mutex.test(awardId))
		return;
	Mutex.lock(awardId);
	try
	{
		const award = await readAwardForChange(post);
		// An approval that was cut off has notes too. It gives the RPP itself once a DM finishes it
		if (award.status !== STATUS.APPROVED || !isPastDeadline(award))
			return;
		if (award.participants.some(isWaiting))
		{
			// The channel apart, as above
			await client.channels.fetch(award.decision.log.channel);
			if (!await fetchMessage(client, award.decision.log))
			{
				// Only the note knows of RPP that was paid but not saved in the file. Without it, approving again would pay twice
				if (notes.some(note => note.isPaid))
					throw new Error(`The exp log post is gone, but RPP was paid already. Click Undo on ${post.url}, then Approve`);
				return await removeNotes(notes);
			}
			await giveRppToWaiting(post, award);
			// Only the file changes: the approval post still says what the scene earned
			await saveAwardToPost(post, award, {});
		}
		// Also if the file had every choice already, and only this was cut off
		await showChoices(client, post, award);
	}
	finally
	{
		Mutex.unlock(awardId);
	}
}

///
/// Do it for a scene whose approval post was deleted: pay the RPP that the notes say, show it on the exp log post, and remove the notes. Each
/// payment is noted at once, so a run that carries on after a cut-off doesn't pay it again. Without the exp log post nothing is paid.
/// @awardId, @notes: As for convertScene
///
async function convertWithoutFile(client, awardId, notes)
{
	// Notes from before the amount and the exp log post were kept: only the staff can give it
	if (notes.some(note => note.rppDue === undefined || !note.log))
	{
		await tellStaff(client, `The approval post of a scene from ${time.formatCapDay(notes[0].day)} was deleted, so the bot can't award this RPP. Please give it by hand:\n${listNotes(notes)}`);
		return await removeNotes(notes);
	}
	// The channel apart, as in convertScene
	await client.channels.fetch(XP_LOG);
	const log = await fetchMessage(client, { channel: XP_LOG, id: notes[0].log });
	// One that doesn't wait on the post was chosen for, or was paid by a run that was cut off after that
	const unpaid = log ? notes.filter(note => showsAsPending(log, note)) : [];
	if (unpaid.length)
	{
		// The payments are noted on the waiting notes, so the time only has to be on their day
		await payAwardRpp({ awardId, type: 'scene', closedAt: Date.parse(notes[0].day), entries: unpaid.map(({ user, char, rppDue }) => ({ user, char, amount: rppDue })) });
		await log.edit(buildPaidLogPost(log, unpaid));
	}
	await removeNotes(notes);
}

/// Remove a scene's waiting notes, so that their day can be cleared. If the approval post is still there, its file says who waits, so
/// Undo and Approve would still give the RPP
async function removeNotes(notes)
{
	for (const note of notes)
		await createLedger().removeWaitingNote(note);
}

/// Whose entries the notes are for and how much RPP, a line for each. Older notes don't have the amount
const listNotes = (notes) => notes.map(({ user, char, rppDue }) => ` • \`${char}\` <@${user}> · ${rppDue === undefined ? 'amount unknown' : `${rppDue} RPP`}`).join('\n');

/// Post in the scenes' debug channel, with a ping for the Builders
async function tellStaff(client, text)
{
	const channel = await client.channels.fetch(config.debug.scene);
	await channel.send({ ...BUILDER_PING, embeds: [{ title: '⏰ Choice deadline', description: text }] });
}

module.exports = { convertExpiredScenes };
