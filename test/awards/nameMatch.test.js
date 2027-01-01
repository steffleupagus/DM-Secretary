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

test('a title is told apart from a name', () =>
{
	const isTitleOnly = (a, b) => rankNames(a, [b])[0].isTitleOnly;
	assert.ok(isTitleOnly('Lady', 'Lady Vale') && isTitleOnly('Sir Corin', 'Sir Brann'));
	assert.ok(!isTitleOnly('Vale', 'Lady Vale') && !isTitleOnly('Lady Vale', 'Lady Vale the Red'));
});

test('a shortened name is part of the full one, but not the other way round', () =>
{
	const isShort = (a, b) => rankNames(a, [b])[0].isShort;
	assert.ok(isShort('Des', 'Desdemona') && isShort('Mona', 'Desdemona') && !isShort('Ash', 'Natasha') && isShort('Lady Des', 'Lady Desdemona') && isShort('Des Vale', 'Desdemona Vale'));
	// "Ash" is in the middle. Also not the other way round, too few letters, a word that isn't there, and only a title
	assert.ok(!isShort('Desdemona', 'Des') && !isShort('De', 'Desdemona') && !isShort('Des Holt', 'Desdemona Vale') && !isShort('The', 'Theodora'));
});

test('every name is ranked, the closest first, and exactly the same one before another that only looks it', () =>
{
	assert.deepEqual(rankNames('Corin', ['Brann', 'Corin Vale', 'CORIN', 'Corin']).map(({ name }) => name), ['Corin', 'CORIN', 'Corin Vale', 'Brann']);
	assert.deepEqual(rankNames('Corin', []), []);
});

/// What each name becomes: [name, the player's characters, who it is or null for an NPC, whether that is sure]. 'partial': sure, but the DMs get a note
const MATCHES = [
	['Corin Vale', ['Corin Vale', 'Brann'], 'Corin Vale', true],
	['corin vale', ['Corin Vale', 'Brann'], 'Corin Vale', true],
	['Corinn Vale', ['Corin Vale', 'Brann'], 'Corin Vale', true],		// 94%
	['Coryn Valen', ['Corin Valen', 'Brann'], 'Corin Valen', false],	// 78%
	['Corin', ['Corin Vale', 'Brann'], 'Corin Vale', 'partial'],		// 67%, but the same word
	['corin', ['Corin Vale'], 'Corin Vale', 'partial'],
	['Sir Corin Vale the Red', ['Corin Vale', 'Brann'], 'Corin Vale', 'partial'],
	['Corin', ['Morin', 'Corin Vale'], 'Corin Vale', 'partial'],		// Morin is 75% alike, but the words decide
	['Vale', ['Corin Vale', 'Elena Vale'], null, false],				// The word fits both, and both are equally close
	['Corin', ['Corin Blackwood', 'Corin Vale'], 'Corin Vale', false],	// The word fits both, and this one is closer
	['Corin Vale the Red', ['Corin', 'Corin Vale'], 'Corin Vale', false],
	['Lady', ['Lady Vale', 'Brann'], 'Lady Vale', false],				// Only a title
	['Captain', ['Captain Vale', 'Brann'], 'Captain Vale', false],
	['Ash Golem', ['Ash', 'Brann'], 'Ash', false],						// Maybe someone else, so somebody is asked
	['Sir Ash', ['Ash', 'Brann'], 'Ash', 'partial'],					// A title makes nobody else of them
	['Ash', ['Natasha', 'Brann'], null, false],							// From the middle of a word
	['Lady', ['Lady Vale', 'Lady Ashford'], null, false],				// A title that fits both says nothing
	['Lady Vale', ['Vale', 'Lady'], 'Vale', 'partial'],					// The name counts, not the title
	['Des', ['Desdemona', 'Brann'], 'Desdemona', false],				// Part of a word
	['Des', ['Desdemona', 'Desmond'], 'Desmond', false],				// It fits both, and this one is closer
	['Des', ['Desmond', 'Destiny'], null, false],						// Equally close
	['Corin', ['Morin', 'Corinthian'], 'Corinthian', false],			// Morin is 75% alike, but the word decides
	['Brann\'s Wolf', ['Brann', 'Corin Vale'], null, false],			// The character's name is in the posted one
	['Corin\'s Guard', ['Corin Vale', 'Brann'], null, false],			// Somebody else
	['Marian Holt', ['Marius Holt', 'Brann'], null, false],				// 67%
	['Zyx', ['Corin Vale', 'Brann'], null, false],
	['Zyx', ['Corin Vale'], 'Corin Vale', false],						// The only one
	['Zyx', [], null, false],
];
// Only then do the DMs have to hear about a second character
test('the next closest character is given if only the rating decided', () =>
{
	const getOther = (name, ...characters) => matchCharacter(name, toCharacters(...characters)).other;
	assert.equal(getOther('Des', 'Desdemona', 'Desmond', 'Brann'), 'Desdemona');
	assert.equal(getOther('Corin', 'Corin Blackwood', 'Corin Vale'), 'Corin Blackwood');
	for (const [name, ...characters] of [['Des', 'Desdemona', 'Brann'], ['Corin', 'Morin', 'Corin Vale'], ['Vale', 'Corin Vale', 'Elena Vale'], ['Corin Bale', 'Corin Vale', 'Brann']])
		assert.equal(getOther(name, ...characters), null, name);
});

for (const [name, characters, expected, isExpectedSure] of MATCHES)
{
	test(`${name}, of a player with ${characters.join(' and ') || 'no characters'}, is ${expected ?? 'an NPC'}`, () =>
	{
		const { match, isSure, isPartial, ranked } = matchCharacter(name, toCharacters(...characters));
		assert.deepEqual([match?.name ?? null, isSure, isPartial], [expected, Boolean(isExpectedSure), isExpectedSure === 'partial']);
		// The question lists everyone, whoever it would be first
		assert.deepEqual(ranked.map(one => one.name).sort(), [...characters].sort());
		assert.ok(!match || (ranked[0] === ranked.find(one => one.name === match.name) && match.level === 5));
	});
}
