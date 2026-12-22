/// Duel reader tests, on a made-up duel: level 5 Alder (47 HP left) beats level 6 Corin Vale (0 HP), with a wolf in the fight.
/// The reader that /duel uses (parse.js) runs for real. Discord and the level database are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');

// The same config the reader picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const LevelUtils = require('../../utilities/levelUtils.js');
const { readDuel } = require('../../utilities/awards/types/duel/read.js');
const { calculate } = require('../../utilities/awards/types/duel/calc.js');
const log = require('../../data/tests/duelMessages.json');

const ALDER = '100000000000000001', CORIN = '100000000000000002';
const START = log.messages[0].id;

/// The sample's messages with the parts of a Discord message that the reader uses, oldest first
function makeMessages()
{
	return log.messages.map(({ id, author, content, embed }) => ({
		id, content, url: `https://discord.com/channels/${log.guild}/${log.channel}/${id}`,
		author: { id: author === 'avrae' ? config.bots.avrae : author },
		channel: { id: log.channel, guild: { id: log.guild } },
		embeds: embed ? [embed] : [],
	}));
}

///
/// The duel's channel after the live bot has closed the duel, so with a scene break at the end.
///   hp       Corin Vale's remaining HP
///   levels   the level on record for each character; anyone else has none
///   owners   who plays each character
///
function setup(t, { hp = 0, levels = { 'Alder': 5, 'Corin Vale': 6 }, owners = { 'Alder': ALDER, 'Corin Vale': CORIN, 'Wolf': ALDER } } = {})
{
	t.mock.method(console, 'log', () => {});	// The message search logs each step
	t.mock.method(LevelUtils, 'getLevelData', async ({ name }) => levels[name] ? { user: owners[name], level: levels[name] } : null);

	const messages = makeMessages();
	messages[0].content = messages[0].content.replace('<0/47 HP>', `<${hp}/47 HP>`);
	messages.push({ ...messages.at(-1), id: '500000000000000099', content: '``` ```', embeds: [] });
	return {
		id: log.channel,
		messages: {
			// Like Discord: one message for an id, otherwise those before or after an id, newest first
			fetch: async (query) =>
			{
				if (typeof query === 'string')
					return messages.find(m => m.id === query);
				const { limit, before, after } = query;
				const found = messages.filter(m => (!before || BigInt(m.id) < BigInt(before)) && (!after || BigInt(m.id) > BigInt(after)))
					.reverse().slice(0, limit);
				return new Collection(found.map(m => [m.id, m]));
			},
		},
	};
}

/// Each character's name and result
const resultsOf = (award) => award.participants.map(p => [p.char, p.win]);

// ── A normal duel ───────────────────────────────────────────────────────

/// Reads the whole sample duel and checks everything that comes out: both characters with their player, level, HP and
/// result, the number of rounds, and the wolf left out. Then runs the duel maths on it, from messages to exp and gold.
test('a finished duel becomes an award', async (t) => {
	const award = await readDuel({ channel: setup(t), startId: START });
	assert.deepEqual(award.participants.map(p => [p.char, p.user, p.level, p.hp, p.maxHp, p.win]), [
		['Alder', ALDER, 5, 47, 55, true],
		['Corin Vale', CORIN, 6, 0, 47, false],
	]);
	// Wolf has no level on record, so it isn't a character
	assert.deepEqual(award.meta, { rounds: 2, leftOut: ['Wolf'] });
	assert.deepEqual(award.sources, [{ channel: log.channel, start: START }]);
	// RP isn't read, and that shows
	assert.equal(award.participants[0].rp, null);

	// The maths can use it as it is
	calculate(award);
	assert.deepEqual(award.participants.map(p => [p.reward.xp.calc, p.reward.gp.calc]), [[450, 16], [150, 6]]);
});

// ── Who won ─────────────────────────────────────────────────────────────

/// Corin Vale is at 0 HP, but the live bot is said to have picked them as the winner. The new code must go by the HP
/// and give it to Alder.
test('the HP decides who won, even if the live bot says otherwise', async (t) => {
	// Shadow mode is there to notice exactly this kind of difference
	const award = await readDuel({ channel: setup(t), startId: START, knownWinner: { user: CORIN, char: 'Corin Vale' } });
	assert.deepEqual(resultsOf(award), [['Alder', true], ['Corin Vale', false]]);
});

/// Corin Vale has 12 HP left, so the HP can't decide. The winner that the live bot used must win instead.
test('when both are standing, the known winner is used', async (t) => {
	const award = await readDuel({ channel: setup(t, { hp: 12 }), startId: START, knownWinner: { user: CORIN, char: 'Corin Vale' } });
	assert.deepEqual(resultsOf(award), [['Alder', false], ['Corin Vale', true]]);
});

/// Both are standing and there is no usable winner: none is given, or the name isn't in the duel. The result must stay
/// open for both, not be guessed.
test('without a known winner either, nobody has won', async (t) => {
	const channel = setup(t, { hp: 12 });
	// Nobody given, then someone who wasn't in the duel
	for (const knownWinner of [undefined, { user: CORIN, char: 'Someone' }])
		assert.deepEqual(resultsOf(await readDuel({ channel, startId: START, knownWinner })), [['Alder', null], ['Corin Vale', null]]);
});

// ── Refusals ────────────────────────────────────────────────────────────

/// Only a 1v1 between two players can be worked out. Tries a character with no level on record, a third character and
/// one player with both characters. Each must be refused, with a reason that says what is wrong.
test('refused unless there are exactly two characters with a player each', async (t) => {
	const cases = [
		// One was never set up: the reason names them
		[{ levels: { 'Alder': 5 } }, /No level on record: Corin Vale, Wolf/],
		// The wolf shares its name with a character
		[{ levels: { 'Alder': 5, 'Corin Vale': 6, 'Wolf': 3 } }, /Wolf \(3, /],
		// One player has both
		[{ owners: { 'Alder': ALDER, 'Corin Vale': ALDER } }, /2 different players/],
	];
	for (const [options, reason] of cases)
		await assert.rejects(readDuel({ channel: setup(t, options), startId: START }), { code: 'DUEL_PARTICIPANTS', message: reason });
});

/// Takes "COMBAT ENDED" out of the sample's first message, as if the fight were still going. It must be refused,
/// because there is no finished duel to read.
test('refused when the combat never ended', async (t) => {
	const channel = setup(t);
	const start = await channel.messages.fetch(START);
	start.content = start.content.replace('COMBAT ENDED', '');
	await assert.rejects(readDuel({ channel, startId: START }), { code: 'DUEL_NONE' });
});
