///
/// Posts to the debug channel when something breaks, with what is needed to find out why.
/// Only for faults. A refusal is not one: types/duel/award.js posts those itself (see errors.js). BUILDER_PING is for every post there that someone has
/// to look at.
///
const util = require('util');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { DEBUG_FILE_NAME, createJsonAttachment } = require('./awardFile.js');

/// Most of an error to show. Discord allows 4096 characters in an embed's description.
/// The rest is left spare for the code block around it, and the log is not cut to this length.
const MAX_ERROR_LENGTH = 3500;

///
/// Added to a post in a debug channel to ping the Builders. The ping is above the embed, because one inside it never notifies anyone. Nobody else is
/// pinged, whatever the post says. In DEV the role is shown, but not notified: faults are caused on purpose there, and DEV uses the same channels.
///
const BUILDER_PING =
{
	content: `<@&${config.role.Builder}>`,
	allowedMentions: config.DEV ? { parse: [] } : { roles: [config.role.Builder] },
};

///
/// Report a fault. Never throws, because a failed report must not cause more trouble.
/// Works in two steps: write the error to the log, then post it to the debug channel.
/// @error: What was thrown
/// @client: The Discord client
/// @type: The kind of session ('duel'), which picks the channel from config.debug
/// @channel: The id of the channel the session was in
/// @post: Optionally, the link to the post whose button was clicked, or to a message in the scene, so that it can be opened from the report
/// @step: What was being done at the time, like 'score' or 'post'
/// @award: Optionally, the award as far as it got. It is attached as award.json
/// @data: Optionally, what was known before there was an award, such as the duel to close. Attached as data.json without one
///
async function reportFault(error, { client, type, channel, post = null, step, award = null, data = null })
{
	// inspect also shows what is nested inside the error: discord.js often puts the real reason there
	const details = util.inspect(error, { depth: 5 });
	// Log it first, in case Discord is what is broken
	console.error(`Award fault (${type}, ${step}):`, details);
	try
	{
		// The JSON to look into. If it broke before anything was known, nothing is attached
		const files = award ? [createJsonAttachment(award)] : data ? [createJsonAttachment(data, DEBUG_FILE_NAME)] : [];
		// Each kind of session has its own debug channel
		const debugChannel = await client.channels.fetch(config.debug[type]);
		await debugChannel.send({
			...BUILDER_PING,
			embeds: [{
				title: `${config.emoji.no} Award error: ${type}`,
				// Colored as JavaScript, so the call stack is easier to read. ``` inside the details would end the code block early
				description: `\`\`\`js\n${details.replaceAll('```', "'''").slice(0, MAX_ERROR_LENGTH)}\n\`\`\``,
				// Where it happened, and how far it got
				fields: [
					{ name: 'Channel', value: `<#${channel}>`, inline: true },
					// Not every fault has a post to link to
					...(post ? [{ name: 'Post', value: post, inline: true }] : []),
					{ name: 'Step', value: step, inline: true },
				],
			}],
			files,
		});
	}
	catch (failure)
	{
		// The post didn't go through, so the log is all there is. Add this second error to it
		console.error('Could not post the award fault:', failure);
	}
}

module.exports = { BUILDER_PING, reportFault };
