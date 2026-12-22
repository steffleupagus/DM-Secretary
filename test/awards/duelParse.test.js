/// Tests for reading a duel out of Avrae's messages, and for its transcript. /duel and the award code both use this reader.
/// The messages are the made-up duel in data/tests: Alder beats Corin Vale in 2 rounds, with a wolf in the fight.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');

// The same config the reader picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const MsgUtils = require('../../utilities/messageUtils.js');
const Utils = require('../../utilities/utilFuncs.js');
const { getDuelData, parseInitiative, parseDuel, generateTranscriptFromData } = require('../../utilities/awards/types/duel/parse.js');
const { THUMB } = require('../../utilities/awards/constants.js');
const log = require('../../data/tests/duelMessages.json');

const ALDER = '100000000000000001', CORIN = '100000000000000002';

/// The link of one of the sample's messages, by its number in the sample (1 is the initiative post)
const urlOf = (number) => `https://example.com/${log.messages[number - 1].id}`;

/// The sample's messages with the parts of a Discord message that the reader uses, oldest first
function makeMessages()
{
	return log.messages.map(({ id, author, content, embed }, i) => ({
		id, content, url: urlOf(i + 1),
		author: { id: author === 'avrae' ? config.bots.avrae : author },
		channel: { id: log.channel, guild: { id: log.guild } },
		embeds: embed ? [embed] : [],
	}));
}

// ── The initiative post ─────────────────────────────────────────────────

/// Reads the rounds, names and HP, including someone with temporary HP (Alder) and a member of a group (Wolf). The numbers
/// stay text, and nobody has a player yet.
test('the initiative post gives the rounds, and everyone with their HP', () => {
	const { rounds, characters } = parseInitiative(makeMessages()[0]);
	assert.equal(rounds, '2');
	assert.deepEqual(characters, {
		'Alder': { name: 'Alder', hp: '47', maxHp: '55', user: 0 },
		'Corin Vale': { name: 'Corin Vale', hp: '0', maxHp: '47', user: 0 },
		'Wolf': { name: 'Wolf', hp: '3', maxHp: '11', user: 0 },
	});
});

/// An ordinary message, a combat that is still going, and an initiative without a round. None may be read as a duel.
test('anything but the initiative post of a finished combat is not a duel', () => {
	const [start, other] = makeMessages();
	assert.equal(parseInitiative(other), null);
	assert.equal(parseInitiative({ ...start, content: start.content.replace('COMBAT ENDED', '') }), null);
	assert.equal(parseInitiative({ ...start, content: start.content.replace('(round 2)', '') }), null);
	// The same for a list of messages that starts with something else
	assert.equal(parseDuel([other]), null);
});

// ── The messages after it ───────────────────────────────────────────────

/// Only what happened in the fight is kept, under the right round. Left out: the roll call, the group line, a player's command,
/// the turn messages, an embed without a title, and everything after the combat ended.
test('the events of each round are kept, up to the end of the combat', () => {
	const { events } = parseDuel(makeMessages());
	assert.deepEqual(events.map(e => [e.round, e.event, e.result]), [
		['0', 'Alder was added to combat ...', undefined],
		['1', 'Alder attacks with a Longsword!', 'Corin Vale: <30/47 HP> | Wolf: <3/11 HP>'],
		['1', 'Corin Vale casts Fire Bolt!', undefined],
		['2', 'Alder attacks with a Longsword!', 'Corin Vale: <0/47 HP>'],
		['2', 'Combat ended.', undefined],
	]);
	// Each event links to its own message
	assert.deepEqual(events.map(e => e.msg), [3, 7, 9, 12, 13].map(urlOf));
});

/// Avrae only names a player when their character's turn starts. The wolf never had one, so its player stays unknown.
test('the turn messages say who plays each character', () => {
	const { characters } = parseDuel(makeMessages());
	assert.deepEqual(Object.values(characters).map(c => [c.name, c.user]), [['Alder', ALDER], ['Corin Vale', CORIN], ['Wolf', 0]]);
});

// ── Finding the duel ────────────────────────────────────────────────────

