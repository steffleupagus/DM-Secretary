///
/// Player confirmation (plan §4.2, CONFIRM): show the players what will be sent to the DMs and wait for 👍 from all of
/// them. One 👎 cancels, and no answer within 30 seconds counts as yes (same as today's scenes).
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { TEXT } = require('./constants.js');
const { AwardError } = require('./errors.js');
const render = require('./render.js');
const Prompt = require('../promptUtils.js');

///
/// Ask the players to confirm ctx.preview. Skipped when nobody is there to ask (auto) or a moderator is closing it
/// from the message menu (force). Throws a DECLINED cancel on 👎.
/// → a note for the trace
///   ask(message, users) → true / false   shows the buttons and waits (tests replace it)
///
async function confirm(ctx, ask = Prompt.confirmDialog)
{
	if (ctx.auto || ctx.force || !ctx.interaction)
		return 'skipped';

	// Everyone with a real Discord id (an unknown player has none)
	const users = [...new Set(ctx.award.participants.map(p => p.user))].filter(u => /^\d+$/.test(u));
	// In DEV and dry runs the names are shown, but nobody is pinged
	const allowedMentions = { users: ctx.dryRun || config.DEV ? [] : users };

	// The summary, then the question with the buttons. These can't be ephemeral: every player must see them.
	const sent = [];
	try
	{
		for (const page of render.playerPages(ctx.preview, ctx.def.render))
			sent.push(await ctx.interaction.followUp({ embeds: [page] }));
		const question = await ctx.interaction.followUp({
			content: users.map(u => `<@${u}>`).join(' ') || undefined,
			embeds: [{ description: TEXT.INSTRUCT.CONFIRM, footer: { text: TEXT.INSTRUCT.CONFIRM_FOOTER } }],
			allowedMentions,
		});
		sent.push(question);
		// A copy, because the dialog sorts the list it is given
		if (!await ask(question, [...users]))
			throw new AwardError('DECLINED', { cancel: true, userMessage: TEXT.INSTRUCT.REFRESH(config.chan.xpLog) });
	}
	finally
	{
		// Clean up either way. After a yes, POST_PLAYER posts the summary that stays.
		await Promise.all(sent.map(message => message.delete().catch(console.error)));
	}
	return `${users.length} player(s)`;
}

module.exports = { confirm };
