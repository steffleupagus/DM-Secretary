///
/// Timer: at each reset of the daily caps, posts in the exp log channel that they have reset, and when the next reset is. It pings nobody.
/// The message is only news: the caps reset by themselves, because their usage is kept for each day apart (utilities/awards/capTracker.js).
///
/// Only the next reset is ever planned, and nothing is posted at start-up, so a restart can't post twice. If the bot is down at the reset,
/// that day's message is left out. bot.js loads and starts every file in this folder, and DEV has its own channel.
///
const { EmbedBuilder } = require('discord.js');
const { LAYOUT } = require('../../utilities/awards/constants.js');
const { reportFault } = require('../../utilities/awards/report.js');
const time = require('../../utilities/awards/time.js');

const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);

/// Where the message goes: the channel that the exp log posts are in
const XP_LOG = config.DEV ? config.debug.xpLog : config.chan.xpLog;

/// The planned message, or null while there is none
let nextMessage = null;

/// Plan the message for the next reset. Starting again replaces the plan, instead of adding a second one
async function startTimer(client)
{
	planResetMessage(client, time.getNextCapReset());
}

/// Take the planned message back
function stopTimer()
{
	clearTimeout(nextMessage);
	nextMessage = null;
}

///
/// Plan the message for one reset. When it is due, the one after it is planned first, so that nothing that goes wrong can stop the later ones.
/// @reset: The reset (ms)
///
function planResetMessage(client, reset)
{
	stopTimer();
	nextMessage = setTimeout(async () =>
	{
		// Counted from the planned reset, because a timer can go off a moment early, and the next reset would then still be this one. If it
		// goes off very late, such as after the computer slept, the resets that were missed are skipped
		const following = time.getNextCapReset(Math.max(reset, Date.now()));
		planResetMessage(client, following);
		await postResetMessage(client, following);
	}, Math.max(0, reset - Date.now()));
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
