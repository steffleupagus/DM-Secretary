///
/// Deletes a scene break that Avrae posts in a scene, as when someone uses !br. The bot takes any break as the end of a scene, so with that one
/// neither /scene nor archiving the thread would find the roleplay before it. The scene stays open, and the players are told to use /scene.
/// A break that someone types by hand stays, so that staff can split a scene on purpose.
///
const { RESTJSONErrorCodes } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
// All called through their files, so that tests can replace what they read from Discord and the database
const ChanUtils = require('../../utilities/channelUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const Mutex = require('../../utilities/mutexUtils.js');
const { reportFault } = require('../../utilities/awards/report.js');

/// What the players are told, and for how long (ms). It can't stay: a thread whose last message is the bot's isn't closed when it is archived
const ADVICE = { title: 'Scene Still Open', description: 'To end this scene and get your exp, use `/scene` instead of `!br`.' };
const ADVICE_SHOWN = 60 * 1000;

///
/// Whether a message is a break by Avrae, and nothing else, in a channel or thread whose scenes earn exp. Duel, mechanics and table channels are left alone.
/// The quick checks come first, because this is asked about every message.
///
async function shouldHandle(client, message)
{
	const { author, channel } = message;
	if (author?.id !== config.bots.avrae || !MsgUtils.isOnlySceneBreak(message))
		return false;
	if (!ChanUtils.isRoleplayChannel(channel) && !ChanUtils.isRoleplayThread(channel))
		return false;
	// Only a thread can be a table's, and only a channel can be a duel's
	const isOther = channel.isThread() ? await ChanUtils.isTableRPThread(channel) : ChanUtils.isDuelRPChannel(channel);
	return !isOther && Boolean(await ChanUtils.isRPExpEligible(channel));
}

/// Delete the break, and tell the players about /scene if there is anything to award. If it fails, the scene debug channel is told
async function handleCreate(client, message)
{
	const { channel } = message;
	try
	{
		await message.delete().catch(ignoreDeleted);
		// Someone is using /scene already
		if (Mutex.test(channel))
			return;
		// Read the same way as by /scene, now that the break is gone
		const roleplay = await MsgUtils.getRoleplayData(channel);
		if (!roleplay?.start)
			return;
		const advice = await channel.send({ embeds: [ADVICE] });
		// unref: waiting for this must not keep the bot from stopping
		setTimeout(() => advice.delete().catch(console.error), ADVICE_SHOWN).unref();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: channel.id, post: message.url, step: 'avrae break' });
	}
}

/// Someone else may have deleted the break first, which is just as good. Any other error is passed on
function ignoreDeleted(error)
{
	if (error?.code !== RESTJSONErrorCodes.UnknownMessage)
		throw error;
}

module.exports = {
	name: 'avraeBreakMsg',
	bot: true,
	menu: false,
	shouldHandle: shouldHandle,
	handleCreate: handleCreate,
	// Only the live bot: DEV is on the same server
	build: config.PRODUCTION
};
