///
/// Questions for the players while a session is being closed (plan §4). Only used when someone is there to answer:
/// an automatic close takes the defaults instead (§10). The DMs' questions are in ask.js.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { TEXT, TIME } = require('./constants.js');
const { AwardError } = require('./errors.js');
const { clip } = require('./layout.js');
const render = require('./render.js');
const Prompt = require('../promptUtils.js');
const Utils = require('../utilFuncs.js');

/// Who may answer besides the players, as in promptUtils
const STAFF = [config.role.Staff, config.role.Moderator];

///
/// Ask who won a duel, with a select box: unlike a row of buttons, it has room for group duels (D4). The first answer
/// counts, from a player in the duel, whoever ran the command, or staff.
/// → { p, user }: the winning participant and who chose. Choosing Cancel, or no answer in time, throws CANCELED.
///
async function askWinner(ctx)
{
	const { participants } = ctx.award;
	const players = [...new Set(participants.map(p => p.user))];
	const allowed = [...players, ctx.closure.by];
	// Each option's value is the character's position in the award. The HP left is what made this unclear, so show it.
	const options = participants.map((p, i) => ({ label: clip(render.headingOf(ctx.award, p), 100),
												  description: `${p.hp.cur} / ${p.hp.max} HP left`, value: String(i) }));
	options.push({ label: 'Cancel', value: 'cancel', emoji: config.emoji.no });
	const message = await ctx.interaction.followUp({
		content: players.map(u => `<@${u}>`).join(' '),
		embeds: [{ description: TEXT.INSTRUCT.WINNER }],
		// No dot in the id: interactionCreate would take the part before it for a command name
		components: [Prompt.createSelectRow('winner', options, 1, 1, TEXT.INSTRUCT.WINNER_PICK)],
		// In DEV and dry runs the names are shown, but nobody is pinged
		allowedMentions: { users: ctx.dryRun || config.DEV ? [] : players },
	});

	try
	{
		const filter = (choice) =>
		{
			// Discord shows an error for any choice that isn't answered, including ones that don't count
			choice.deferUpdate().catch(console.error);
			return allowed.includes(choice.user.id) || Utils.hasAnyRole(choice.member, STAFF);
		};
		const choice = await message.awaitMessageComponent({ filter, time: TIME.PROMPT }).catch(() => null);
		// No choice at all means the time ran out
		const value = choice?.values[0] ?? 'cancel';
		if (value === 'cancel')
			throw new AwardError('CANCELED', { cancel: true });
		return { p: participants[Number(value)], user: choice.user.id };
	}
	finally
	{
		await message.delete().catch(console.error);
	}
}

module.exports = { askWinner };
