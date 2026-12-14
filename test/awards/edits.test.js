/// Override tests (stage 2b): the maths and typed amounts (edits.js), the questions (ask.js) and the Calcs and Inspect
/// text (details.js). approval.test.js covers the buttons themselves.
const test = require('node:test');
const assert = require('node:assert/strict');

const { TEXT } = require('../../utilities/awards/constants.js');
const ask = require('../../utilities/awards/ask.js');
const details = require('../../utilities/awards/details.js');
const { fieldsFor, parseAmount, recalculate, explain, override } = require('../../utilities/awards/edits.js');
const { createLedger } = require('../../utilities/awards/ledger.js');
const { memoryStore, makeAward, assign } = require('./helpers/ledgerHelpers.js');

const NOW = Date.parse('2026-12-11T18:00:00Z');
const ARIA = { user: 'u1', char: 'Aria', level: 10, mult: 0.75 };
const NPC = { user: 'u1', char: 'Innkeeper', level: 0, npc: true, mult: 0.8 };

// ── Amounts ─────────────────────────────────────────────────────────────

test('typed amounts: what is accepted, and what is refused rather than guessed', () => {
	// [field, text, result]
	for (const [field, text, amount] of [
		['mult', '1.5', 1.5], ['mult', ' 2x ', 2], ['mult', '.5', 0.5], ['mult', '0', 0],
		['xp', '1200', 1200], ['gp', '1,200', 1200], ['rpp', '1,200,000', 1200000], ['xp', '0', 0],
		// Empty = remove the override. 0 above is a real amount.
		['mult', '', null], ['xp', '  ', null],
	])
		assert.equal(parseAmount(field, text), amount, `${field} "${text}"`);
	// "1,5" could be 1.5 or 15; rewards are whole numbers; nothing is negative or absurdly large
	for (const [field, text] of [['mult', '1,5'], ['mult', '-1'], ['mult', '1500'], ['mult', 'lots'], ['mult', '.'],
								 ['xp', '12.5'], ['xp', '1,20'], ['xp', '-5'], ['xp', '12000000'], ['xp', '1200 xp']])
		assert.throws(() => parseAmount(field, text), { code: 'BAD_AMOUNT' }, `${field} "${text}"`);
});

test('a duel refuses a mult override and keeps amount overrides when worked out again', async () => {
	// No message id: the changed award is checked, and only a real one would pass
	const award = makeAward('duel', null, NOW, [ARIA]);
	const [aria] = award.participants;
	// What a type's calculate does: the same amounts every time
	const def = { calculate: (a) => { a.participants[0].reward.xp.calc = 900; } };
	const interaction = { user: { id: 'dm1' } };
	// A menu from before the award changed could still send one
	await assert.rejects(override({ award, def, interaction, answer: { pid: 'u1:Aria', field: 'mult', value: 2, reason: 'x' } }),
						 { code: 'WRONG_STATUS' });
	assert.equal(aria.multOverride, null);
	// A single amount can be changed, and stays changed
	await override({ award, def, interaction, answer: { pid: 'u1:Aria', field: 'xp', value: 500, reason: 'x' } });
	await recalculate(def, award);
	assert.deepEqual([aria.reward.xp.calc, aria.reward.xp.override], [900, 500]);
});

test('which amounts can be changed depends on what the entry can earn', () => {
	const award = makeAward('scene', 'a1', NOW, [ARIA, NPC]);
	const [aria, npc] = award.participants;
	assert.deepEqual(fieldsFor(award, aria), ['mult', 'xp', 'rpp']);
	// An NPC waiting for a choice has no amounts yet; taken as RPP it has only that
	assert.deepEqual(fieldsFor(award, npc), ['mult']);
	assign('scene', npc, 'rpp');
	assert.deepEqual(fieldsFor(award, npc), ['mult', 'rpp']);
	// An override that is already there can always be removed, even if the entry can't earn it any more
	npc.reward.xp.override = 100;
	assert.deepEqual(fieldsFor(award, npc), ['mult', 'xp', 'rpp']);
	// Duels have gold, but no mult: who won decides the amounts
	const duel = makeAward('duel', 'a2', NOW, [ARIA]);
	assert.deepEqual(fieldsFor(duel, duel.participants[0]), ['xp', 'gp', 'rpp']);
});

// ── Questions ───────────────────────────────────────────────────────────

