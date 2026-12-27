///
/// Timer: at each reset of the daily caps, posts in the exp log channel that they have reset, and when the next reset is. It pings nobody.
/// The message is only news: the caps reset by themselves, because their usage is kept for each day apart (utilities/awards/capTracker.js).
/// It also clears days that are too old out of the cap records, at each reset and when the bot starts. Just before that, NPCs and Level 20s that nobody
/// chose for in time become RPP (utilities/awards/types/scene/deadline.js).
///
/// Only the next reset is ever planned, and nothing is posted at start-up, so a restart can't post twice. If the bot is down at the reset,
/// that day's message is left out, and the clean-up is done at start-up instead. bot.js loads and starts every file in this folder. DEV has its
/// own channel and its own cap records.
///
const { EmbedBuilder } = require('discord.js');
const { createLedger } = require('../../utilities/awards/capTracker.js');
const { LAYOUT } = require('../../utilities/awards/constants.js');
const { reportFault } = require('../../utilities/awards/report.js');
const time = require('../../utilities/awards/time.js');
const { convertExpiredScenes } = require('../../utilities/awards/types/scene/deadline.js');

const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);

/// Where the message goes: the channel that the exp log posts are in
const XP_LOG = config.DEV ? config.debug.xpLog : config.chan.xpLog;

/// The timer for the next reset, or null while there is none
let nextReset = null;

/// Plan the next reset, and clean up now. Starting again replaces the plan, instead of adding a second one
async function startTimer(client)
{
	planReset(client, time.getNextCapReset());
	await cleanUpCapRecords(client);
}

/// Take the planned reset back
function stopTimer()
{
	clearTimeout(nextReset);
	nextReset = null;
}

///
/// Plan the message and the clean-up for one reset. When it is due, the one after it is planned first, so that nothing that goes wrong can stop
/// the later ones.
/// @reset: The reset (ms)
///
function planReset(client, reset)
{
	stopTimer();
	nextReset = setTimeout(async () =>
	{
		// Counted from the planned reset, because a timer can go off a moment early, and the next reset would then still be this one. If it
		// goes off very late, such as after the computer slept, the resets that were missed are skipped
		const following = time.getNextCapReset(Math.max(reset, Date.now()));
		planReset(client, following);
		await postResetMessage(client, following);
		await cleanUpCapRecords(client);
	}, Math.max(0, reset - Date.now()));
}

/// Give RPP for the choices that nobody made in time, then clear old days out of the cap records. Never throws, as postResetMessage: after a fault, the next clean-up does what is left
async function cleanUpCapRecords(client)
{
	try
	{
		await convertExpiredScenes(client);
		await createLedger().clearOldDays();
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: XP_LOG, step: 'cap clean-up' });
	}
}

///
/// Post that the caps have reset. Never throws, because nothing would catch it: a fault goes to the scenes' debug channel
/// @following: The next reset (ms), for the countdown
///
async function postResetMessage(client, following)
{
	try
	{
		const at = Math.floor(following / 1000);
		const embed = new EmbedBuilder()
			.setTitle('⏰ Daily Caps Reset ⏰')
			.setDescription(`The daily exp caps for duels and scenes have reset.\nNext reset: <t:${at}:F> (<t:${at}:R>)\n${LAYOUT.SPACER}`);
		const channel = await client.channels.fetch(XP_LOG);
		await channel.send({ embeds: [embed] });
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: XP_LOG, step: 'reset message' });
	}
}

module.exports = { name: 'capReset', startTimer, stopTimer };
