/// issues.js tests (stage 1e): adding, rebuilding and displaying issues, and the wording of the whole catalog.
const test = require('node:test');
const assert = require('node:assert/strict');

const { ISSUE } = require('../../utilities/awards/constants.js');
const issues = require('../../utilities/awards/issues.js');
const record = require('../../utilities/awards/record.js');
const { makeAward, assign } = require('./helpers/ledgerHelpers.js');

// Noon on 11 December (no day boundary nearby, so the time zone doesn't matter)
const NOW = Date.parse('2026-12-11T18:00:00Z');

/// A scene award with the given entries
const scene = (...entries) => makeAward('scene', '123456789012345678', NOW, entries);

test('add stores a code once, and refuses unknown or wrong-type codes', () => {
	const award = scene();
	// The same issue twice (a resumed action) is kept once; different data is a separate occurrence
	issues.add(award, 'PART.UNKNOWN_USER', { name: 'Pip' });
	issues.add(award, 'PART.UNKNOWN_USER', { name: 'Pip' });
	issues.add(award, 'PART.UNKNOWN_USER', { name: 'Wren' });
	assert.equal(award.issues.length, 2);
	// What was added passes the record's own validation
	assert.deepEqual(record.check(award), []);
	// A typo, and a duel issue on a scene
	assert.throws(() => issues.add(award, 'PART.NOPE'), TypeError);
	assert.throws(() => issues.add(award, 'DUEL.OUTCOME_UNRESOLVED'), TypeError);
	// clear removes every occurrence of the code
	issues.clear(award, 'PART.UNKNOWN_USER');
	assert.deepEqual(award.issues, []);
});

test('has compares by severity', () => {
	const award = makeAward('duel', null, NOW, []);
	// An info note is neither a warning nor a block
	issues.add(award, 'CLOSE.FORCED');
	assert.equal(issues.has(award, 'warn'), false);
	// A block counts as a warning too, so the embed also turns orange
	issues.add(award, 'DUEL.OUTCOME_UNRESOLVED');
	assert.equal(issues.has(award, 'warn'), true);
	assert.equal(issues.has(award, 'block'), true);
});

test('refresh follows the participants and leaves other issues alone', () => {
	const award = scene({ user: 'u1', char: 'Innkeeper', level: 0, npc: true, mult: 1 },
						{ user: 'u1', char: 'Vex', level: 20, mult: 1 },
						{ user: 'u2', char: 'Aria', level: 10, mult: 1 });
	issues.add(award, 'CLOSE.AUTO');
	// Aria went past her cap
	Object.assign(award.participants[2], { cap: { overflowMult: 0.5 } });
	award.participants[2].reward.rpp.overflow = 500;
	issues.refresh(award);
	assert.deepEqual(award.issues.map(i => i.code), ['CLOSE.AUTO', 'AWARD.PENDING_NPC', 'AWARD.PENDING_L20', 'AWARD.CAPPED']);
	// Once both choices are made and the cap is undone, only the closing issue is left
	assign('scene', award.participants[0], 'rpp');
	assign('scene', award.participants[1], 'keep');
	award.participants[2].cap = null;
	issues.refresh(award);
	assert.deepEqual(award.issues.map(i => i.code), ['CLOSE.AUTO']);
});

test('fields groups general issues by code, most serious first, and hides DM-only ones from players', () => {
	const award = scene();
	issues.add(award, 'PART.SOLO', { user: 'u1' });
	issues.add(award, 'PART.UNKNOWN_USER', { name: 'Pip' });
	issues.add(award, 'PART.UNKNOWN_USER', { name: 'Wren' });
	// The warning comes first although it was added last, with both occurrences in one field
	assert.deepEqual(issues.fields(award), [
		{ name: '⚠️ Unknown player', value: 'Couldn\'t tell who played **Pip**. Skipped.\nCouldn\'t tell who played **Wren**. Skipped.' },
		{ name: 'ℹ️ Only one player', value: 'Only <@u1> took part.' },
	]);
	// Neither is meant for players
	assert.deepEqual(issues.fields(award, 'all'), []);
});

test('issues about a character go with that character, not at the top', () => {
	// The same player's two characters, so matching on the player alone would be wrong
	const award = scene({ user: 'u1', char: 'Aria', level: 10, mult: 1 }, { user: 'u1', char: 'Bram', level: 5, mult: 1 });
	const [aria, bram] = award.participants;
	issues.add(award, 'PART.LOW_MATCH', { user: 'u1', char: 'Aria', name: 'Ari' });
	issues.add(award, 'PART.NO_LEVEL', { user: 'u1', char: 'Aria' });
	assert.deepEqual(issues.linesFor(award, aria), [
		'⚠️ **Character not set up** *Treated as an NPC. The player should run `!setup`.*',
		'⚠️ **Unsure character match**: matched from `Ari`.',
	]);
	assert.deepEqual(issues.linesFor(award, bram), []);
	assert.deepEqual(issues.fields(award), []);
	// Players don't see DM-only issues here either
	assert.deepEqual(issues.linesFor(award, aria, 'all'), []);
	// A character who isn't in the award has no field, so the issue stays at the top and names them
	issues.add(award, 'RP.INSUFFICIENT', { user: 'u2', char: 'Vera', posts: 2, length: 112 });
	assert.deepEqual(issues.fields(award), [{ name: '⚠️ Not enough RP', value: '**Vera** (<@u2>) 2 posts, 112 characters.' }]);
});

test('cap and pending issues aren\'t repeated, because the character\'s field already says them', () => {
	const award = scene({ user: 'u1', char: 'Vex', level: 20, mult: 1 });
	issues.refresh(award);
	// Recorded on the award, but shown neither as a line nor at the top
	assert.deepEqual(award.issues.map(i => i.code), ['AWARD.PENDING_L20']);
	assert.deepEqual(issues.linesFor(award, award.participants[0]), []);
	assert.deepEqual(issues.fields(award), []);
});

test('every catalog entry has wording that uses the data it is given', () => {
	// Every field any issue reads. A misspelled one would show up as "undefined" in the text.
	const data = { user: 'u1', char: 'Aria', name: 'Ari', chars: ['Aria', 'Bram'], names: ['Wolf'], channel: '1', count: 2, days: 20, posts: 1,
				   length: 100, rpp: 500, to: 'Bram', level: 12, dayKey: '2026-12-11' };
	for (const [group, entries] of Object.entries(ISSUE))
		for (const [name, def] of Object.entries(entries))
		{
			const text = def.render(data);
			// The text may be empty only where the heading above it already says who it is about
			assert.ok(def.name && (text || def.perChar), `${group}.${name} has text`);
			assert.doesNotMatch(text, /undefined|NaN|\[object/, `${group}.${name}`);
		}
});
