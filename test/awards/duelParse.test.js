/// Tests for reading a duel out of Avrae's messages, and for its transcript. /duel and the award code both use this reader.
/// The messages are the made-up duel in data/tests: Alder beats Corin Vale in 2 rounds, with a wolf in the fight.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');

// The same config the reader picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const ChanUtils = require('../../utilities/channelUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const Utils = require('../../utilities/utilFuncs.js');
const { getDuelData, isInitiative, isActiveInitiative, parseInitiative, parseDuel, generateTranscriptFromData } = require('../../utilities/awards/types/duel/parse.js');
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
		'Wolf': { name: 'Wolf', hp: '3', maxHp: '11', user: 0, group: 'Pack' },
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

/// The sample with other text in its initiative post, and more messages by Avrae right after that post
/// @post: Changes the post's text
function makeGroupDuel(post, contents)
{
	const [start, ...rest] = makeMessages();
	return [{ ...start, content: post(start.content) }, ...contents.map(content => ({ ...start, content })), ...rest];
}

/// On a group's turn Avrae names the group and its player, not its members. Everyone in it is then theirs, except Corin Vale, who has a turn of his own too.
/// Alder comes right after another group, and isn't in it
test('a group\'s turn says who plays its members', () => {
	const post = (text) => text.replace(/  8: Corin Vale.*\n/, '').replace('===\n', '===\n# 18: Scouts\n     - "Old" Crow <1/1 HP>\n')
		.replace('     - Wolf', '     - Corin Vale <0/47 HP>\n     - Wolf');
	const { characters } = parseDuel(makeGroupDuel(post, [`**Initiative 5 (round 1)**: Pack (<@${ALDER}>)`]));
	assert.deepEqual(Object.values(characters).map(c => [c.name, c.group, c.user]),
		[['Old Crow', 'Scouts', 0], ['Alder', undefined, ALDER], ['Corin Vale', 'Pack', CORIN], ['Wolf', 'Pack', ALDER]]);
});

/// With several players in the group it isn't clear who plays whom, but the round still counts for the events after it
test('a group\'s turn with several players only says the round', () => {
	const messages = makeGroupDuel(text => text, [`**Initiative 5 (round 2)**: Pack (<@${ALDER}>, <@${CORIN}>)`, 'Something happened']);
	const { characters, events } = parseDuel(messages);
	assert.equal(characters.Wolf.user, 0);
	assert.deepEqual([events[0].round, events[0].event], ['2', 'Something happened']);
});