///
/// A DM who makes `picks` in the menus, in order, then types `typed` in the pop-up. `seen` collects what they were shown.
///
function dm(picks, typed)
{
	const seen = { menus: [], modal: null, deleted: 0 };
	const choices = picks.map((value, i) => ({
		id: String(i), values: [value],
		update: async ({ components }) => { seen.menus.push(components.map(row => row.toJSON().components[0])); },
		showModal: async (modal) => { seen.modal = modal.toJSON(); },
		awaitModalSubmit: async () => ({ deferUpdate: async () => {}, fields: { getTextInputValue: (id) => typed[id] } }),
	}));
	const interaction = {
		followUp: async ({ components }) =>
		{
			seen.menus.push(components.map(row => row.toJSON().components[0]));
			// No choice left = the DM stopped answering, which discord.js reports as an error
			return { id: 'menu', awaitMessageComponent: async () => choices.shift() ?? Promise.reject(new Error('time')) };
		},
		deleteReply: async () => { seen.deleted++; },
	};
	return { seen, interaction };
}

test('the override questions: who, what, then the amount and reason', async () => {
	const award = makeAward('scene', 'a1', NOW, [ARIA, NPC]);
	award.participants[0].reward.xp.override = 900;
	const { seen, interaction } = dm(['0', 'xp'], { value: '1,000', reason: 'Nice' });
	assert.deepEqual(await ask.askOverride({ award, interaction }), { pid: 'u1:Aria', field: 'xp', value: 1000, reason: 'Nice' });
	const [[who], [what]] = seen.menus;
	assert.deepEqual(who.options.map(o => o.label), ['Aria (10)', 'Innkeeper (NPC)']);
	assert.deepEqual(what.options.map(o => o.value), ['mult', 'xp', 'rpp']);
	// The box starts with the current override, and its label has the calculated amount
	const [value, reason] = seen.modal.components.map(row => row.components[0]);
	assert.equal(value.value, '900');
	assert.ok(value.label.includes(String(award.participants[0].reward.xp.calc)));
	// Empty is allowed for the amount (remove it), but there is always a reason
	assert.deepEqual([value.required, reason.required], [false, true]);
	assert.equal(seen.deleted, 1);
});

test('an NPC without a choice goes straight to its mult', async () => {
	const award = makeAward('scene', 'a1', NOW, [ARIA, NPC]);
	const { seen, interaction } = dm(['1'], { value: '', reason: 'Back' });
	assert.deepEqual(await ask.askOverride({ award, interaction }), { pid: 'u1:Innkeeper', field: 'mult', value: null, reason: 'Back' });
	assert.equal(seen.menus.length, 1);
});

test('no answer, or an unreadable amount, stops it and removes the menu', async () => {
	const award = makeAward('scene', 'a1', NOW, [ARIA]);
	const silent = dm([], {});
	await assert.rejects(ask.askOverride({ award, interaction: silent.interaction }), { code: 'CANCELED' });
	const typo = dm(['0', 'mult'], { value: '1,5', reason: 'x' });
	await assert.rejects(ask.askOverride({ award, interaction: typo.interaction }), { code: 'BAD_AMOUNT' });
	assert.deepEqual([silent.seen.deleted, typo.seen.deleted], [1, 1]);
});

test('a large award gets a menu per 25 characters', async () => {
	const award = makeAward('scene', 'a1', NOW, Array.from({ length: 60 }, (_, i) => ({ ...ARIA, char: `Char ${i}` })));
	const { seen, interaction } = dm(['59', 'mult'], { value: '1', reason: 'x' });
	// The last character is in the third menu
	assert.equal((await ask.askOverride({ award, interaction })).pid, 'u1:Char 59');
	const [who] = seen.menus;
	assert.deepEqual(who.map(menu => menu.options.length), [25, 25, 10]);
	// Discord refuses two menus with the same id
	assert.equal(new Set(who.map(menu => menu.custom_id)).size, 3);
});

test('pop-up labels fit in Discord\'s 45 characters', () => {
	const { OVERRIDE, NOTE, REJECT } = TEXT;
	for (const label of [OVERRIDE.VALUE('1200000'), OVERRIDE.VALUE('12.345x'), OVERRIDE.REASON, NOTE.INPUT, NOTE.TITLE, REJECT.INPUT, REJECT.TITLE])
		assert.ok(label.length <= 45, label);
});

// ── Calcs and Inspect ───────────────────────────────────────────────────

test('Calcs explains exp, the cap and the overflow', async () => {
	const ledger = createLedger({ store: memoryStore(), clock: () => NOW });
	await ledger.apply(makeAward('scene', 'earlier', NOW, [{ ...ARIA, mult: 2.5 }]));
	const { award } = await ledger.preview(makeAward('scene', 'a1', NOW, [{ ...ARIA, mult: 1 }, NPC]));
	const [aria, npc] = award.participants;
	// A step from the type itself comes first; one with no text is left out
	const steps = { Length: 5000, merge: { before: 1 } };
	assert.deepEqual(details.calcLines(award, aria, { steps }), [
		'Length: 5000',
		'Exp: 1200 at level 10 × 1x = 1200',
		'Daily cap: 3600 / 3600',
		'Past the cap: 500 RPP',
	]);
	// Nothing is worked out for an undecided NPC, except what it would be worth as RPP
	assert.deepEqual(details.calcLines(award, npc), ['If taken as RPP: 1000 × 0.8x = 800']);
});

