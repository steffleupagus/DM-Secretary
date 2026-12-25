///
/// Runs the message handlers (handlers/message/) for a new, edited or deleted message. Used by the messageCreate, messageUpdate and
/// messageDelete events, and runHandlerSafely by the "Process message" menu.
/// A handler that breaks is logged, and the ones after it still run.
///

///
/// Run every handler that is for this message, one after another, in the order of their file names. Never throws.
/// @message: The message as it is now. For one the bot no longer has in memory, a deletion tells only the ids
/// @event: 'Create', 'Update' or 'Delete'. Picks the handler's function: handleCreate, handleUpdate or handleDelete
/// @args: What that function gets after the client. For an edit, the old message and the new one
///
async function runHandlers(client, message, event, args = [message])
{
	const action = `handle${event}`;
	for (const handler of client.messageHandlers ?? [])
	{
		// Most handlers only have handleCreate. The others aren't asked about edits and deletions at all
		if (!handler[action] || !isHandlerFor(handler, message))
			continue;
		await runHandlerSafely(handler, message, event, async () =>
		{
			if (await handler.shouldHandle(client, message, event))
				await handler[action](client, ...args);
		});
	}
}

///
/// Whether a handler is for messages by this kind of author, and is switched on.
/// A handler with `bot` gets messages by bots only, with `bot` and `user` everyone's, and with neither only those by people
///
function isHandlerFor(handler, message)
{
	if (handler.hasOwnProperty('build') && !handler.build)
		return false;
	// The author of a deleted message may not be known. The handler then decides for itself
	if (!message.author)
		return true;
	return message.author.bot ? Boolean(handler.bot) : !handler.bot || Boolean(handler.user);
}

///
/// Do one handler's work. If it breaks, log which handler, on what and where, instead of throwing.
/// @work: The async function that does the work
/// → whether it went through
///
async function runHandlerSafely(handler, message, event, work)
{
	try
	{
		await work();
		return true;
	}
	catch (error)
	{
		console.error(`Message handler ${handler.name} failed (${event}, ${message.url}):`, error);
		return false;
	}
}

module.exports = { runHandlers, runHandlerSafely };
