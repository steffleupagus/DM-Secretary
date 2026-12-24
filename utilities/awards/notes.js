///
/// The note: one per award, for DMs and players. Whoever can click the award's buttons can add it, edit it or remove it, whoever
/// wrote it. cmd_EndDuel.js and cmd_EndScene.js send a click on the 📝 Note button here. Every approval post has one, whatever its
/// status. A rejection's reason is the note too: Reject's Explain (approval.js, and types/scene/approval.js) writes it.
///   noteClick         the Note button: a pop-up with the note as it is. What is sent replaces it, and an empty box removes it
///   noteOf, setNote   read and replace the note in an award
///   placeNote         puts the note in an embed: the approval post's, or the exp log post's
/// The note is the one entry in the award's comments: { user, text, at }, from whoever saved it last. It shows as a field on the
/// approval post and in the exp log post, if there is one.
///
const { EmbedBuilder, MessageFlags } = require('discord.js');
const Mutex = require('../mutexUtils.js');
const { LAYOUT, NOTE, STATUS, THUMB } = require('./constants.js');
const { askText } = require('./ask.js');
const { REFUSAL: COMMON, fetchMessage, tell } = require('./posts.js');
const { reportFault } = require('./report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusStore = require('./statusStore.js');
const { peekAward, readAward, saveAward } = require('./store.js');

/// The fields that the note goes above:
///   Log Your Rewards   in a duel's exp log post (postApprovedExp in funcsDuel.js). A rejection's doesn't have it, so the note goes last
///   Scene              the link to the scene, below the characters in both of a scene's posts
const BELOW_NOTE = ['Log Your Rewards', 'Scene'];

/// The kind of award a Note button is for, 'duel' or 'scene': the first part of its id
const typeOf = (click) => click.customId.split('.')[0];

/// The small picture for each kind
const thumbOf = (type) => (type === 'scene' ? THUMB.SCENE : THUMB.DUEL);

/// What the clicking DM is told when the note wasn't saved. Only they see it, with what they typed to copy, so it isn't lost
const REFUSAL =
{
	...COMMON,
	UNREADABLE: 'The note couldn\'t be read just now. Try again in a moment.',
	DECIDING: (type) => `This ${type} was cut off while being decided. Click any of its buttons to finish that, then try again.`,
	CHANGED: 'Someone else changed the note while you were writing. Click Note again to see it.',
};

///
/// The Note button: show the note in a pop-up, then save what is sent.
/// Works in two steps: read the note quickly, from the post as the click brought it (Discord allows a pop-up only within 3
/// seconds of the click, and only as its first answer, so the command doesn't answer it), then show the pop-up with it.
/// The typing happens before the lock, so it holds up nobody.
/// @interaction: The click on Note, not answered yet
///
async function noteClick(interaction)
{
	let current;
	try
	{
		current = noteOf(await peekAward(interaction.message));
	}
	catch (error)
	{
		// Without the note as it is, an empty box would look like a removal, so no pop-up is shown
		console.error('Could not read the note for the Note button:', error);
		return await interaction.reply({ embeds: [{ description: `${REFUSAL.UNREADABLE}\n${LAYOUT.SPACER}`, thumbnail: { url: thumbOf(typeOf(interaction)) } }],
										 flags: MessageFlags.Ephemeral });
	}
	// Closing the pop-up, or not sending it in time, changes nothing
	const answer = await askText(interaction, { title: NOTE.TITLE, label: NOTE.LABEL, value: current?.text ?? null, required: false });
	if (!answer)
		return;
	// The pop-up came from the approval post, so what is said next goes in a new private reply
	await answer.interaction.deferReply({ flags: MessageFlags.Ephemeral });
	await saveNote(interaction, answer.interaction, answer.text.trim(), current?.at ?? null);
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
async function saveNote(click, answer, text, seenAt)
{
	const { message, client, user } = click;
	const type = typeOf(click), thumb = thumbOf(type);
	const refuse = (why) => tell(answer, text ? `${why}\n\n${REFUSAL.COPY('note', text)}` : why, thumb);

	// One click on a post at a time, as for every other button
	if (Mutex.test(message.id))
		return await refuse(REFUSAL.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach the award and the DM is told whether the note was saved
	let award = null, saved = false;
	try
	{
		award = await readAward(message);
		// A decision cut off part way. Its exp log post may already be sent, and finishing it wouldn't show the note as it is now.
		// On a decided duel a record is only a leftover (decideDuel in approval.js, and types/scene/approval.js), so it doesn't matter there
		if (award.status === STATUS.PENDING && await StatusStore.mongoStatus().get(message.id))
			return await refuse(REFUSAL.DECIDING(type));
		if ((noteOf(award)?.at ?? null) !== seenAt)
			return await refuse(REFUSAL.CHANGED);

		// The new note takes the old one's place. An empty box leaves none
		setNote(award, text ? { user: user.id, text, at: Date.now() } : null);
		await saveAward(message, award, { embeds: [placeNote(message.embeds[0], award, type === 'duel' ? NOTE.AFTER : null)] });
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
		await (saved ? tell(answer, REFUSAL.FAILED, thumb) : refuse(REFUSAL.FAILED));
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

/// The award's note, or undefined without one
function noteOf(award)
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
/// decision's field stays last, and in every other post above one of BELOW_NOTE. Without a note, it shows none.
/// Mentions in an embed never ping anyone.
/// @embed: The embed: one being built, or one already posted. It isn't changed
/// @after: For a duel's approval post, NOTE.AFTER: the names of the fields the note goes after, whichever of them is last. Without it,
///   the note goes before one of BELOW_NOTE
/// → a new embed, as an EmbedBuilder
///
function placeNote(embed, award, after = null)
{
	const fields = (embed.toJSON().fields ?? []).filter(field => field.name !== NOTE.FIELD);
	const note = noteOf(award);
	if (note)
	{
		// Next to the field it goes by, or last if that isn't there
		const anchor = fields.findLastIndex(field => (after ?? BELOW_NOTE).includes(field.name));
		const at = anchor < 0 ? fields.length : (after ? anchor + 1 : anchor);
		// The note fits in one field: LIMIT.NOTE leaves room for the writer and the date
		const field = { name: NOTE.FIELD, value: `<@${note.user}> <t:${Math.floor(note.at / 1000)}:d>\n${note.text}` };
		fields.splice(at, 0, field);
	}
	// Built new, because changing the fields of an EmbedBuilder made from a posted embed would change that post's own list too,
	// before anything is saved
	return new EmbedBuilder({ ...embed.toJSON(), fields });
}

module.exports = { noteClick, noteOf, setNote, placeNote };
