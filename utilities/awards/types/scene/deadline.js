///
/// The nightly job for the choices that nobody made: once the time to choose is over (time.getChoiceDeadline), an NPC or Level 20 that still waits becomes
/// RPP. handlers/timers/capReset.js runs it at each reset of the daily caps and when the bot starts, just before old days are cleared.
///
/// It finds them by their waiting notes in the cap record (capTracker.js), so it only opens the award files that it has to change. For each scene it pays
/// the RPP, saves the file, changes the exp log post and removes the notes, in this order. Every step can be done again, and a day with a waiting note is
/// never cleared. So after a fault or a restart, the next run does what is left, and pays nothing twice.
///
/// Nothing is paid if a post is gone, and the notes are removed:
///   the approval post   the award file is gone with it. The scenes' debug channel is told who should get how much, because the exp log post still promises it
///   the exp log post    someone deleted it, or an Undo was cut off, which the DM was told then. So nobody is told again
///
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const Mutex = require('../../../mutexUtils.js');
const { readAwardForChange, saveAwardToPost } = require('../../awardFile.js');
const { createLedger } = require('../../capTracker.js');
const { STATUS } = require('../../constants.js');
const { fetchMessage } = require('../../posts.js');
const { reportFault } = require('../../report.js');
const time = require('../../time.js');
const { showChoices } = require('./assignExp.js');
const { giveRppToWaiting, isPastDeadline, isWaiting } = require('./choices.js');

/// The channel with the DMs' approval posts, the same one as in funcsScene.js
const APPROVAL_CHANNEL = config.DEV ? config.debug.dmPing : config.chan.dmPing;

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
	{
		await reportDeletedPost(client, notes);
		return await removeNotes(notes);
	}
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

/// Remove a scene's waiting notes, so that their day can be cleared. If the approval post is still there, its file says who waits, so
/// Undo and Approve would still give the RPP
async function removeNotes(notes)
{
	for (const note of notes)
		await createLedger().removeWaitingNote(note);
}

/// Tell the staff that an approval post was deleted, with the RPP to give by hand. Pings nobody. Throws if that fails, so that it is tried again at the next
/// run
async function reportDeletedPost(client, notes)
{
	const lines = notes.map(note => ` • \`${note.char}\` <@${note.user}> · ${describeAmount(note)}`);
	const channel = await client.channels.fetch(config.debug.scene);
	await channel.send({ embeds: [{ title: '⏰ Choice deadline', description: `The approval post of a scene from ${time.formatCapDay(notes[0].day)} was deleted, so `
		+ `the bot can't award this RPP. Please give it by hand:\n${lines.join('\n')}` }], allowedMentions: { parse: [] } });
}

/// The RPP to give by hand for a note. One from before the amount was kept doesn't have it
function describeAmount({ rppDue, isPaid })
{
	if (isPaid)
		return 'paid already';
	return rppDue === undefined ? 'amount unknown' : `${rppDue} RPP`;
}

module.exports = { convertExpiredScenes };
