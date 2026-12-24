///
/// Small helpers for the Discord messages around an award's approval post, shared by the files that handle its buttons and by
/// funcsDuel.js: finding a message that may be gone, deleting one, putting the bot's reaction on one or taking it off, and telling
/// the clicking DM something privately. Also the field in an exp log post that says when the daily cap resets.
///
const { RESTJSONErrorCodes } = require('discord.js');
const { LAYOUT, THUMB } = require('./constants.js');

/// What every award button can say when a click can't go through. Only the clicking DM sees it
const REFUSAL =
{
	BUSY: 'Another click on this post is being handled. Try again in a moment.',
	FAILED: 'Something went wrong, and the debug channel has the details.',
	// What the DM typed when it wasn't saved, so it isn't lost. `what` is what it was: a note or a reason. ``` inside the text would
	// end the code block early
	COPY: (what, text) => `Your ${what} wasn't saved. Here it is, to copy:\n\`\`\`\n${text.replaceAll('```', "'''")}\n\`\`\``,
};

///
/// A message the bot needs again, or null if it is gone: deleted, or its channel deleted. Anything else is a real fault
/// @where: { channel, id }, both ids
///
async function fetchMessage(client, { channel, id })
{
	try
	{
		const found = await client.channels.fetch(channel);
		return await found.messages.fetch(id);
	}
	catch (error)
	{
		if (error?.code === RESTJSONErrorCodes.UnknownMessage || error?.code === RESTJSONErrorCodes.UnknownChannel)
			return null;
		throw error;
	}
}

/// Delete a message, unless it is gone already, for example by an Undo cut off after it deleted it
async function deleteMessage(client, where)
{
	const found = await fetchMessage(client, where);
	await found?.delete();
}

/// Put the bot's reaction on a message. See changeReaction
async function addReaction(client, where, emoji)
{
	await changeReaction(client, where, (found) => found.react(emoji));
}

/// Take the bot's own reaction off a message, if it is there. See changeReaction
async function removeReaction(client, where, emoji)
{
	await changeReaction(client, where, (found) => found.reactions.resolve(emoji)?.users.remove(client.user.id));
}

///
/// Change the reactions on a message. Never throws: a reaction is only for show, so a failure is logged, and what the DM clicked
/// still goes through. Nothing happens if the message is gone.
/// @where: { channel, id }, both ids
/// @change: Gets the message, and does the change
///
async function changeReaction(client, where, change)
{
	try
	{
		const found = await fetchMessage(client, where);
		if (!found)
			return;
		// Discord allows no changes in an archived thread, so open it first. It archives itself again later
		if (found.channel.isThread() && found.channel.archived)
			await found.channel.setArchived(false);
		await change(found);
	}
	catch (error)
	{
		console.error(`Could not change the reaction on message ${where.id}:`, error);
	}
}

///
/// The field in an exp log post that says when the cap of the session's day resets.
/// A session approved after its day ended was counted on that day, so its reset is in the past: it says "Reset", with a line saying why
/// @reset: When it resets, in seconds
///
function dailyCapField(reset)
{
	const late = reset * 1000 <= Date.now();
	const value = `${late ? 'Reset' : 'Resets'} <t:${reset}:f> (<t:${reset}:R>)`;
	return { name: 'Daily Cap', value: late ? `${value}\n*Approved after reset. Counted against the closing day's cap.*` : value };
}

/// Tell the DM who clicked why nothing happened, or what happened instead
/// @thumb: The small picture beside it, from THUMB
async function tell(interaction, text, thumb = THUMB.DUEL)
{
	await interaction.editReply({ embeds: [{ description: `${text}\n${LAYOUT.SPACER}`, thumbnail: { url: thumb } }] });
}

module.exports = { REFUSAL, fetchMessage, deleteMessage, addReaction, removeReaction, dailyCapField, tell };
