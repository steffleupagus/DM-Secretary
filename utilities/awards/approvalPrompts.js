///
/// What a DM is asked before an award button does anything: a menu only they can see, sometimes with buttons below it, and a pop-up for typing. askDuelEditDetails is
/// just for duels, and askSceneEditDetails for scenes. Nothing is locked, saved or posted here: each question only gives back the answer, or null when there is none
/// (cancelled, closed, or no answer in time).
///   askRejectionReason   how to explain a rejection: Explain (opens askText), None, Silent or Cancel
///   askDuelEditDetails   what to change on a duel (edit.js), for which character, and why
///   askSceneEditDetails  which entry to change on a scene (types/scene/edit.js), and what it becomes, in as many menus and buttons as that needs
///   askText              a pop-up with one text box: the note (notes.js), a rejection's reason, or a change's
/// The first three show their menu with showMenu, and every pop-up is shown with showPopUp. Who played someone is asked with askPlayer
/// (participants/prompts.js).
///
const { ButtonStyle, ModalBuilder, TextInputStyle } = require('discord.js');
const { ANSWER_TIME, EDIT, LAYOUT, REJECT_PROMPT, TEXT_LIMIT } = require('./constants.js');
const { askPlayer } = require('./participants/prompts.js');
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
async function askRejectionReason(interaction, type, note = null)
{
	const options = REJECT_PROMPT.OPTIONS.map(({ value, label, description }) => ({ value, label, description: description(type) }));
	const question = { id: 'rejectHow', text: REJECT_PROMPT.QUESTION(type), options, placeholder: REJECT_PROMPT.PLACEHOLDER };
	return await showMenu(interaction, question, async (choice, value) =>
	{
		// Explain: the pop-up is the answer to the choice. Closing it gives no reason, so nothing is rejected
		if (value === 'explain')
		{
			const answer = await askText(choice, { title: REJECT_PROMPT.POPUP_TITLE, label: REJECT_PROMPT.POPUP_LABEL(type), value: note });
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
	});
}

///
/// Ask whoever clicked Edit what to change, in the click's private reply. Works in three steps: a menu with the kinds of change, a
/// menu with whom it is for, then a pop-up for the reason. Every change needs a reason. Taking changes back needs neither a second
/// menu nor a reason, so the first menu is all it asks.
/// @interaction: The click on Edit, already answered privately (deferReply)
/// @kinds: The kinds of change: [{ value, label, description, emoji, question, placeholder, people, max }]. question is the words above
///   the second menu, placeholder what it says before anything is picked (EDIT.PLACEHOLDER if not given), and people its options: [{ value, label, description, emoji, amount, blocked }]. amount is only for a change that needs
///   one typed: { label, value }, the words above its box and what the box starts with. blocked is true for one that can't be made
///   now, so that nobody types a reason for nothing: it gets no pop-up. Both menus get Cancel below their options. A kind without
///   people is done once it is picked. max is only for a kind where several people can be picked: the most of them. `alone` is then true for one that can't be
///   picked together with others, which gets no pop-up either
/// → { what, who, reason, amount }: the values picked in the first and the second menu (who is a list if the kind has max), the typed reason (null if blocked), and the
///   typed amount as text (null for a change without one). For a kind without people, all but `what` are null. null if they
///   cancelled, closed the pop-up or didn't answer
///
async function askDuelEditDetails(interaction, kinds)
{
	// Discord gets only the parts of an option that it knows
	const options = kinds.map(({ value, label, description, emoji }) => ({ value, label, description, emoji }));
	return await showEditMenu(interaction, 'editWhat', EDIT.QUESTION, options, async (choice, what) =>
	{
		await choice.deferUpdate();
		const kind = kinds.find(one => one.value === what);
		if (!kind.people)
			return { what, who: null, reason: null, amount: null };
		// The second menu takes the first one's place in the reply
		return await askDuelEditTarget(interaction, kind);
	});
}

/// The second and third step of askDuelEditDetails, for one kind of change. → what askDuelEditDetails gives back
async function askDuelEditTarget(interaction, { value: what, question, placeholder, people, max })
{
	// The menu gets everything but what is for the pop-up
	const options = people.map(({ amount, blocked, alone, ...option }) => option);
	return await showEditMenu(interaction, 'editWho', question, options, async (choice, value, values) =>
	{
		const who = max ? values : value;
		const picked = people.filter(person => values.includes(person.value));
		const [{ amount }] = picked;
		if (picked.some(({ blocked, alone }) => blocked || (alone && picked.length > 1)))
		{
			await choice.deferUpdate();
			return { what, who, reason: null, amount: null };
		}
		// The amount's box, if this change needs one, above the reason's. The amount may be left empty, the reason may not
		const boxes = [{ customId: 'reason', label: EDIT.REASON_LABEL, style: TextInputStyle.Paragraph, required: true, min: 1, max: TEXT_LIMIT.NOTE }];
		if (amount)
			boxes.unshift({ customId: 'amount', label: amount.label, value: amount.value, style: TextInputStyle.Short, max: 10 });
		const submit = await showPopUp(choice, EDIT.POPUP_TITLE, boxes);
		if (!submit)
			return null;
		await submit.deferUpdate();
		const typed = (id) => submit.fields.getTextInputValue(id);
		return { what, who, reason: typed('reason'), amount: amount ? typed('amount') : null };
	}, placeholder, null, max);
}

///
/// Ask whoever clicked Edit on a scene what to change, in the click's private reply: one menu after another, starting with the entries.
/// @interaction: The click on Edit, already answered privately (deferReply)
/// @menu: The menu to show: { question, options, buttons }. question is the words above it, options its [{ value, label, description, emoji }]. buttons is only
///   for a menu with buttons below it: a list of rows, each like options, which can be picked instead. A value is a number.
///   Or { player }, to ask who played that name instead
/// @getNext: Makes the next menu, in the same shape, once one is answered: getNext(answers), all that was picked so far. null if nothing more is asked
/// @answers: What was picked in the menus before this one. Only this function itself gives it, when it calls itself for the next menu
/// → the numbers that were picked, one for each menu, and for { player } the player's id. null if they cancelled or didn't answer
///
async function askSceneEditDetails(interaction, menu, getNext, answers = [])
{
	// The next menu takes this one's place in the reply
	const goOn = async (value) =>
	{
		const picked = [...answers, value];
		const next = await getNext(picked);
		return next ? await askSceneEditDetails(interaction, next, getNext, picked) : picked;
	};

	if (menu.player)
	{
		// Only ever asked after a menu, which takes the question away in the end (showMenu)
		const answer = await askPlayer({ name: menu.player, id: interaction.id, buttons: [EDIT.CANCEL], time: ANSWER_TIME.MENU,
			show: (view) => interaction.editReply(view), filter: (i) => i.user.id === interaction.user.id });
		return answer?.user ? await goOn(answer.user) : null;
	}

	// Every menu needs its own id, so that a second pick in one doesn't answer the next
	return await showEditMenu(interaction, `editScene${answers.length}`, menu.question, menu.options, async (choice, value) =>
	{
		await choice.deferUpdate();
		return await goOn(Number(value));
	}, EDIT.PLACEHOLDER, menu.buttons);
}

///
/// One of Edit's menus: showMenu, with Cancel as the last option, or as the last button of the first row if there are any. Cancel gives null, and `next` gets every
/// other choice
/// @placeholder: What the menu says before anything is picked
/// @buttons: The rows of buttons below the menu, if it has them. At least one row
/// @max: How many options can be picked. Cancel counts also if it is picked with others
///
async function showEditMenu(interaction, id, text, options, next, placeholder = EDIT.PLACEHOLDER, buttons = null, max = 1)
{
	const answers = buttons ? { options, buttons: buttons.with(0, [...buttons[0], EDIT.CANCEL]) } : { options: [...options, EDIT.CANCEL] };
	const question = { id, text, placeholder, max, ...answers };
	return await showMenu(interaction, question, async (choice, value, values) =>
	{
		if (!values.includes(EDIT.CANCEL.value))
			return await next(choice, value, values);
		await choice.deferUpdate();
		return null;
	});
}

///
/// Show a menu in a click's private reply, wait for the DM to pick an option or click a button below it, and hand the choice to `next`.
/// The menu is taken off the reply once `next` is done, whatever the answer, so it can't be clicked again.
/// @interaction: The click, already answered privately (deferReply)
/// @question: { id, text, options, placeholder, buttons, max }: a name for the menu, the words above it, its options, and what it says before
///   one is picked. buttons are the rows of buttons below it, each a list of { value, label, emoji }. With no options, there are only the buttons.
///   max is how many options can be picked, 1 if not given
/// @next: Gets the choice, not yet answered, the value of the picked option or button, and a list of all that were picked: next(choice, value, values)
/// → what next gives back, or null if the DM didn't answer in time
///
async function showMenu(interaction, { id, text, options, placeholder, buttons = [], max = 1 }, next)
{
	// The reply is seen only by this DM. The ids of the menu and the buttons have no dot, so no command takes their clicks
	const customId = `${id}-${interaction.id}`, getButtonId = ({ value }) => `${customId}-${value}`;
	const buttonRows = buttons.map(row => Prompt.createButtonRow(row.map(button =>
		({ style: ButtonStyle.Secondary, label: button.label, emoji: button.emoji, custom_id: getButtonId(button) }))));
	// Discord refuses an empty menu
	const menuRow = options.length ? [Prompt.createSelectRow(customId, options, 1, max, placeholder)] : [];
	const reply = await interaction.editReply({ embeds: [{ description: `${text}\n${LAYOUT.SPACER}` }], components: [...menuRow, ...buttonRows] });
	try
	{
		// The reply is private, but the filter makes sure anyway that only this DM answers. The ids keep a second pick in a menu
		// that is just being replaced from answering the next one
		const findButton = (i) => buttons.flat().find(button => getButtonId(button) === i.customId);
		const filter = (i) => i.user.id === interaction.user.id && (i.customId === customId || Boolean(findButton(i)));
		const choice = await reply.awaitMessageComponent({ time: ANSWER_TIME.MENU, filter }).catch(() => null);
		if (!choice)
			return null;
		const button = findButton(choice), values = button ? [button.value] : choice.values;
		return await next(choice, values[0], values);
	}
	finally
	{
		// Only for show, so a failure is logged and the answer still counts
		await interaction.editReply({ components: [] }).catch(console.error);
	}
}

///
/// Show a pop-up with one text box, and wait until the DM sends it (showPopUp).
/// The pop-up's own answer is left to the caller, who knows what fits: deferUpdate to change nothing, or a private reply.
/// @from: The click or menu choice the pop-up answers
/// @title, @label: The pop-up's title, and the words above the box. Discord allows 45 characters for each
/// @max: The most characters the DM can type
/// @value: Text the box starts with, for changing what was written before
/// @required: Whether the box must have something in it. The note's may be sent empty, to remove it
/// → { interaction, text }: the pop-up's answer, not yet answered itself, and what was typed. null if the DM closed it, or
///   didn't send it in time
///
async function askText(from, { title, label, max = TEXT_LIMIT.NOTE, value = null, required = true })
{
	const submit = await showPopUp(from, title, [
		{ customId: 'text', label, style: TextInputStyle.Paragraph, required, min: required ? 1 : 0, max, value }]);
	return submit && { interaction: submit, text: submit.fields.getTextInputValue('text') };
}

///
/// Show a pop-up, and wait until the DM sends it. Discord allows a pop-up only as the first answer to a click or a menu choice, so
/// `from` must not have been answered yet.
/// @from: The click or menu choice the pop-up answers
/// @boxes: Its text boxes, as Prompt.createTextInput takes them
/// → the pop-up's answer, not yet answered itself. null if the DM closed it, or didn't send it in time
///
async function showPopUp(from, title, boxes)
{
	// The id is new for each click, so an older pop-up left open can't answer for this one. No dot: no command takes it
	const customId = `awardText-${from.id}`;
	const rows = boxes.map(box => Prompt.createTextInput(box));
	await from.showModal(new ModalBuilder().setCustomId(customId).setTitle(title).addComponents(...rows));

	// Discord sends nothing when a pop-up is closed, so that ends up here when the time runs out
	return await from.awaitModalSubmit({ time: ANSWER_TIME.POPUP, filter: (i) => i.customId === customId }).catch(() => null);
}

module.exports = { askRejectionReason, askDuelEditDetails, askSceneEditDetails, askText };
