/// Golden tests: the CURRENT 1v1 duel exp split (funcsDuel.calculateExp).
/// These pin today's behaviour so the approval pipeline (stage D1b) can prove parity. Don't "fix" values here.
const test = require('node:test');
const assert = require('node:assert/strict');

const { calculateExp } = require('../../utilities/funcsDuel.js');
const duel1 = require('../../data/tests/duelData.json');
const duel2 = require('../../data/tests/duelData_2.json');

/// Find a character in a fixture by name
function fixtureChar(fixture, name)
{
	const char = fixture.chars.find(c => c.char == name);
	if (!char) throw new Error(`Fixture has no character "${name}"`);
	return char;
}

/// Build the duelData shape calculateExp reads today
function makeDuel(winner, loser)
{
	return {
		outcome: {
			winner: { uid: winner.user, char: winner.char },
			loser:  { uid: loser.user,  char: loser.char  },
		},
		characters: {
			[winner.char]: { level: winner.level },
			[loser.char]:  { level: loser.level  },
		},
	};
}

/// [label, winner, loser, expected winner xp, expected loser xp]
/// The pool is set by the LOSER's level; each side is clamped to its own cap.
const CASES = [
	[
		'duelData: Alder (5) beats Corin Vale (6)',
		fixtureChar(duel1, 'Alder'), fixtureChar(duel1, 'Corin Vale'),
		{ xp: 450, cap: 500 }, { xp: 150, cap: 600 },
	],
	[
		'duelData_2: Dax (5) beats Edric (8), winner capped',
		fixtureChar(duel2, 'Dax'), fixtureChar(duel2, 'Edric'),
		{ xp: 500, cap: 500 }, { xp: 225, cap: 900 },
	],
	[
		'duelData_2: Fenna (6) beats Garrick Thorne Ashby (7)',
		fixtureChar(duel2, 'Fenna'), fixtureChar(duel2, 'Garrick Thorne Ashby'),
		{ xp: 563, cap: 600 }, { xp: 187, cap: 750 },
	],
	[
		'level 3 beats level 20, winner capped',
		{ char: 'Low', user: '1', level: 3 }, { char: 'High', user: '2', level: 20 },
		{ xp: 150, cap: 150 }, { xp: 1425, cap: 5700 },
	],
	[
		'level 20 beats level 3',
		{ char: 'High', user: '2', level: 20 }, { char: 'Low', user: '1', level: 3 },
		{ xp: 113, cap: 5700 }, { xp: 37, cap: 150 },
	],
];

for (const [label, winner, loser, winXp, lossXp] of CASES)
{
	test(`calculateExp: ${label}`, () => {
		const result = calculateExp(makeDuel(winner, loser));
		assert.deepEqual(result.characters[winner.char].xp, winXp);
		assert.deepEqual(result.characters[loser.char].xp, lossXp);
	});
}

test('calculateExp: sets logDate (ms) and returns the same object', () => {
	const input = makeDuel(fixtureChar(duel1, 'Alder'), fixtureChar(duel1, 'Corin Vale'));
	const result = calculateExp(input);
	assert.equal(result, input);
	assert.equal(typeof result.logDate, 'number');
	assert.ok(Number.isFinite(result.logDate));
});
