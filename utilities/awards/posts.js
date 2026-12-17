///
/// Small helpers for the Discord messages around a duel's approval post, shared by approval.js (deciding) and undo.js (Undo and
/// Reopen): finding a message that may be gone, deleting one, taking the bot's reaction off one, and telling the clicking DM
/// something privately.
///
const { RESTJSONErrorCodes } = require('discord.js');
const { LAYOUT, THUMB } = require('./constants.js');

/// What every award button can say when a click can't go through. Only the clicking DM sees it
const REFUSAL =
{
	BUSY: 'Another click on this duel is being handled. Try again in a moment.',
	FAILED: 'Something went wrong, and the debug channel has the details.',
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

/// Take the bot's own reaction off a message. Nothing happens if it isn't there, or if the message is gone
async function removeReaction(client, where, emoji)
{
	const found = await fetchMessage(client, where);
	await found?.reactions.resolve(emoji)?.users.remove(client.user.id);
}

/// Tell the DM who clicked why nothing happened, or what happened instead
async function tell(interaction, text)
{
	await interaction.editReply({ embeds: [{ description: `${text}\n${LAYOUT.SPACER}`, thumbnail: { url: THUMB.DUEL } }] });
}

module.exports = { REFUSAL, fetchMessage, deleteMessage, removeReaction, tell };