/// Several group lines right after each other. None may end up in the transcript
test('every group line is left out of the events', () => {
	const line = 'Wolf was added to combat with initiative 5 as part of group Pack.';
	const { events } = parseDuel(makeGroupDuel(text => text, [line, line, line, 'Wolf was added to group Pack.', line]));
	assert.deepEqual(events, parseDuel(makeMessages()).events);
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

/// A stand-in channel for the real search. It gives at most 100 messages at a time, as Discord does
/// @messages: Oldest first. They are numbered again, because the search goes by id
/// → { channel, messages }, with the numbered messages
function makeChannel(t, unnumbered)
{
	t.mock.method(console, 'log', () => {});	// The search logs each step
	t.mock.method(Utils, 'slowdown', async () => {});	// It also waits between requests
	const messages = unnumbered.map((message, i) => ({ ...message, id: String(1000 + i) }));
	const channel = { messages: { fetch: async ({ limit, before, after }) =>
	{
		// After an id Discord gives the messages right behind it, and otherwise the newest. Always newest first
		const found = messages.filter(m => (!before || Number(m.id) < Number(before)) && (!after || Number(m.id) > Number(after)));
		const page = after ? found.slice(0, limit) : found.slice(-limit);
		return new Collection(page.reverse().map(m => [m.id, m]));
	} } };
	return { channel, messages };
}

/// A number of chat messages
const makeChat = (count) => Array.from({ length: count }, () => ({ ...makeMessages()[1], author: { id: ALDER }, content: 'Chat', embeds: [] }));

/// Between 500 and 1000 messages long: the sample duel with 700 messages of chat in it. The duel must be found back from the newest message, and forward from its
/// initiative post, up to the end of its combat.
test('a duel of more than 500 messages is found', async (t) => {
	const [start, ...rest] = makeMessages();
	const { channel, messages } = makeChannel(t, [start, ...makeChat(700), ...rest]);

	for (const from of [null, messages[0]])
	{
		const duel = await getDuelData(channel, from);
		assert.equal(duel?.startId, messages[0].id);
		assert.equal(duel.events.at(-1).event, 'Combat ended.');
		assert.equal(duel.truncated, false);
	}
});

/// From the message menu, the break after a duel is found from its initiative post, from another of its messages, and from the break itself. The most
/// recent duel has none, also if a new one has started below it
test('the scene break after a duel is found', async (t) => {
	const duel = makeMessages(), sceneBreak = { ...duel[1], content: '``` ```', embeds: [] };
	const active = { ...duel[0], content: '```md\nThe arena: 9 (round 1)\n===\n```' };
	assert.deepEqual([isInitiative(active), isActiveInitiative(active), isInitiative(duel[0]), isActiveInitiative(duel[0]), isInitiative(duel[5])], [true, true, true, false, false]);
	const closed = makeChannel(t, [...duel, sceneBreak, active]), end = duel.length;
	for (const from of [0, 5, end])
		assert.equal((await getDuelData(closed.channel, closed.messages[from])).nextBreak, closed.messages[end]);
	const open = makeChannel(t, [...duel, active]);
	for (const from of [0, 5])
		assert.equal((await getDuelData(open.channel, open.messages[from])).nextBreak, null);
	assert.equal((await getDuelData(open.channel)).nextBreak, null);
});

/// An older duel is followed by one whose post was never marked as ended, with a copy of the initiative in it. Each is found from its own messages.
/// Without Avrae's last message the second one is still going on, and isn't found at all: not even as the older one
test('a duel whose post isn\'t marked as ended is found by its messages', async (t) => {
	const older = makeMessages(), [start, ...rest] = makeMessages();
	const unmarked = { ...start, content: start.content.replace('```-----COMBAT ENDED-----```', '') };
	const newer = [unmarked, rest[0], unmarked, ...rest];
	const { channel, messages } = makeChannel(t, [...older, ...newer]);
	const find = async (from) => { const duel = await getDuelData(channel, messages[from]); return [duel?.startId, duel?.isUnmarked, duel?.events.at(-1).event]; };
	for (const from of [0, 4, older.length - 1])
		assert.deepEqual(await find(from), [messages[0].id, false, 'Combat ended.']);
	for (const from of [older.length, older.length + 2, older.length + 6, messages.length - 1])
		assert.deepEqual(await find(from), [messages[older.length].id, true, 'Combat ended.']);

	const running = makeChannel(t, [...older, ...newer.slice(0, newer.findIndex(m => m.content === 'Combat ended.'))]);
	assert.equal(await getDuelData(running.channel, running.messages.at(-1)), null);
});

/// Avrae's !br cuts off the roleplay before it: when reading the latest, and when reading what was there at the time of a message after it
test('Avrae\'s scene break cuts off the roleplay before it', async (t) => {
	t.mock.method(ChanUtils, 'isRoleplayChannel', ({ id }) => id !== 'mech');
	const post = { author: { id: ALDER, username: 'Alder' }, createdAt: new Date(), content: 'Alder looks around the arena, and slowly draws the sword.', embeds: [],
				   channel: { id: 'rp' }, url: 'https://example.com/rp' };
	const br = { ...post, author: { id: config.bots.avrae, bot: true }, content: '```\n\u200B\n```' };
	const { channel } = makeChannel(t, [post, post, br, post, br]);	// Numbered from 1000
	const rpChan = { ...channel, guild: { members: { fetch: async () => {} } } };
	assert.equal(await MsgUtils.getRoleplayData(rpChan), null);
	const atThatTime = await MsgUtils.getRoleplayData(rpChan, { ...br, id: '1003.5', channel: { id: 'mech', isThread: () => false } });
	assert.equal(atThatTime[ALDER].posts, 1);
});

/// Read from its initiative post, a duel with more than 1000 messages is only read in part, and says so. Chat after its end doesn't count
test('a duel that is too long to read says so', async (t) => {
	const [start, ...rest] = makeMessages();
	for (const [list, expected] of [[[start, ...makeChat(1100), ...rest], true], [[start, ...rest, ...makeChat(1100)], false]])
	{
		const { channel, messages } = makeChannel(t, list);
		const duel = await getDuelData(channel, messages[0]);
		assert.equal(duel.truncated, expected);
	}
});

/// The roleplay is read back to the last scene break, 500 messages at most. Without a break by then it says so. A channel that simply has no
/// more messages was read whole
test('roleplay that is too long to read says so', async (t) => {
	t.mock.method(ChanUtils, 'isRoleplayChannel', () => true);
	const post = { author: { id: ALDER, username: 'Alder' }, createdAt: new Date(), content: 'Alder looks around the arena, and slowly draws the sword.', embeds: [],
				   channel: { id: log.channel }, url: 'https://example.com/rp' };
	const sceneBreak = { ...post, content: '``` ```' };
	const list = (count) => Array.from({ length: count }, () => post);
	for (const [messages, posts, expected] of [[list(600), 500, true], [[...list(200), sceneBreak, ...list(400)], 400, false], [list(300), 300, false]])
	{
		const roleplay = await MsgUtils.getRoleplayData({ ...makeChannel(t, messages).channel, guild: { members: { fetch: async () => {} } } });
		assert.deepEqual([roleplay[ALDER].posts, roleplay.truncated], [posts, expected]);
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
