///
/// Telling people about an error (plan §3.4): the user gets one short line, and config.debug[type] gets everything
/// needed to reproduce it, with award.json attached. Kept out of errors.js so that file stays free of Discord.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { TEXT, EMBED, LIMIT } = require('./constants.js');
const { wrap, describe } = require('./errors.js');
const { clip } = require('./layout.js');
const { link } = require('./format.js');
const store = require('./store.js');

/// The stages that ran, one per line: "GATHER · 120 ms · 2 characters"
function traceText(trace)
{
	return trace.map(({ stage, ms, note }) => `${stage} · ${ms} ms${note ? ` · ${note}` : ''}`).join('\n');
}

///
/// Report an error from a pipeline run or a DM action. Never throws: failing to report must not hide the error.
///   ctx    { type, stage, client, channel, interaction, message, award, trace }; any of them may be missing.
///          `message` is the DM approval message, once there is one
///   quiet  true = don't tell the user (their part worked; only something behind the scenes failed)
/// A cancel only tells the user, because nothing is broken.
/// → the AwardError
///
async function report(ctx, err, { quiet = false } = {})
{
	const error = wrap(err);
	if (!quiet && ctx.interaction)
		// The reply was deferred by the command. It may be gone (deleted, or over 15 minutes old): nothing to do then.
		await ctx.interaction.editReply({ content: error.userMessage, embeds: [], components: [] }).catch(console.error);
	if (error.cancel)
		return error;

	// Whoever ran the command or clicked the button; nobody when a thread was archived
	const by = ctx.interaction?.user?.id ?? ctx.award?.closure?.by;
	try
	{
		const details = describe(error);
		console.error(details);
		const channel = await ctx.client.channels.fetch(config.debug[ctx.type] ?? config.debug.misc);
		await channel.send({
			embeds: [{
				title: `${config.emoji.no} ${TEXT.VIEW.LABEL[ctx.type] ?? 'Award'} error: ${error.code}`,
				// ``` inside the details would end the code block early
				description: `\`\`\`\n${clip(details.replaceAll('```', '\'\'\''), 3500)}\n\`\`\``,
				color: EMBED.COLOR.ERROR,
				fields: [
					{ name: 'Stage', value: ctx.stage ?? 'None', inline: true },
					{ name: 'Channel', value: ctx.channel ? `<#${ctx.channel.id}>` : 'None', inline: true },
					{ name: 'By', value: by ? `<@${by}>` : 'Automatic', inline: true },
					{ name: 'Award', value: ctx.message ? link(ctx.message.channelId, ctx.message.id) : 'Not posted' },
					{ name: 'Trace', value: clip(traceText(ctx.trace ?? []) || 'None', LIMIT.FIELD) },
				],
			}],
			// The award as it was when it failed, which may differ from what the DM message has saved
			files: ctx.award ? [store.toFile(ctx.award)] : [],
			allowedMentions: { parse: [] },		// The mentions are for reading: don't ping anyone
		});
	}
	catch (failure)
	{
		console.error('Could not post the debug report:', failure);
	}
	return error;
}

module.exports = { report, traceText };
