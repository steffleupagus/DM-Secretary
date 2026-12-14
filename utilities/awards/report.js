///
/// Posts to the debug channel when something breaks, with what is needed to find out why.
///
const util = require('util');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);

/// Most of an error to show. Discord allows 4096 characters in an embed's description.
const MAX_LENGTH = 3500;

///
/// Report a fault. Never throws, because a failed report must not cause more trouble.
/// @error: What was thrown
/// @client: The Discord client
/// @type: The kind of session ('duel'), which picks the channel from config.debug
/// @channel: The id of the channel the session was in
/// @step: What was being done at the time, like 'gather'
/// @award: Optionally, the award as far as it got. It is attached to the post
///
async function reportFault(error, { client, type, channel, step, award = null })
{
	// inspect also shows what is nested inside the error: discord.js often puts the real reason there
	const details = util.inspect(error, { depth: 5 });
	// Log it first, in case Discord is what is broken
	console.error(`Award fault (${type}, ${step}):`, details);
	try
	{
		const debugChannel = await client.channels.fetch(config.debug[type]);
		await debugChannel.send({
			embeds: [{
				title: `${config.emoji.no} Award error: ${type}`,
				// ``` inside the details would end the code block early
				description: `\`\`\`\n${details.replaceAll('```', "'''").slice(0, MAX_LENGTH)}\n\`\`\``,
				fields: [
					{ name: 'Channel', value: `<#${channel}>`, inline: true },
					{ name: 'Step', value: step, inline: true },
				],
			}],
			files: award ? [toFile(award)] : [],
			allowedMentions: { parse: [] },		// Names are for reading: never ping anyone
		});
	}
	catch (failure)
	{
		console.error('Could not post the award fault:', failure);
	}
}

/// An award as a file to attach to a message. It is made in memory, so nothing is written to disk.
function toFile(award)
{
	return { name: 'award.json', attachment: Buffer.from(JSON.stringify(award, null, 2)) };
}

module.exports = { reportFault, toFile };
