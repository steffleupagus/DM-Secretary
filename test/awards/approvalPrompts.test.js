/// Tests for the questions DMs are asked before an award button acts (utilities/awards/approvalPrompts.js). No Discord: the click, the menu
/// choice and the pop-up are stand-ins that answer as told and keep what the bot sent.
const test = require('node:test');
const assert = require('node:assert/strict');

const { TextInputStyle } = require('discord.js');
const { askDuelEditDetails, askRejectionReason, askText, askToConfirm } = require('../../utilities/awards/approvalPrompts.js');
const { EDIT, TEXT_LIMIT } = require('../../utilities/awards/constants.js');

///
/// A click on Reject, already answered privately, and what the DM does next.
///   pick     the menu option the DM picks: 'explain', 'none', 'silent' or 'cancel'. null: no answer in time. A list answers one menu
///            after another, as Edit has two
///   text     what they type in the pop-up, or the reason in Edit's. null: they close it
///   amount   what they type in the box for an amount, if the pop-up has one
///   by       who picks the option, to check that nobody else's choice counts
/// → { click, edits, modals, choice, submits }: edits are the click's reply as it was changed, modals the pop-ups shown (as
///   Discord gets them), choice the menu choice, submits the pop-ups' answers
///
function makeReject({ pick = 'none', text = 'Not enough roleplay', amount = null, by = '7' } = {})
{
	const edits = [], modals = [], submits = [], picks = [].concat(pick);
	// The pop-up's answer: it says which pop-up it belongs to, and keeps whether the bot answered it
	const makeSubmit = (customId) => ({ customId, answered: false, fields: { getTextInputValue: (id) => ({ text, reason: text, amount })[id] },
										async deferUpdate() { this.answered = true; } });
	const choice =
	{
		id: '900', user: { id: by }, values: [], answered: false,
		async deferUpdate() { this.answered = true; },
		async showModal(modal) { modals.push(modal.toJSON()); },
		// Times out, as Discord's does, when the pop-up is closed
		async awaitModalSubmit({ filter })
		{
			const submit = makeSubmit(modals.at(-1).custom_id);
			if (text === null || !filter(submit))
				throw new Error('time');
			submits.push(submit);
			return submit;
		},
	};
	// The reply the menu is shown in. It times out when nobody picks, or only someone else does
	const reply =
	{
		async awaitMessageComponent({ filter })
		{
			// The choice comes from the menu that is shown now
			const value = picks.shift() ?? null;
			choice.values = [value];
			choice.customId = edits.at(-1).components[0].toJSON().components[0].custom_id;
			if (value === null || !filter(choice))
				throw new Error('time');
			return choice;
		},
	};
	const click = { id: '800', user: { id: '7' }, async editReply(payload) { edits.push(payload); return reply; } };
	return { click, edits, modals, choice, submits };
}

/// A menu's options as Discord gets them, from one of the changes to the reply: the first menu's if not given
const optionsOf = (edits, place = 0) => edits[place].components[0].toJSON().components[0].options;

/// Each option gives its own answer: a typed reason, no reason, or nothing posted at all
test('each way of rejecting gives its answer', async () => {
	assert.deepEqual(await askRejectionReason(makeReject({ pick: 'explain' }).click, 'duel'), { reason: 'Not enough roleplay', silent: false });
	assert.deepEqual(await askRejectionReason(makeReject({ pick: 'none' }).click, 'duel'), { reason: null, silent: false });
	assert.deepEqual(await askRejectionReason(makeReject({ pick: 'silent' }).click, 'duel'), { reason: null, silent: true });
});

/// Cancel, no answer, and a closed pop-up all mean the award isn't rejected
test('cancelling, not answering or closing the pop-up gives no answer', async () => {
	assert.equal(await askRejectionReason(makeReject({ pick: 'cancel' }).click, 'duel'), null);
	assert.equal(await askRejectionReason(makeReject({ pick: null }).click, 'duel'), null);
	assert.equal(await askRejectionReason(makeReject({ pick: 'explain', text: null }).click, 'duel'), null);
});

/// The reply is private, but only the DM who clicked may answer anyway
test('someone else\'s choice doesn\'t count', async () => {
	assert.equal(await askRejectionReason(makeReject({ by: '8' }).click, 'duel'), null);
});

/// The menu goes once it is answered, or not, so that it can't be picked again
test('the menu is taken off the reply afterwards', async () => {
	for (const pick of ['explain', 'none', 'silent', 'cancel', null])
	{
		const { click, edits } = makeReject({ pick });
		await askRejectionReason(click, 'duel');
		assert.deepEqual(edits.at(-1), { components: [] }, `after ${pick}`);
	}
});

