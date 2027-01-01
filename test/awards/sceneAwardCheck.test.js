/// Tests for a scene's exp worked out for the award, and for the check that the approval post says the same. That a scene stays open if they differ
/// is tested in closeScene.test.js and sceneCommand.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');

// Recognizing characters reads all of them from the database when it loads, so that is replaced first
const LevelUtils = require('../../utilities/levelUtils.js');
LevelUtils.findLevelData = async () => [];

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const ExpUtils = require('../../utilities/expUtils.js');
const { MULT } = require('../../utilities/awards/constants.js');
const { assignExperience, consolidateData } = require('../../utilities/awards/participants/roleplay.js');
const { calcSceneExp } = require('../../utilities/awards/rules/exp.js');
const { calcRoleplayMult } = require('../../utilities/awards/rules/mult.js');
const { calcSceneRewards } = require('../../utilities/awards/types/scene/calc.js');
const { compareSceneRewards, postSceneComparison } = require('../../utilities/awards/types/scene/awardCheck.js');

const ALDER = '100000000000000001', CORIN = '100000000000000002';
const CHANNEL = '200000000000000001', START = 'https://example.com/start';
const NPC = 0, SKIP = -1;
const { yes, warn } = config.emoji;

// --- The sums ---

// The live bot's own sums are the measure, for every amount of roleplay a scene can reasonably have
test('the multiplier is the live bot\'s, for 0 to 60,000 characters over 1 to 5 days', () =>
{
	for (let days = 1; days <= 5; ++days)
		for (let length = 0; length <= 60000; ++length)
		{
			// Only call assert when they differ: 300,000 calls would be slow
			const live = ExpUtils.calculateHybridRPMult(length, days), result = calcRoleplayMult(length, days, MULT.SCENE);
			if (live !== result)
				assert.fail(`${length} characters over ${days} days: ${live} live, ${result} new`);
		}
});

// Written out, so that changing both sums in the same wrong way is noticed too
test('the multiplier at the edges', () =>
{
	const EDGES = [
		// [characters, days, multiplier]
		[0, 1, 0],			// Nothing written
		[500, 1, 0],		// Where the curve for one day starts
		[100000, 1, 1],		// At most 1 for one day
		[100000, 2, 2],		// At most 1 for each day
		[100000, 5, 3],		// Never more than 3
		[5000, 2, 1],		// Where the curve for several days starts
	];
	for (const [length, days, expected] of EDGES)
		assert.equal(calcRoleplayMult(length, days, MULT.SCENE), expected, `${length} characters over ${days} days`);
});

// Every multiplier with 2 decimals, from 0 to 3
test('the exp is the live bot\'s at every level', () =>
{
	for (let level = 0; level <= 20; ++level)
		for (let i = 0; i <= 300; ++i)
			assert.equal(calcSceneExp(level, i / 100), ExpUtils.calculateRoleplayExp(level, i / 100), `level ${level}, ${i / 100}x`);
	// A level that doesn't exist earns nothing
	assert.equal(calcSceneExp(21, 1), 0);
});

// --- The comparison ---

/// One name in a scene, as it was recognized. 10,000 characters on one day earn a multiplier of 1
const makeCharacter = ({ char, user = ALDER, level = 5, length = 10000, daily = ['2026-01-01'], ...rest }) =>
	({ name: char, char, user, level, rp: { length, posts: 10 }, daily, ...rest });

///
/// A scene as createSceneAward gets it: what the approval post shows, and a copy of the characters from before.
///   names   who posted: a list of what makeCharacter takes
///
function makeScene(names)
{
	const live = assignExperience(consolidateData(names.map(makeCharacter)));
	return { channel: CHANNEL, start: START, live, characters: names.map(makeCharacter) };
}

/// The line at the top of the post
const NOTE = 'What this means';

///
/// Compare a scene, post that in the scene debug channel, and read it back.
/// → { same, title, header, lines, files, description }: whether both sides agree, the post's title, its first line, a line for each character, the
///   attached files as [{ name, data }], and the whole text
///
async function compareScene(scene)
{
	const sent = [];
	const channels = { fetch: async (id) => { assert.equal(id, config.debug.scene); return { send: async (post) => { sent.push(post); } }; } };
	const result = calcSceneRewards(consolidateData(scene.characters));
	const { same, lines: compared } = compareSceneRewards(scene.live, result);
	await postSceneComparison({ channels }, scene, compared, { live: scene.live, new: result }, NOTE);
	const [{ embeds: [{ title, description }], files, allowedMentions }] = sent;
	// A comparison pings nobody
	assert.deepEqual(allowedMentions, { parse: [] });
	const [header, note, , ...lines] = description.split('\n');
	assert.equal(note, NOTE);
	return { same, title, header, lines, description, files: files.map(({ name, attachment }) => ({ name, data: JSON.parse(attachment.toString()) })) };
}

