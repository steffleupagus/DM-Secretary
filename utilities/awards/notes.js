///
/// Notes: what DMs write about an award, for each other and for the players. cmd_EndDuel.js sends a click on the 📝 Note button
/// here. Every approval post with an award file has one, whatever its status.
///   addNote      asks for a note in a pop-up and adds it to the award's comments as { user, text, at }
///   placeNotes   puts the notes in an exp log post: when approval.js sends it, and when a note is added after that
/// A note shows in three places: the notes post (a reply under the approval post, with every note in full), the approval post
/// (how many there are, with a link to the notes post, so it can't grow), and the exp log post, if there is one.
/// A rejection's reason is a comment too, with `reject: true`, but it isn't a note: it shows only with the rejection.
///
const { EmbedBuilder, MessageFlags } = require('discord.js');
const Mutex = require('../mutexUtils.js');
const { LAYOUT, LIMIT, NOTE, THUMB } = require('./constants.js');
const { askText } = require('./ask.js');
const { REFUSAL: COMMON, fetchMessage, tell } = require('./posts.js');
const { reportFault } = require('./report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusStore = require('./statusStore.js');
const { readAward, saveAward } = require('./store.js');

/// The most characters an embed field holds
const FIELD_MAX = 1024;

/// The exp log post's last field, which tells players how to log their rewards (postApprovedExp in funcsDuel.js). Notes go above it
const LOG_LAST = 'Log Your Rewards';

/// What the DM who wrote a note is told when it isn't saved. Only they see it, with their note to copy, so the typing isn't lost
const REFUSAL =
{
	...COMMON,
	DECIDING: 'This duel was cut off while being decided. Click any of its buttons to finish that, then add the note.',
	FULL: 'This duel has no room for another note: all of its notes have to fit in one exp log post.',
	// ``` inside the note would end the code block early
	COPY: (text) => `Your note wasn't saved. Here it is, to copy:\n\`\`\`\n${text.replaceAll('```', "'''")}\n\`\`\``,
};

///
/// Add a note to an award, from a click on its Note button.
/// Works in three steps: ask for the note (the pop-up is the click's first answer, so cmd_EndDuel.js doesn't answer it), add it to
/// the file read fresh, then show it: the notes post first, the approval post with its file in one edit, then the exp log post.
/// The typing happens before the lock, so a DM writing a note holds up nobody.
/// @interaction: The click on Note, not answered yet
///
async function addNote(interaction)
{
	const { message, client } = interaction;
	// Closing the pop-up, or not sending it in time, adds nothing
	const answer = await askText(interaction, { title: NOTE.TITLE, label: NOTE.LABEL('duel') });
	if (!answer)
		return;
	const { interaction: submit, text } = answer;
	// From here on only the DM who wrote it sees what is said
	await submit.deferReply({ flags: MessageFlags.Ephemeral });
	const refuse = (why) => tell(submit, `${why}\n\n${REFUSAL.COPY(text)}`);

	// One click on a post at a time, as for every other button
	if (Mutex.test(message.id))
		return await refuse(REFUSAL.BUSY);
	Mutex.lock(message.id);
	// Kept outside the try, so that an error report can attach the award and the DM is told whether the note was saved
	let award = null, saved = false;
	try
	{
		award = await readAward(message);
		// A decision cut off part way. Its exp log post may already be sent, and finishing it wouldn't show this note
		if (await StatusStore.mongoStatus().get(message.id))
			return await refuse(REFUSAL.DECIDING);
		(award.comments ??= []).push({ user: submit.user.id, text, at: Date.now() });
		if (notesLength(award) > LIMIT.NOTES)
			return await refuse(REFUSAL.FULL);

		// The notes post first, so that the file can keep where it is
		const notesPost = await showNotesPost(client, message, award);
		award.messages = { ...award.messages, notes: { channel: notesPost.channelId, id: notesPost.id } };
		await saveAward(message, award, { embeds: [withCount(message, award, notesPost)] });
		saved = true;
		// The exp log post, if the duel was decided and one was sent
		const log = award.decision?.log ? await fetchMessage(client, award.decision.log) : null;
		if (log)
			await log.edit({ embeds: [placeNotes(log.embeds[0], award)] });
		await submit.deleteReply();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'duel', channel: message.channelId, step: 'note', award });
		// Once saved, the note is in the file and on the approval post, so there is nothing to copy
		await (saved ? tell(submit, REFUSAL.FAILED) : refuse(REFUSAL.FAILED));
	}
	finally
	{
		Mutex.unlock(message.id);
	}
}