/// The words name the award's type, so scenes and tables can use the same question
test('the question offers the four choices, in the type\'s words', async () => {
	const { click, edits } = makeReject();
	await askRejectionReason(click, 'scene');
	assert.match(edits[0].embeds[0].description, /this scene's rejection/);
	assert.deepEqual(optionsOf(edits).map(o => o.value), ['explain', 'none', 'silent', 'cancel']);
	assert.match(optionsOf(edits).find(o => o.value === 'silent').description, /scene without posting/);
});

/// Every choice is answered, so Discord doesn't show the DM an error. The pop-up answers Explain, and is answered itself
test('the choice and the pop-up are both answered', async () => {
	const none = makeReject({ pick: 'none' });
	await askRejectionReason(none.click, 'duel');
	assert.equal(none.choice.answered, true);

	const explain = makeReject({ pick: 'explain' });
	await askRejectionReason(explain.click, 'duel');
	assert.equal(explain.choice.answered, false, 'the pop-up is the answer to Explain');
	assert.equal(explain.submits[0].answered, true);
});

/// The reason's pop-up: one required box with room for a few lines, as long as a note can be, and named for the type
test('the reason\'s pop-up asks for up to a note\'s length', async () => {
	const { click, modals } = makeReject({ pick: 'explain' });
	await askRejectionReason(click, 'duel');
	const [{ title, components: [{ components: [box] }] }] = modals;
	assert.equal(title, 'Rejection reason');
	assert.deepEqual([box.label, box.style, box.required, box.min_length, box.max_length],
		['Why was this duel rejected?', TextInputStyle.Paragraph, true, 1, TEXT_LIMIT.NOTE]);
	assert.equal(TEXT_LIMIT.NOTE, 850);
});

/// The reason is saved as the award's note, so its pop-up starts with the note there is, or empty without one
test('the reason\'s pop-up starts with the note', async () => {
	for (const note of [null, 'Good fight'])
	{
		const { click, modals } = makeReject({ pick: 'explain' });
		await askRejectionReason(click, 'duel', note);
		assert.equal(modals[0].components[0].components[0].value ?? null, note);
	}
});

/// The kinds of change Edit offers, as edit.js gives them: Change Outcome and Set Exp. Alder won, and has 600 exp set by hand
const KINDS = [
	{ ...EDIT.OUTCOME, people: [{ ...EDIT.WINNER_OPTION('Alder', true), value: '0' }, { ...EDIT.WINNER_OPTION('Corin Vale', false), value: '1' }] },
	{ ...EDIT.EXP, people: [{ ...EDIT.EXP_OPTION('Alder', 450, 600), value: '0', amount: { label: EDIT.EXP_LABEL(99999), value: '600' } }] },
];

/// Edit asks for the kind of change first, then for the character, each with Cancel below. The pop-up then asks why. Cancel, no
/// answer and a closed pop-up give nothing, in either menu. The menu goes each time
test('Edit asks what to change, then for whom, then why', async () => {
	const ask = async (answers) => { const dm = makeReject(answers); return { ...dm, answer: await askDuelEditDetails(dm.click, KINDS) }; };

	const { answer, edits, modals } = await ask({ pick: ['outcome', '1'], text: 'HP was late' });
	assert.deepEqual(answer, { what: 'outcome', who: '1', reason: 'HP was late', amount: null });
	assert.deepEqual(optionsOf(edits).map(o => o.label), ['Change Outcome', 'Set Exp', 'Cancel']);
	assert.deepEqual(optionsOf(edits, 1).map(o => [o.label, o.description]),
		[['Alder', 'Currently: winner'], ['Corin Vale', 'Currently: loser'], ['Cancel', 'Change nothing']]);
	// What each menu says before anything is picked: the winner's menu has its own words
	const placeholder = (place) => edits[place].components[0].toJSON().components[0].placeholder;
	assert.deepEqual([placeholder(0), placeholder(1)], ['Pick one', 'Select the Winner']);
	assert.deepEqual(edits.at(-1), { components: [] });
	// Discord refuses a pop-up with a longer title or label
	const [{ title, components: [{ components: [box] }] }] = modals;
	assert.ok(title.length <= 45 && box.label.length <= 45);
	assert.equal(box.required, true);

	for (const answers of [{ pick: 'cancel' }, { pick: null }, { pick: ['outcome', 'cancel'] }, { pick: ['outcome', null] },
		{ pick: ['outcome', '1'], text: null }])
	{
		const none = await ask(answers);
		assert.equal(none.answer, null);
		assert.deepEqual(none.edits.at(-1), { components: [] });
	}
});

/// A kind of change without people, such as taking one back, is done once it is picked: no second menu and no pop-up
test('Edit asks no more for a kind without people', async () => {
	const dm = makeReject({ pick: 'reverse' });
	const kinds = [...KINDS, { ...EDIT.REVERSE, description: EDIT.REVERSE_TEXT.OUTCOME }];
	assert.deepEqual(await askDuelEditDetails(dm.click, kinds), { what: 'reverse', who: null, reason: null, amount: null });
	assert.equal(dm.choice.answered, true);
	assert.equal(dm.modals.length, 0);
	// Only the first menu, and then taking it off
	assert.equal(dm.edits.length, 2);
	assert.deepEqual(dm.edits[1], { components: [] });
});

/// A change that can't be made now gets no pop-up, and is given back without a reason, so that the caller can say why
test('Edit asks no reason for a change that can\'t be made', async () => {
	const kinds = [{ ...EDIT.EXP, people: [{ ...EDIT.RECALCULATE(), blocked: true }] }];
	const dm = makeReject({ pick: ['xp', 'recalculate'] });
	assert.deepEqual(await askDuelEditDetails(dm.click, kinds), { what: 'xp', who: 'recalculate', reason: null, amount: null });
	assert.equal(dm.modals.length, 0);
	assert.equal(optionsOf(dm.edits, 1)[0].description, 'Not possible: the HP doesn\'t show who won');
});

/// A change that needs an amount gets a box for it above the reason's. It starts with the amount it is given, and may be sent empty
test('Edit asks for an amount when the change needs one', async () => {
	const dm = makeReject({ pick: ['xp', '0'], text: 'Half', amount: '225' });
	assert.deepEqual(await askDuelEditDetails(dm.click, KINDS), { what: 'xp', who: '0', reason: 'Half', amount: '225' });
	assert.equal(optionsOf(dm.edits, 1)[0].description, 'Currently: 600 (set by hand, calculated: 450)');
	const [amount, reason] = dm.modals[0].components.map(row => row.components[0]);
	assert.deepEqual([amount.value, amount.required, amount.style], ['600', false, TextInputStyle.Short]);
	assert.deepEqual([reason.value ?? null, reason.required], [null, true]);
	assert.ok(amount.label.length <= 45);
});

/// askText on its own, as the Note button uses it: it takes a title, label, length and starting text, and leaves the pop-up's
/// answer to the caller
test('a text pop-up can be shaped by its caller, who answers it', async () => {
	const { choice, modals } = makeReject({ text: 'Fixed the typo' });
	const answer = await askText(choice, { title: 'Change your note', label: 'Note', max: 300, value: 'Fixd the typo' });
	assert.equal(answer.text, 'Fixed the typo');
	assert.equal(answer.interaction.answered, false);
	const [box] = modals[0].components[0].components;
	assert.deepEqual([modals[0].title, box.label, box.max_length, box.value], ['Change your note', 'Note', 300, 'Fixd the typo']);
});

/// Only the button that goes on counts as a yes, and only from whoever clicked. Either way, the buttons are gone afterwards
test('going on needs a click on the right button', async () => {
	for (const [answer, by, expected] of [[0, '7', true], [1, '7', false], [null, '7', false], [0, '8', false]])
	{
		const views = [];
		const reply = { async awaitMessageComponent({ filter })
		{
			const buttons = views[0].components[0].toJSON().components;
			assert.deepEqual(buttons.map(button => button.label), ['Go on', 'Cancel']);
			const choice = { user: { id: by }, customId: buttons[answer]?.custom_id, async deferUpdate() {} };
			if (!filter(choice))
				throw new Error('time');
			return choice;
		} };
		const click = { id: '800', user: { id: '7' }, async editReply(view) { views.push(view); return reply; } };
		assert.equal(await askToConfirm(click, 'Sure?', 'Go on'), expected);
		assert.deepEqual(views.at(-1).components, []);
	}
});

/// Each pop-up's id comes from the click it answers, so a pop-up left open from an earlier click can't answer for a new one
test('a pop-up only takes its own answer', async () => {
	const first = makeReject(), second = makeReject();
	second.choice.id = '901';
	await askText(first.choice, { title: 'T', label: 'L' });
	await askText(second.choice, { title: 'T', label: 'L' });
	assert.notEqual(first.modals[0].custom_id, second.modals[0].custom_id);
	assert.ok(!first.modals[0].custom_id.includes('.'), 'no command may take it');
});
