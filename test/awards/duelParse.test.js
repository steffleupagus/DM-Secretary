/// types/duel/parse.js tests (stage D1a): reading a duel out of Avrae's messages, and its transcript.
/// These pin what the parser did before it was moved out of funcsDuel.js, so the old flow keeps working the same.
/// No Discord connection: the messages come from data/tests/duelMessages.json and the channel is a stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');

// The same config parse.js picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const DuelUtils = require('../../utilities/funcsDuel.js');
const parse = require('../../utilities/awards/types/duel/parse.js');
const log = require('../../data/tests/duelMessages.json');

const ALDER = '100000000000000001', CORIN = '100000000000000002', BOT = '100000000000000009';

// ── Stand-ins ───────────────────────────────────────────────────────────

/// The link to a message in the sample channel
const urlOf = (id) => `https://discord.com/channels/${log.guild}/${log.channel}/${id}`;

/// A sample message with the parts of a discord.js message that the parser reads
function makeMessage({ id, author, content, embed })
{
	return {
		id, content, url: urlOf(id),
		author: { id: author === 'avrae' ? config.bots.avrae : author },
		channel: { id: log.channel, guild: { id: log.guild } },
		embeds: embed ? [embed] : [],
	};
}

/// The whole sample duel, oldest first
const makeMessages = () => log.messages.map(makeMessage);

/// The line the bot posts after a duel it has processed, which the searches stop at
const sceneBreak = () => makeMessage({ id: '500000000000000099', author: BOT, content: '``` ```' });

/// A channel whose messages.fetch works like Discord's: newest first, only messages before or after an id if one is given
function makeChannel(messages)
{
	return {
		id: log.channel, name: 'mechanics',
		messages: {
			async fetch({ limit, before, after })
			{
				const found = messages
					.filter(m => (!before || BigInt(m.id) < BigInt(before)) && (!after || BigInt(m.id) > BigInt(after)))
					.reverse().slice(0, limit);
				return new Collection(found.map(m => [m.id, m]));
			},
		},
	};
}

/// Events as [round, event, result], which is easier to compare than the full objects
const summarize = (events) => events.map(e => [e.round, e.event, e.result]);

/// What the sample duel's events should be
const EVENTS = [
	['0', 'Alder was added to combat ...', undefined],
	['1', 'Alder attacks with a Longsword!', 'Corin Vale: <30/47 HP> | Wolf: <3/11 HP>'],
	['1', 'Corin Vale casts Fire Bolt!', undefined],
	['2', 'Alder attacks with a Longsword!', 'Corin Vale: <0/47 HP>'],
	['2', 'Combat ended.', undefined],
];

// ── The initiative post ─────────────────────────────────────────────────

test('parseInitiative: reads rounds, names and HP from an ended initiative', () => {
	// Covers temp HP (Alder) and a member of a group (Wolf). Numbers stay strings, and nobody has a player yet
	assert.deepEqual(parse.parseInitiative(makeMessages()[0]), {
		guild: log.guild, channel: log.channel, rounds: '2', players: {}, events: [],
		characters: {
			'Alder':      { name: 'Alder',      hp: '47', user: 0 },
			'Corin Vale': { name: 'Corin Vale', hp: '0',  user: 0 },
			'Wolf':       { name: 'Wolf',       hp: '3',  user: 0 },
		},
	});
});

test('parseInitiative: quotes are dropped from names', () => {
	const [init] = makeMessages();
	init.content = init.content.replace('Corin Vale', 'Corin "Cory" Vale');
	assert.ok('Corin Cory Vale' in parse.parseInitiative(init).characters);
});

test('parseInitiative: null for anything but an ended initiative', () => {
	const [init, other] = makeMessages();
	// An ordinary message
	assert.equal(parse.parseInitiative(other), null);
	// Combat still running
	assert.equal(parse.parseInitiative({ ...init, content: init.content.replace('COMBAT ENDED', '') }), null);
	// Ended, but without a round to read
	assert.equal(parse.parseInitiative({ ...init, content: init.content.replace('(round 2)', '') }), null);
});