/// The award's notes, oldest first. A rejection's reason isn't one
function notesOf(award)
{
	return (award.comments ?? []).filter(c => !c.reject);
}

///
/// The notes as embed fields, all named NOTE.FIELD: each note with who wrote it and the date, as many to a field as fit.
/// Mentions in an embed never ping anyone.
/// → [{ name, value }], none without notes
///
function noteFields(award)
{
	const fields = [];
	for (const c of notesOf(award))
	{
		const line = `<@${c.user}> <t:${Math.floor(c.at / 1000)}:d>\n${c.text}`;
		// Into the last field if it has room, with a blank line between notes. A note alone always fits: LIMIT.NOTE is lower
		const last = fields.at(-1);
		if (last && last.value.length + 2 + line.length <= FIELD_MAX)
			last.value += `\n\n${line}`;
		else
			fields.push({ name: NOTE.FIELD, value: line });
	}
	return fields;
}

/// How much room the notes take up in an embed, which Discord counts by the names and values of its fields
function notesLength(award)
{
	return noteFields(award).reduce((sum, field) => sum + field.name.length + field.value.length, 0);
}

///
/// Put the award's notes in an exp log post, in place of the ones it showed before, above its last field
/// @embed: The exp log post's embed: one being built, or one already posted. It isn't changed
/// → a new embed, as an EmbedBuilder
///
function placeNotes(embed, award)
{
	const fields = (embed.toJSON().fields ?? []).filter(field => field.name !== NOTE.FIELD);
	const last = fields.findIndex(field => field.name === LOG_LAST);
	fields.splice(last >= 0 ? last : fields.length, 0, ...noteFields(award));
	return withFields(embed, fields);
}

///
/// A copy of an embed with other fields. Built new, because changing the fields of an EmbedBuilder made from a posted embed
/// would change that post's own list too, before anything is saved
///
function withFields(embed, fields)
{
	return new EmbedBuilder({ ...embed.toJSON(), fields });
}

///
/// Bring the notes post up to date, or send it. It is a reply to the approval post, so it shows under it with a link to it, and
/// it links back. All notes together fit in one post (LIMIT.NOTES), so it never needs a second one.
/// @message: The approval post, which it replies to
/// @award: The award with the new note
/// → the notes post
///
async function showNotesPost(client, message, award)
{
	const embed = { title: NOTE.FIELD, description: `For this [approval post](${message.url})\n${LAYOUT.SPACER}`,
					thumbnail: { url: THUMB.DUEL }, fields: noteFields(award) };
	const where = award.messages?.notes;
	const post = where ? await fetchMessage(client, where) : null;
	if (post)
		return await post.edit({ embeds: [embed] });
	// The first note, or someone deleted the post. The reply doesn't ping the approval post's author, which is the bot anyway
	return await message.reply({ embeds: [embed], allowedMentions: { parse: [], repliedUser: false } });
}

///
/// The approval post's embed with how many notes there are, linking to the notes post. The field goes after the Data link, so
/// that a decision's field stays last
/// @message: The approval post. @award: The award with the new note. @notesPost: Where the link goes
/// → the embed, as an EmbedBuilder
///
function withCount(message, award, notesPost)
{
	const [embed] = message.embeds;
	const fields = (embed.toJSON().fields ?? []).filter(field => field.name !== NOTE.FIELD);
	const data = fields.findIndex(field => field.name === 'Data');
	const count = { name: NOTE.FIELD, value: `\`${notesOf(award).length}\` · [Read](${notesPost.url})`, inline: true };
	fields.splice(data >= 0 ? data + 1 : fields.length, 0, count);
	return withFields(embed, fields);
}

module.exports = { addNote, placeNotes };
