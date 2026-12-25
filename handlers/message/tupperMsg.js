/*-------------------------------------------------*\
| Detect Tupper messages and log them in a database |
\*-------------------------------------------------*/
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const Tupper = require(`../../utilities/tupperUtils.js`)
const ChanUtils = require(`../../utilities/channelUtils.js`)
const RPP = require(`../../database/rppTrackerSchema.js`)

async function shouldHandle(client, message)
{
	return	Tupper.isTupperLogMessage(client, message) ||
			Tupper.isTupperProxyMessage(message)
}

/// Record and count a post from Tupper's log message.
/// Returns: what happened, for the "Process message" menu, or null if this isn't a log message
async function handleCreate(client, message, interaction=null, sendResult=true)
{
	const tupperData = await Tupper.logTupperMessage(client, message)
	if (tupperData)
	{
		const record = await updateRPPFromTupperProxy({
			user: tupperData.aId,
			posts: 1,
			proxy: 1,
			chars: tupperData.len,
			scene: tupperData.cId,
			last: tupperData.mId
		});
		if (record)
			console.log(`Proxy (logged (${record.user}): ${record.posts} posts | ${record.chars} chars `)
		return `Counted a post of ${tupperData.len} characters for <@${tupperData.aId}>`;
	}
	return null;
}

///
/// The "Process message" menu. On Tupper's log message it does the same as when that was posted. On a post that Tupper made, it finds
/// that post's log message first, so that a post the bot missed is recorded after all. A post that is already recorded is left alone, so
/// that it isn't counted twice.
/// This isn't part of handleCreate, because that also runs for every new post, often before its log message exists.
/// Returns: what happened, for the menu's reply
///
async function handleMenu(client, message)
{
	if (Tupper.isTupperLogMessage(client, message))
		return await handleCreate(client, message);

	// Posts anywhere else are only counted, never recorded, so there would be no way to tell that one was counted already
	if (!ChanUtils.isRoleplayChannel(message.channel) && !ChanUtils.isRoleplayThread(message.channel))
		return "Not recorded: this isn't an RP channel";
	const known = await Tupper.getTupperData(message);
	if (known)
		return `Already recorded for <@${known.aId}>`;

	const log = await Tupper.findTupperLogMessage(client, message);
	if (!log)
		return "Not recorded: Tupper's log message wasn't found";
	await handleCreate(client, log);

	// Read it back, so that the reply only says it worked if it did
	const added = await Tupper.getTupperData(message);
	return added ? `Recorded for <@${added.aId}>` : "Tupper's log message was found, but the post wasn't recorded";
}

async function handleDelete(client, message)
{
	const tupperData = await Tupper.deleteTupperProxyMessage(client, message)
	if (tupperData)
	{
		const record = await updateRPPFromTupperProxy({
			user: tupperData.aId,
			posts: -1,
			proxy: -1,
			chars: -tupperData.len,
			scene: tupperData.cId,
			last: tupperData.mId
		});
		if (record)
			console.log(`Proxy deleted ${record.user}: ${record.posts} posts | ${record.chars} chars `)
	}
}

async function handleUpdate(client, oldMessage, newMessage)
{
	if (!Tupper.isTupperProxyMessage(newMessage)) return;
	const tupperData = await Tupper.getTupperData(newMessage)
	if (tupperData)
	{
		const newLen = newMessage?.content?.length || 0
		// The old text isn't known for a post the bot no longer has in memory (after a restart, or an old post in a busy
		// channel). The length stored from Tupper's log is used then
		const oldLen = oldMessage?.content?.length ?? tupperData.len
		const record = await updateRPPFromTupperProxy({
			user: tupperData.aId,
			posts: 0,
			proxy: 0,
			chars: newLen - oldLen,
			scene: tupperData.cId,
			last: tupperData.mId
		});
		if (record)
			console.log(`Proxy updated ${record.user}: ${record.posts} posts | ${record.chars} chars `)
	}
}

async function updateRPPFromTupperProxy(record)
{
	const query = { user: record.user };
	const update = {
		$set: { user: record.user, last: record.last },
		$inc: { posts: record.posts, proxy: record.proxy, chars: record.chars },
		$addToSet: {scene: record.scene}
	};
	const options = { returnNewDocument:true, upsert: true }
	
	record = await RPP.findOneAndUpdate(query, update, options);
	return record;
}

module.exports = {
	name: 'tupperMsg',
	bot: true,
	menu: true,
	shouldHandle: shouldHandle,
	handleCreate: handleCreate,
	handleMenu: handleMenu,
	handleUpdate: handleUpdate,
	handleDelete: handleDelete,

	build: config.PRODUCTION || config.DEV
};