test('Calcs names what a DM changed, and has text for everyone', () => {
	const award = makeAward('scene', 'a1', NOW, [ARIA, { ...NPC, mult: 0 }]);
	const [aria] = award.participants;
	aria.multOverride = 2;
	aria.reward.xp.calc = 2400;
	aria.reward.xp.override = 900;
	assert.deepEqual(details.calcLines(award, aria), [
		'Mult: 0.75x, changed by a DM to 2x',
		'Exp: 1200 at level 10 × 2x = 2400',
		'Exp: 2400, changed by a DM to 900',
	]);
	// The NPC earned nothing, so it has no steps; Discord refuses an empty field
	const [page] = details.calcPages(award);
	assert.deepEqual(page.fields[1], { name: 'Innkeeper (NPC)', value: 'Nothing earned' });
});

test('explain works the steps out again, and says when the rules have changed', async () => {
	const award = makeAward('duel', null, NOW, [ARIA, { ...ARIA, char: 'Bram' }]);
	const [aria, bram] = award.participants;
	[aria.reward.xp.calc, bram.reward.xp.calc] = [900, 900];
	// A type whose exp for Bram is different now; Aria's is the same as when it was saved
	const def = { calculate: (a) => { a.participants[1].reward.xp.calc = 300; }, steps: () => [{ Duel: 'won' }, { Duel: 'lost' }],
				  calcSummary: () => 'The pools' };
	const before = structuredClone(award);
	const explained = await explain(def, award);
	assert.deepEqual(explained, { summary: 'The pools',
								  entries: [{ steps: { Duel: 'won' }, changed: false }, { steps: { Duel: 'lost' }, changed: true }] });
	// Only looked at: the saved amounts are what was approved
	assert.deepEqual(award, before);
	// Each character gets their own steps, and only Bram the warning
	const [page] = details.calcPages(award, explained);
	assert.equal(page.description, 'The pools');
	const [first, second] = page.fields.map(f => f.value);
	assert.ok(first.startsWith('Duel: won') && !first.includes(TEXT.CALCS.CHANGED));
	assert.ok(second.includes(TEXT.CALCS.CHANGED) && second.includes('Duel: lost'));
	// A type without steps of its own still works, and a reassigned entry isn't compared
	bram.reassign = { to: 'Cleo', toLevel: 8, mult: 1 };
	const { summary, entries } = await explain({ calculate: def.calculate }, award);
	assert.deepEqual([summary, entries[1]], [null, { steps: {}, changed: false }]);
});

test('Inspect lists what an override changed, but not the values an approval or undo changed', () => {
	const award = makeAward('scene', 'a1', NOW, [ARIA]);
	// The same change under each action, so only the action decides whether it is listed
	const diff = [{ path: 'participants[0].cap.appliedMult', from: 0, to: 1 }];
	// The History field after one such action
	const historyOf = (action) =>
	{
		award.history = [{ at: NOW, user: 'dm1', action, diff }];
		return details.inspectPages(award)[0].fields.find(f => f.name === 'History').value;
	};
	assert.match(historyOf('override'), /Aria\.cap\.appliedMult/);
	// Who did it and when is still there, on a single line
	for (const action of ['approve', 'undo'])
	{
		assert.match(historyOf(action), new RegExp(`<@dm1> \\*\\*${action}\\*\\*$`));
		assert.equal(historyOf(action).includes('\n'), false);
	}
});

test('Inspect keeps to the latest actions and fits Discord\'s limits', () => {
	const award = makeAward('scene', 'a1', NOW, [ARIA]);
	award.closure = { mode: 'archive', by: null };
	// 40 actions that each change a lot
	const diff = Array.from({ length: 30 }, (_, i) => ({ path: `participants[0].reward.step${i}`, from: 'a'.repeat(99), to: i }));
	award.history = Array.from({ length: 40 }, (_, i) => ({ at: NOW, user: 'dm1', action: `action${i}`, diff: [{ path: 'status', from: 'a', to: 'b' }, ...diff] }));
	const pages = details.inspectPages(award);
	const text = JSON.stringify(pages);
	// Newest first, with a count of what isn't shown
	assert.ok(text.indexOf('**action39**') < text.indexOf('**action38**'));
	assert.ok(!text.includes('**action24**') && text.includes('…and 25 earlier') && text.includes('…and 24 more'));
	// The status is clear from the action itself
	assert.ok(!text.includes('`status`'));
	for (const page of pages)
		for (const field of page.fields)
			assert.ok(field.value.length > 0 && field.value.length <= 1024, field.name);
	// An award with nothing in it yet still has text in every field, which Discord requires
	for (const { value } of details.inspectPages(makeAward('scene', 'a2', NOW, []))[0].fields)
		assert.ok(value);
});
