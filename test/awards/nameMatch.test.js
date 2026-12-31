/// Tests for finding which of a player's characters a posted name is: how alike two names are (rankNames in charMatchUtils.js), and what the
/// limits make of that (participants/nameMatch.js). All names are made up.
const test = require('node:test');
const assert = require('node:assert/strict');

const { rankNames } = require('../../utilities/charMatchUtils.js');
const { matchCharacter } = require('../../utilities/awards/participants/nameMatch.js');

/// A player's characters by their names, all of level 5
const toCharacters = (...names) => names.map(name => ({ name, level: 5 }));

/// How alike two names are, in percent
const compare = (a, b) => Math.round(rankNames(a, [b])[0].score * 100);

// Case, accents, punctuation and fancy letters don't count. Titles and other alphabets do
test('names are compared by their letters', () =>
{
	for (const [a, b] of [['corin vale', 'Corin Vale'], ['CORIN VALE', 'Corin Vale'], ['Élara', 'Elara'], ['Ash\'kar', 'Ashkar'], ['"Corin" Vale', 'Corin Vale'],
		['𝓒𝓸𝓻𝓲𝓷 𝓥𝓪𝓵𝓮', 'Corin Vale'], ['Мира', 'мира']])
		assert.equal(compare(a, b), 100, `${a} / ${b}`);
	assert.equal(compare('Corin', 'Corin Vale'), 67);
	assert.equal(compare('Marian Holt', 'Marius Holt'), 67);
	assert.ok(compare('Lord Vale', 'Lady Vale') < 75);
	assert.equal(compare('Мира', 'Олег'), 0);
});

// Without this, any two names without letters would be the same
test('names without letters are compared as they are', () =>
{
	assert.equal(compare('★★', '♥♥'), 0);
	assert.equal(compare('★★', '★★'), 100);
	assert.deepEqual(rankNames('★★', ['Corin Vale', '♥♥']).map(({ hasSameWords }) => hasSameWords), [false, false]);
});

test('all words of one name have to be in the other', () =>
{
	const hasSameWords = (a, b) => rankNames(a, [b])[0].hasSameWords;
	assert.ok(hasSameWords('Corin', 'Corin Vale') && hasSameWords('Sir Corin Vale', 'Corin Vale') && hasSameWords('Vale, Corin', 'Corin Vale'));
	// Only the family name is the same, or only part of a word
	assert.ok(!hasSameWords('Elena Vale', 'Corin Vale') && !hasSameWords('Cor', 'Corin Vale'));
});

test('every name is ranked, the closest first, and exactly the same one before another that only looks it', () =>
{
	assert.deepEqual(rankNames('Corin', ['Brann', 'Corin Vale', 'CORIN', 'Corin']).map(({ name }) => name), ['Corin', 'CORIN', 'Corin Vale', 'Brann']);
	assert.deepEqual(rankNames('Corin', []), []);
});

/// What each name becomes: [name, the player's characters, who it is or null for an NPC, whether that is sure]
const MATCHES = [
	['Corin Vale', ['Corin Vale', 'Brann'], 'Corin Vale', true],
	['corin vale', ['Corin Vale', 'Brann'], 'Corin Vale', true],
	['Corinn Vale', ['Corin Vale', 'Brann'], 'Corin Vale', true],		// 94%
	['Coryn Valen', ['Corin Valen', 'Brann'], 'Corin Valen', false],	// 78%
	['Corin', ['Corin Vale', 'Brann'], 'Corin Vale', false],
	['Corin', ['Morin', 'Corin Vale'], 'Corin Vale', false],			// Morin is 75% alike, but the words decide
	['Vale', ['Corin Vale', 'Elena Vale'], null, false],				// The word fits both
	['Marian Holt', ['Marius Holt', 'Brann'], null, false],				// 67%
	['Zyx', ['Corin Vale', 'Brann'], null, false],
	['Zyx', ['Corin Vale'], 'Corin Vale', false],						// The only one
	['Zyx', [], null, false],
];
for (const [name, characters, expected, isExpectedSure] of MATCHES)
{
	test(`${name}, of a player with ${characters.join(' and ') || 'no characters'}, is ${expected ?? 'an NPC'}`, () =>
	{
		const { match, isSure, ranked } = matchCharacter(name, toCharacters(...characters));
		assert.deepEqual([match?.name ?? null, isSure], [expected, isExpectedSure]);
		// The question lists everyone, whoever it would be first
		assert.deepEqual(ranked.map(one => one.name).sort(), [...characters].sort());
		assert.ok(!match || (ranked[0] === ranked.find(one => one.name === match.name) && match.level === 5));
	});
}
