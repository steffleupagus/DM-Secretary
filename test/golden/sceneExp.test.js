/// Golden tests: the CURRENT scene mult assignment (funcsScene.assignExperience).
/// These pin today's behaviour so the approval pipeline (stage S1b) can prove parity. Don't "fix" values here.
const test = require('node:test');
const assert = require('node:assert/strict');

// funcsScene loads charUtils, whose singleton queries Mongo (LevelUtils.findLevelData) as soon as it is
// required. Tests have no DB connection, so stub the query BEFORE loading funcsScene.
const LevelUtils = require('../../utilities/levelUtils.js');
LevelUtils.findLevelData = async () => [];

const { assignExperience } = require('../../utilities/funcsScene.js');
const pcData = require('../../data/tests/scene_pc_Data.json');
const rpData = require('../../data/tests/scene_rp_Data.json');

const SKIP = -1;

/// Fixtures are shared through require's cache: always work on a copy
const copy = (value) => JSON.parse(JSON.stringify(value));

test('assignExperience: reproduces the mults recorded in scene_pc_Data (uses rp.days)', () => {
	const input = copy(pcData).map(({ xp, ...char }) => char);
	const result = assignExperience(input);
	assert.deepEqual(result.map(c => [c.name, c.xp]), pcData.map(c => [c.name, c.xp]));
});

test('assignExperience: falls back to daily.length when rp.days is missing (scene_rp_Data)', () => {
	// In fixture order: Pip (tupper name), Pipwren, Wren Yarrow, Captain Ulla,
	// Lady Mira Quinn Rowe, Vera Wick, Lark, Sela Tarn
	const mults = [0.7, 0.9, 0.6, 0.9, 0.9, 0, 0.6, 0.6];
	const expected = rpData.map((c, i) => [c.name, mults[i]]);
	const result = assignExperience(copy(rpData));
	assert.deepEqual(result.map(c => [c.name, c.xp]), expected);
});

test('assignExperience: keeps the level when the mult is positive', () => {
	const [char] = assignExperience([{ name: 'A', level: 20, rp: { length: 3862 }, daily: ['d1', 'd2'] }]);
	assert.equal(char.xp, 0.9);
	assert.equal(char.level, 20);
});

test('assignExperience: a zero mult sets the level to SKIP', () => {
	const [char] = assignExperience([{ name: 'A', level: 5, rp: { length: 112 }, daily: ['d1'] }]);
	assert.equal(char.xp, 0);
	assert.equal(char.level, SKIP);
});

test('assignExperience: NPC rpp flag becomes mult × 1000 RPP', () => {
	const [char] = assignExperience([{ name: 'N', level: 0, rpp: 1, rp: { length: 3331 }, daily: ['d1'] }]);
	assert.equal(char.xp, 0.9);
	assert.equal(char.rpp, 900);
});

test('assignExperience: NPC rpp flag is left as-is when the mult is zero', () => {
	const [char] = assignExperience([{ name: 'N', level: 0, rpp: 1, rp: { length: 112 }, daily: ['d1'] }]);
	assert.equal(char.xp, 0);
	assert.equal(char.rpp, 1);
	assert.equal(char.level, SKIP);
});

test('assignExperience: mutates and returns the same array', () => {
	const input = [{ name: 'A', level: 5, rp: { length: 1931 }, daily: ['d1'] }];
	assert.equal(assignExperience(input), input);
	assert.equal(input[0].xp, 0.6);
});
