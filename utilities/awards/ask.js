///
/// What the DMs' buttons ask before they do anything (plan §9): menus only the clicker can see, and pop-ups for typing.
/// Nothing is locked or changed here. Each function returns the answer, or throws CANCELED if there is none.
///
const { MessageFlags, ModalBuilder, TextInputStyle } = require('discord.js');
const { TEXT } = require('./constants.js');
const { AwardError } = require('./errors.js');
const { clip } = require('./layout.js');
const { multText } = require('./details.js');
const { fieldsFor, parseAmount } = require('./edits.js');
const record = require('./record.js');
const render = require('./render.js');
const Prompt = require('../promptUtils.js');

/// How long a DM has for each step (ms). No action has more than three, and together they must stay under the 15 minutes
/// Discord lets us respond to one click.
const ASK_TIME = 4 * 60_000;
/// Longest reason or note. An embed field holds 1024 characters, and the date, the writer and the changed character go in
/// front of it.
const TEXT_MAX = 850;
/// Discord's limits: options per select menu, rows per message, and a pop-up's title and labels
const OPTIONS_MAX = 25, ROWS_MAX = 5, LABEL_MAX = 45;

// ── Helpers ─────────────────────────────────────────────────────────────

/// Show a private menu under the clicked message, run `use(menu)`, and remove the menu whatever happened
async function withMenu(interaction, payload, use)
{
	const menu = await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral });
	try { return await use(menu); }
	finally { await interaction.deleteReply(menu.id).catch(console.error); }
}

/// Wait for the next choice in a menu
async function pick(menu)
{
	const choice = await menu.awaitMessageComponent({ time: ASK_TIME }).catch(() => null);
	if (!choice)
		throw new AwardError('CANCELED', { cancel: true });
	return choice;
}

/// Show a pop-up in response to a click or choice and wait until it is sent. → the submit interaction
async function popUp(from, title, inputs)
{
	// The id is unique to this click, so an abandoned pop-up from an earlier one can't answer for it. No dot in our
	// ids: interactionCreate would take the part before it for a command name.
	const customId = `awardInput-${from.id}`;
	await from.showModal(new ModalBuilder().setCustomId(customId).setTitle(clip(title, LABEL_MAX)).addComponents(...inputs));
	// Closing the pop-up sends nothing, so that ends up here as a timeout
	const answer = await from.awaitModalSubmit({ time: ASK_TIME, filter: i => i.customId === customId }).catch(() => null);
	if (!answer)
		throw new AwardError('CANCELED', { cancel: true });
	await answer.deferUpdate();
	return answer;
}

/// A required text box for a reason or note
function textBox(customId, label)
{
	return Prompt.createTextInput({ customId, label, style: TextInputStyle.Paragraph, required: true, min: 1, max: TEXT_MAX });
}

// ── Questions ───────────────────────────────────────────────────────────

///
/// How to reject: with a typed reason, without one, or without telling the players.
/// → { reason, silent }
///
async function askReason({ interaction })
{
	const { TITLE, PROMPT, INPUT, OPTIONS } = TEXT.REJECT;
	const components = [Prompt.createSelectRow('rejectReason', [...OPTIONS], 1, 1, PROMPT)];
	return withMenu(interaction, { content: PROMPT, components }, async (menu) =>
	{
		const choice = await pick(menu);
		const [value] = choice.values;
		if (value === 'explain')
		{
			const answer = await popUp(choice, TITLE, [textBox('reason', INPUT)]);
			return { reason: answer.fields.getTextInputValue('reason'), silent: false };
		}
		await choice.deferUpdate();
		if (value === 'cancel')
			throw new AwardError('CANCELED', { cancel: true });
		return { reason: null, silent: value === 'silent' };
	});
}

///
/// The text of a note. The pop-up is the response to the click itself, so the click must not be deferred first, and
/// from here on it is the pop-up's interaction that can reply to the DM.
/// → { text }
///
async function askNote(ctx)
{
	const { TITLE, INPUT } = TEXT.NOTE;
	ctx.interaction = await popUp(ctx.interaction, TITLE, [textBox('note', INPUT)]);
	return { text: ctx.interaction.fields.getTextInputValue('note') };
}

///
/// What to override: whose award, which amount, the new value and why. Leaving the value empty goes back to the
/// calculated one.
/// → { pid, field, value, reason }: value is null to remove the override
///
async function askOverride({ award, interaction })
{
	const { WHO, WHAT, VALUE, REASON, FIELDS, HELP } = TEXT.OVERRIDE;
	// A menu holds 25 characters, so a large award gets several
	const people = award.participants.map((p, i) => ({ label: clip(render.headingOf(award, p), 100), value: String(i) }));
	const who = [];
	for (let i = 0; i < people.length && who.length < ROWS_MAX; i += OPTIONS_MAX)
		who.push(Prompt.createSelectRow(`overrideWho-${i}`, people.slice(i, i + OPTIONS_MAX), 1, 1, WHO));

	return withMenu(interaction, { content: WHO, components: who }, async (menu) =>
	{
		let choice = await pick(menu);
		const p = award.participants[Number(choice.values[0])];
		const fields = fieldsFor(award, p);
		let [field] = fields;
		// No need to ask when there is only one thing to change
		if (fields.length > 1)
		{
			const options = fields.map(f => ({ label: FIELDS[f], description: HELP[f] ?? HELP.kind, value: f }));
			await choice.update({ content: WHAT, components: [Prompt.createSelectRow('overrideWhat', options, 1, 1, WHAT)] });
			choice = await pick(menu);
			[field] = choice.values;
		}

		const isMult = field === 'mult';
		const calculated = isMult ? multText(p.mult) : String(p.reward[field].calc ?? 0);
		const current = isMult ? p.multOverride : p.reward[field].override;
		const answer = await popUp(choice, `${FIELDS[field]}: ${p.char ?? 'Unnamed'}`, [
			// Starts with the override that is there now, if any
			Prompt.createTextInput({ customId: 'value', label: clip(VALUE(calculated), LABEL_MAX), max: 12,
									 value: current === null ? null : String(current) }),
			textBox('reason', REASON),
		]);
		return { pid: record.pid(p), field, value: parseAmount(field, answer.fields.getTextInputValue('value')),
				 reason: answer.fields.getTextInputValue('reason') };
	});
}

module.exports = { askReason, askNote, askOverride };
