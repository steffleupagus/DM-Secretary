const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);
const Utils = require(`../utilities/utilFuncs.js`)
const chanUtils = require(`../utilities/channelUtils.js`)
const tupperSchema = require(`../database/tupperSchema.js`)

function parseTupperLog(client, message, silent = true)
{
	if (isTupperLogMessage(client, message))
	{
		if (!silent)
			console.log(" +++ Parsing tupper log message (" + message.id + ")");
		const embed = message.embeds[0];
		var tupperName = embed.title;
		var authorId = embed.fields.find(field => field.name == 'Registered by');
			authorId = authorId.value.match(/[0-9]+/g)[0];
		var user = client?.users?.resolve(authorId) ?? null;
		var member = message.guild.members.resolve(authorId);
		var name = member ? member.displayName : (user ? user.username : null);
		var content = embed.description;
		if (content.includes("Proxy Edited"))
			content = content.substr(content.indexOf("After:")+9)
		var messageId = embed.footer.text.replace("Message ID ", "");
		var channelId = embed.fields.find(field => field.name == 'Channel');
		channelId = channelId.value.match(/[0-9]+/g)[0];
		if (authorId && content && messageId)
		{
			tupperData = {
				cId:channelId,
				mId:messageId,
				aId:authorId,
				t:tupperName,
				time:message.createdTimestamp,
				len:content.length,
			};
			return tupperData;
		}
	}
	return null;
}

///
/// Public
///
function isTupperProxyMessage(message)
{
	if (!message) return false;
	const isBot = message?.author?.bot;
	const isTupper = message.applicationId == config.bots.tupper;
	const isWebhook = message.webhookId;
	return (isBot && isTupper && isWebhook);
}

function isTupperLogMessage(client, message)
{
	if (!message) return false;
	const author  = message?.author?.id == client.config.bots.tupper;
	const channel = message?.channel?.id == client.config.chan.tupperLog;
	const content = (message && message.embeds && message.embeds.length > 0);
	return author && channel && content
}

async function logTupperMessage(client, message)
{
	if (isTupperLogMessage(client, message))
	{
		const tupperData = parseTupperLog(client, message)
		if (tupperData)
		{
			const channel = message.guild.channels.resolve(tupperData.cId);
			if (channel && (chanUtils.isRoleplayChannel(channel) ||
							chanUtils.isRoleplayThread(channel)))
			{
				const newResult = await tupperSchema.findOneAndUpdate(
					{ mId: tupperData.mId },
					tupperData,
					{
						returnDocument: 'after',
						upsert: true
					})
				await message.react('🛢️');
			}
		}
		return tupperData;
	}
	return null;
}

async function deleteTupperProxyMessage(client, message)
{
	if (isTupperProxyMessage(message))
	{
		const result = await getTupperLog({mId: message.id});
		console.log(result);
		await tupperSchema.deleteMany({mId: message.id});
		return result;
	}
	return null;
}

async function getTupperLog(search)
{
	const result = await tupperSchema.findOne(search)
	return result;
}

async function getTupperData(message)
{
	const query = {mId:message.id};
	const result = await getTupperLog(query);
	return result;
}

/// Find out who made many posts, with a single look in the database. @messages: The posts. Returns: a Map from the id of each recorded post to its player's id
async function getTupperPlayers(messages)
{
	if (!messages.length) return new Map();
	const records = await tupperSchema.find({mId:{$in:messages.map(({ id }) => id)}});
	return new Map(records.map(({ mId, aId }) => [mId, aId]));
}

///
/// Find Tupper's log message for a post, in the log channel. It is one request to Discord, for a post that was never recorded, such as
/// one made while the bot was off.
/// @message: The post that Tupper made
/// Returns: the log message, or null if it isn't one of the first 100 after the post. Throws if the log channel can't be read
///
async function findTupperLogMessage(client, message)
{
	const channel = await client.channels.fetch(config.chan.tupperLog);
	const messages = await channel.messages.fetch({ limit: 100, cache: false, after: message.id });
	//Discord gives the newest first. An edited post has more than one log, and the oldest is the one from when it was posted
	const oldestFirst = [...messages.values()].reverse();
	return oldestFirst.find(log => isTupperLogMessage(client, log) && log.embeds[0].footer?.text?.includes(message.id)) ?? null;
}

///
/// Delete the records of posts that are older than 365 days. Only /cleandb does this
/// Returns: how many were deleted
///
async function cleanTupperData()
{
	const offset = 365 * 24 * 60 * 60 * 1000
	const timestamp = Date.now() - offset
	const query = {time:{$lt:timestamp}};	//1672531200000}};
	const result = await tupperSchema.find(query);
	const deleted = await tupperSchema.deleteMany(query);
	console.log(query, result.length, deleted)
	return deleted.deletedCount
}

module.exports = {
	isTupperProxyMessage,
	isTupperLogMessage,
	logTupperMessage,
	getTupperData,
	getTupperPlayers,
	findTupperLogMessage,
	deleteTupperProxyMessage,
	cleanTupperData
}

