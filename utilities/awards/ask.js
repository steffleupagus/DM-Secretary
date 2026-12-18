///
/// What a DM is asked before an award button does anything: a menu only they can see, and a pop-up for typing. Nothing here is
/// about duels, so scenes and tables can ask the same way. Nothing is locked, saved or posted here: each question only gives back
/// the answer, or null when there is none (cancelled, closed, or no answer in time).
///   askRejection   how to explain a rejection: Explain (opens askText), None, Silent or Cancel
///   askText        a pop-up with one box for the note, from Note (notes.js) or as a rejection's reason
///
const { ModalBuilder, TextInputStyle } = require('discord.js');
const { ASK, LAYOUT, LIMIT, REJECT } = require('./constants.js');
const Prompt = require('../promptUtils.js');

///
/// Ask the DM who clicked Reject how to explain it, in the click's private reply. Explain opens a pop-up for the reason.
/// The menu is taken off the reply afterwards, whatever the answer, so it can't be clicked again.
/// @interaction: The click on Reject, already answered privately (deferReply)
/// @type: The award's kind, such as 'duel', for the words
/// @note: The award's note, or null. The reason is saved as the note, so the pop-up starts with it and nobody overwrites one unseen
/// → { reason, silent }: reason is the typed text, or null for None and Silent. silent is true when nothing should go to the exp
///   log. null if the DM cancelled, closed the pop-up or didn't answer
///
async function askRejection(interaction, type, note = null)
{
	// The menu, under a question, in the reply only this DM sees. Its id has no dot, so no command takes its clicks
	const options = REJECT.OPTIONS.map(({ value, label, description }) => ({ value, label, description: description(type) }));
	const menu = Prompt.createSelectRow(`rejectHow-${interaction.id}`, options, 1, 1, REJECT.PLACEHOLDER);
	const reply = await interaction.editReply({ embeds: [{ description: `${REJECT.QUESTION(type)}\n${LAYOUT.SPACER}` }],
												components: [menu] });
	try
	{
		// The reply is private, but the filter makes sure anyway that only this DM answers
		const choice = await reply.awaitMessageComponent({ time: ASK.MENU, filter: (i) => i.user.id === interaction.user.id })
			.catch(() => null);
		if (!choice)
			return null;
		const [value] = choice.values;

		// Explain: the pop-up is the answer to the choice. Closing it gives no reason, so nothing is rejected
		if (value === 'explain')
		{
			const answer = await askText(choice, { title: REJECT.TITLE, label: REJECT.LABEL(type), value: note });
			if (!answer)
				return null;
			await answer.interaction.deferUpdate();
			return { reason: answer.text, silent: false };
		}

		// Any other choice needs no more from the DM
		await choice.deferUpdate();
		if (value === 'cancel')
			return null;
		return { reason: null, silent: value === 'silent' };
	}
	finally
	{
		// Only for show, so a failure is logged and the answer still counts
		await interaction.editReply({ components: [] }).catch(console.error);
	}
}

///
/// Show a pop-up with one text box, and wait until the DM sends it. Discord allows a pop-up only as the first answer to a click or
/// a menu choice, so `from` must not have been answered yet.
/// The pop-up's own answer is left to the caller, who knows what fits: deferUpdate to change nothing, or a private reply.
/// @from: The click or menu choice the pop-up answers
/// @title, @label: The pop-up's title, and the words above the box. Discord allows 45 characters for each
/// @max: The most characters the DM can type
/// @value: Text the box starts with, for changing what was written before
/// @required: Whether the box must have something in it. The note's may be sent empty, to remove it
/// → { interaction, text }: the pop-up's answer, not yet answered itself, and what was typed. null if the DM closed it, or
///   didn't send it in time
///
async function askText(from, { title, label, max = LIMIT.NOTE, value = null, required = true })
{
	// The id is new for each click, so an older pop-up left open can't answer for this one. No dot: no command takes it
	const customId = `awardText-${from.id}`;
	const box = Prompt.createTextInput({ customId: 'text', label, style: TextInputStyle.Paragraph, required, min: required ? 1 : 0, max, value });
	await from.showModal(new ModalBuilder().setCustomId(customId).setTitle(title).addComponents(box));

	// Discord sends nothing when a pop-up is closed, so that ends up here when the time runs out
	const submit = await from.awaitModalSubmit({ time: ASK.TEXT, filter: (i) => i.customId === customId }).catch(() => null);
	if (!submit)
		return null;
	return { interaction: submit, text: submit.fields.getTextInputValue('text') };
}

module.exports = { askRejection, askText };