/// The duel can be found three ways: as the most recent one, from its initiative post, and from another of its messages. Each
/// must search in its own direction, and all must give the same duel.
test('a duel is found from the channel, its initiative post or a message in it', async (t) => {
	const messages = makeMessages(), searched = [];
	// Stand-ins for the searches, which note that they were used
	for (const name of ['findLastBreak', 'findNextBreak', 'findFenceposts'])
		t.mock.method(MsgUtils, name, async () => { searched.push(name); return { messages }; });

	const latest = await getDuelData({});
	assert.deepEqual([latest.startId, latest.start], [messages[0].id, messages[0].url]);
	assert.deepEqual(await getDuelData({}, messages[0]), latest);
	assert.deepEqual(await getDuelData({}, messages[6]), latest);
	assert.deepEqual(searched, ['findLastBreak', 'findNextBreak', 'findFenceposts']);
});

/// Once a duel is closed, the newest thing in the channel is the bot's scene break. That must not be read as a duel, or the same
/// duel could be paid twice. Nothing found at all must give no duel either.
test('no duel is found after a scene break, or in an empty channel', async (t) => {
	const sceneBreak = { ...makeMessages()[0], content: '``` ```' };
	// One stand-in for both. Replacing a stand-in with another would leave the first one behind for the tests after this
	let found = null;
	t.mock.method(MsgUtils, 'findLastBreak', async () => found);
	assert.equal(await getDuelData({}), null);
	found = { messages: [sceneBreak] };
	assert.equal(await getDuelData({}), null);
});

/// Between 500 and 1000 messages long: the sample duel with 700 messages of chat in it. Uses the real search on a stand-in channel, which
/// gives at most 100 messages at a time, as Discord does. The duel must be found back from the newest message, and forward from its
/// initiative post, up to the end of its combat.
test('a duel of more than 500 messages is found', async (t) => {
	t.mock.method(console, 'log', () => {});	// The search logs each step
	t.mock.method(Utils, 'slowdown', async () => {});	// It also waits between requests
	const [start, ...rest] = makeMessages();
	const chat = Array.from({ length: 700 }, () => ({ ...rest[0], author: { id: ALDER }, content: 'Chat', embeds: [] }));
	// Numbered again from the oldest, because the search goes by id
	const messages = [start, ...chat, ...rest].map((message, i) => ({ ...message, id: String(1000 + i) }));
	const channel = { messages: { fetch: async ({ limit, before, after }) =>
	{
		// After an id Discord gives the messages right behind it, and otherwise the newest. Always newest first
		const found = messages.filter(m => (!before || Number(m.id) < Number(before)) && (!after || Number(m.id) > Number(after)));
		const page = after ? found.slice(0, limit) : found.slice(-limit);
		return new Collection(page.reverse().map(m => [m.id, m]));
	} } };

	for (const from of [null, messages[0]])
	{
		const duel = await getDuelData(channel, from);
		assert.equal(duel?.startId, messages[0].id);
		assert.equal(duel.events.at(-1).event, 'Combat ended.');
	}
});

// ── The transcript ──────────────────────────────────────────────────────

/// One page with the duel picture, a field for each round, and a link for each event. A result goes on a line below its event.
test('the transcript has a field for each round', () => {
	const pages = generateTranscriptFromData(parseDuel(makeMessages()));
	assert.equal(pages.length, 1);
	const { title, thumbnail, fields } = pages[0].toJSON();
	assert.deepEqual([title, thumbnail.url], ['Duel Transcript', THUMB.DUEL]);
	assert.deepEqual(fields.map(f => f.name), ['Round 0', 'Round 1', 'Round 2']);
	assert.deepEqual(fields[2].value.trim().split('\n'), [
		`[[jump](${urlOf(12)})] \`Alder attacks with a Longsword!\``,
		' • *Corin Vale: <0/47 HP>*',
		`[[jump](${urlOf(13)})] \`Combat ended.\``,
	]);
	// Without events there is nothing to show
	assert.equal(generateTranscriptFromData({ rounds: '2' }), null);
});
