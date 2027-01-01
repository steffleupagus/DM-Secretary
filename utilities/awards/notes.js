///
/// The note: one per award, for DMs and players. Whoever can click the award's buttons can add it, edit it or remove it, whoever
/// wrote it. cmd_EndDuel.js and cmd_EndScene.js send a click on the 📝 Note button here. Every approval post has one, whatever its
/// status. A rejection's reason is the note too: Reject's Explain (approval.js, and types/scene/approval.js) writes it.
///   editNote           the Note button: a pop-up with the note as it is. What is sent replaces it, and an empty box removes it
///   getNote, setNote   read and replace the note in an award
///   placeNote          puts the note in an embed: the approval post's, or the exp log post's
/// The note is the one entry in the award's comments: { user, text, at }, from whoever saved it last. It shows as a field on the
/// approval post and in the exp log post, if there is one.
///
const { EmbedBuilder, MessageFlags } = require('discord.js');
const Mutex = require('../mutexUtils.js');
const { LAYOUT, NOTE, STATUS, THUMB } = require('./constants.js');
const { askText } = require('./approvalPrompts.js');
const { fetchMessage, sendClickReply } = require('./posts.js');
const { CLICK_REPLY } = require('./replies.js');
const { reportFault } = require('./report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('./statusRecordDB.js');
const { readAwardForDisplay, readAwardForChange, saveAwardToPost } = require('./awardFile.js');

/// The fields that the note goes above:
///   Log Your Rewards   in a duel's exp log post (postApprovedExp in funcsDuel.js). A rejection's doesn't have it, so the note goes last
///   Scene              the link to the scene, below the characters in both of a scene's posts. The exp log post has both, and the note goes above this one
const FIELDS_BELOW_NOTE = ['Log Your Rewards', 'Scene'];

/// The kind of award a Note button is for, 'duel' or 'scene': the first part of its id
const getClickType = (click) => click.customId.split('.')[0];

/// The small picture for each kind
const getTypeThumb = (type) => (type === 'scene' ? THUMB.SCENE : THUMB.DUEL);

///
/// The Note button: show the note in a pop-up, then save what is sent.
/// Works in two steps: read the note quickly, from the post as the click brought it (Discord allows a pop-up only within 3
/// seconds of the click, and only as its first answer, so the command doesn't answer it), then show the pop-up with it.
/// The typing happens before the lock, so it holds up nobody.
/// @interaction: The click on Note, not answered yet
///
async function editNote(interaction)
{
	let current;
	try
	{
		current = getNote(await readAwardForDisplay(interaction.message));
	}
	catch (error)
	{
		// Without the note as it is, an empty box would look like a removal, so no pop-up is shown
		console.error('Could not read the note for the Note button:', error);
		return await interaction.reply({ embeds: [{ description: `${CLICK_REPLY.NOTE.UNREADABLE}\n${LAYOUT.SPACER}`, thumbnail: { url: getTypeThumb(getClickType(interaction)) } }],
										 flags: MessageFlags.Ephemeral });
	}
	// Closing the pop-up, or not sending it in time, changes nothing
	const answer = await askText(interaction, { title: NOTE.POPUP_TITLE, label: NOTE.POPUP_LABEL, value: current?.text ?? null, required: false });
	if (!answer)
		return;
	// The pop-up came from the approval post, so what is said next goes in a new private reply
	await answer.interaction.deferReply({ flags: MessageFlags.Ephemeral });
	await saveNoteToPost(interaction, answer.interaction, answer.text.trim(), current?.at ?? null);
}

///
/// Save the note, and show it.
/// Works in three steps: lock the post and read its file fresh, replace the note there, then show it: the approval post with its
/// file in one edit, then the exp log post.
/// @click: The click on Note, for the post and the DM
/// @answer: The pop-up's answer, already answered privately. Deleted when it worked
/// @text: What was sent. Empty removes the note
/// @seenAt: When the note shown in the pop-up was saved, or null if there was none. If the note has changed since, someone else
///   saved theirs meanwhile, and this would overwrite it unseen
///
async function saveNoteToPost(click, answer, text, seenAt)
{
	const { message, client, user } = click;
	const type = getClickType(click), thumb = getTypeThumb(type);
	// Says why the note wasn't saved, and gives back what the DM typed, so it isn't lost
	const refuse = (why) => sendClickReply(answer, text ? `${why}\n\n${CLICK_REPLY.COMMON.RETURN_TYPED_TEXT('note', text)}` : why, thumb);

	// One click on a post at a time, as for every other button
	if (Mutex.test(message.id))
		return await refuse(CLICK_REPLY.COMMON.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach the award and the DM is told whether the note was saved
	let award = null, saved = false;
	try
	{
		award = await readAwardForChange(message);
		// A decision cut off part way. Its exp log post may already be sent, and finishing it wouldn't show the note as it is now.
		// On a decided duel a record is only a leftover (decideDuel in approval.js, and types/scene/approval.js), so it doesn't matter there
		if (award.status === STATUS.PENDING && await StatusRecordDB.awardStatusDB().loadStatus(message.id))
			return await refuse(CLICK_REPLY.NOTE.DECISION_CUT_OFF(type));
		if ((getNote(award)?.at ?? null) !== seenAt)
			return await refuse(CLICK_REPLY.COMMON.NOTE_CHANGED('Note'));

		// The new note takes the old one's place. An empty box leaves none
		setNote(award, text ? { user: user.id, text, at: Date.now() } : null);
		await saveAwardToPost(message, award, { embeds: [placeNote(message.embeds[0], award, type === 'duel' ? NOTE.FIELDS_ABOVE : null)] });
		saved = true;

		// The exp log post, if the duel was decided and one was sent
		const log = award.decision?.log ? await fetchMessage(client, award.decision.log) : null;
		if (log)
			await log.edit({ embeds: [placeNote(log.embeds[0], award)] });
		await answer.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client, type, channel: message.channelId, post: message.url, step: 'note', award });
		// Once saved, the note is in the file and on the approval post, so there is nothing to copy
		await (saved ? sendClickReply(answer, CLICK_REPLY.COMMON.FAILED, thumb) : refuse(CLICK_REPLY.COMMON.FAILED));
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

/// The award's note, or undefined without one
function getNote(award)
{
	return award.comments?.[0];
}

/// Replace the award's note with another, { user, text, at }, or with none (null). Without one the list goes too, as in a file
/// that never had a note
function setNote(award, note)
{
	if (note)
		award.comments = [note];
	else
		delete award.comments;
}

///
/// Put the award's note in an embed, in place of the one it showed before: on a duel's approval post right after its links, so that a
/// decision's field stays last, and in every other post above one of FIELDS_BELOW_NOTE. Without a note, it shows none.
/// Mentions in an embed never ping anyone.
/// @embed: The embed: one being built, or one already posted. It isn't changed
/// @after: For a duel's approval post, NOTE.FIELDS_ABOVE: the names of the fields the note goes after, whichever of them is last. Without it,
///   the note goes before the first of FIELDS_BELOW_NOTE
/// → a new embed, as an EmbedBuilder
///
function placeNote(embed, award, after = null)
{
	const fields = (embed.toJSON().fields ?? []).filter(field => field.name !== NOTE.FIELD);
	const note = getNote(award);
	if (note)
	{
		// Next to the field it goes by, or last if that isn't there
		const isAnchor = (field) => (after ?? FIELDS_BELOW_NOTE).includes(field.name);
		const anchor = after ? fields.findLastIndex(isAnchor) : fields.findIndex(isAnchor);
		const at = anchor < 0 ? fields.length : (after ? anchor + 1 : anchor);
		// The note fits in one field: TEXT_LIMIT.NOTE leaves room for the writer and the date
		const field = { name: NOTE.FIELD, value: `<@${note.user}> <t:${Math.floor(note.at / 1000)}:d>\n${note.text}` };
		fields.splice(at, 0, field);
	}
	// Built new, because changing the fields of an EmbedBuilder made from a posted embed would change that post's own list too,
	// before anything is saved
	return new EmbedBuilder({ ...embed.toJSON(), fields });
}

module.exports = { editNote, getNote, setNote, placeNote };