// ── The events ──────────────────────────────────────────────────────────

test('parseDuel: keeps the events of each round, up to the end of combat', () => {
	const duel = parse.parseDuel(makeMessages());
	// Left out: the roll call, the group line, the player's command, turn messages, the embed without a title, and anything after combat
	assert.deepEqual(summarize(duel.events), EVENTS);
	// Each event links to its own message, for the transcript's jump links
	assert.equal(duel.events[0].msg, urlOf('500000000000000003'));
	assert.equal(duel.events.at(-1).msg, urlOf('500000000000000013'));
});

test('parseDuel: turn messages say who plays each character', () => {
	const { characters } = parse.parseDuel(makeMessages());
	assert.equal(characters['Alder'].user, ALDER);
	assert.equal(characters['Corin Vale'].user, CORIN);
	// Wolf never had a turn of its own, so its player stays unknown
	assert.equal(characters['Wolf'].user, 0);
});

test('parseDuel: null when the first message is not an ended initiative', () => {
	assert.equal(parse.parseDuel(makeMessages().slice(1)), null);
});

// ── Finding the duel ────────────────────────────────────────────────────

test('getDuelData: finds the same duel from the channel, its initiative or a message within it', async () => {
	// The most recent duel, not processed yet
	const open = makeMessages();
	const latest = await parse.getDuelData(makeChannel(open));
	assert.equal(latest.startId, open[0].id);
	assert.equal(latest.start, open[0].url);
	assert.deepEqual(summarize(latest.events), EVENTS);

	// Picked by hand once processed: on the initiative post, then on a message in round 1
	const closed = [...makeMessages(), sceneBreak()];
	for (const picked of [closed[0], closed[6]])
		assert.deepEqual(await parse.getDuelData(makeChannel(closed), picked), latest);
});

test('getDuelData: null when the most recent duel was already processed', async () => {
	// The scene break is found before the initiative, which is what stops /duel from paying twice
	assert.equal(await parse.getDuelData(makeChannel([...makeMessages(), sceneBreak()])), null);
});

// ── The transcript ──────────────────────────────────────────────────────

test('generateTranscriptFromData: one field per round, with a link for each event', () => {
	const embeds = parse.generateTranscriptFromData(parse.parseDuel(makeMessages()));
	assert.equal(embeds.length, 1);
	const { title, fields } = embeds[0].toJSON();
	assert.equal(title, 'Duel Transcript');
	assert.deepEqual(fields.map(f => f.name), ['Round 0', 'Round 1', 'Round 2']);
	// An event with a result has it on a second line. Fields start with an empty line
	assert.equal(fields[2].value, [
		'',
		`[[jump](${urlOf('500000000000000012')})] \`Alder attacks with a Longsword!\``,
		' • *Corin Vale: <0/47 HP>*',
		`[[jump](${urlOf('500000000000000013')})] \`Combat ended.\``,
	].join('\n'));
});

test('generateTranscriptFromData: null without events', () => {
	assert.equal(parse.generateTranscriptFromData({ rounds: '2' }), null);
});

test('generateTranscript: the transcript of a duel, or an error embed when there is none', async () => {
	const messages = [...makeMessages(), sceneBreak()];
	const [found] = await parse.generateTranscript(makeChannel(messages), messages[0]);
	assert.equal(found.toJSON().title, 'Duel Transcript');
	// Nothing left to process, so no duel is found
	const [missing] = await parse.generateTranscript(makeChannel(messages));
	assert.equal(missing.toJSON().title, 'Error: No Duel Data Found');
});

test('funcsDuel uses the moved parser', () => {
	// The old flow still offers the transcript under its old name until it is deleted (stage D3a)
	assert.equal(DuelUtils.generateTranscript, parse.generateTranscript);
});