/// Alder at level 5 and Corin Vale at level 6, with a multiplier of 1 each
const TWO = [{ char: 'Alder' }, { char: 'Corin Vale', user: CORIN, level: 6 }];

// Every kind of character: over several days and two names, with a level, an NPC waiting for a choice, an NPC that gets RPP, one who was
// skipped, and one who wrote too little
test('the same result has no differences', async () =>
{
	const scene = makeScene([
		{ char: 'Corin Vale', user: CORIN, level: 6 },
		{ char: 'Corin Vale', user: CORIN, level: 6, daily: ['2026-01-02'] },
		{ char: 'Alder' },
		{ char: 'Brann', level: 3, length: 100 },
		{ char: 'Guard', level: NPC },
		{ char: 'Innkeeper', level: NPC, rpp: 1 },
		{ char: 'Zyx', level: SKIP },
	]);
	const { same, header, lines } = await compareScene(scene);
	assert.equal(same, true);
	assert.equal(header, `<#${CHANNEL}> · [Scene start](${START})`);
	assert.deepEqual(lines, [
		`${yes} **Corin Vale** (6) · \`2\`x · \`1200\` exp`,
		`${yes} **Alder** (5) · \`1\`x · \`500\` exp`,
		`${yes} **Brann** (Skip) · \`0\`x`,
		`${yes} **Guard** (NPC) · \`1\`x`,
		`${yes} **Innkeeper** (NPC) · \`1\`x · \`1000\` RPP`,
		`${yes} **Zyx** (Skip) · \`1\`x`,
	]);
});

// Each time the approval post is said to show something else for Alder. Only Alder is marked, and comes first
const DIFFERENCES = [
	{ what: 'multiplier', change: { xp: 0.5 }, line: '(5) · `0.5`x live, `1`x new · `250` exp live, `500` exp new' },
	{ what: 'level', change: { level: 4 }, line: '(4) · level `4` live, level `5` new · `1`x · `250` exp live, `500` exp new' },
	{ what: 'NPC', change: { level: NPC }, line: '(NPC) · level `NPC` live, level `5` new · `1`x · `0` exp live, `500` exp new' },
	{ what: 'skipped character', change: { level: SKIP }, line: '(Skip) · level `Skip` live, level `5` new · `1`x · `0` exp live, `500` exp new' },
];
for (const { what, change, line } of DIFFERENCES)
{
	test(`a different ${what} is reported, with the data attached`, async () =>
	{
		const scene = makeScene(TWO);
		Object.assign(scene.live.find(character => character.char === 'Alder'), change);
		const { same, title, lines, files } = await compareScene(scene);
		assert.deepEqual([same, title], [false, 'Scene not closed: two different results']);
		assert.deepEqual(lines, [`${warn} **Alder** ${line}`, `${yes} **Corin Vale** (6) · \`1\`x · \`600\` exp`]);
		// Both sides' characters
		assert.deepEqual(files.map(file => file.name), ['data.json']);
		assert.deepEqual([files[0].data.live.length, files[0].data.new.length], [2, 2]);
	});
}

test('different RPP is reported', async () =>
{
	const scene = makeScene([{ char: 'Innkeeper', level: NPC, rpp: 1 }]);
	scene.live[0].rpp = 900;
	const { lines } = await compareScene(scene);
	assert.deepEqual(lines, [`${warn} **Innkeeper** (NPC) · \`1\`x · \`900\` RPP live, \`1000\` RPP new`]);
});

// The same name with another player is somebody else, so each side has one that the other hasn't
test('a character that only one side has is listed once for each', async () =>
{
	const scene = makeScene([{ char: 'Alder' }]);
	scene.live[0].user = CORIN;
	const { same, lines } = await compareScene(scene);
	assert.equal(same, false);
	assert.deepEqual(lines, [`${warn} **Alder** (5) · only in the live result`, `${warn} **Alder** (5) · only in the new result`]);
});

// More than fits in one post. The one that differs is last in the scene, and must still be shown
test('a very long scene is cut, but never its differences', async () =>
{
	const scene = makeScene(Array.from({ length: 100 }, (_, i) => ({ char: `Guest ${i + 1} ${'x'.repeat(50)}` })));
	scene.live[99].xp = 0.5;
	const { lines, description } = await compareScene(scene);
	assert.ok(description.length <= 4096, `The text is ${description.length} long`);
	assert.ok(lines[0].startsWith(`${warn} **Guest 100 `), lines[0]);
	// Everyone is either listed or counted
	assert.equal(lines.at(-1), `…and ${100 - (lines.length - 1)} more`);
});
