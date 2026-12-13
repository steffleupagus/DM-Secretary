/// Duel type tests (stages D1b, D1c): the maths against today's, whole pipeline runs on the sample duel, and shadow mode.
/// No Discord or database: the channels are stand-ins, and the RP and levels are made up below.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the pipeline picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const { TEXT } = require('../../utilities/awards/constants.js');
const { createLedger } = require('../../utilities/awards/ledger.js');
const { calcLines } = require('../../utilities/awards/details.js');
const { close } = require('../../utilities/awards/pipeline.js');
const record = require('../../utilities/awards/record.js');
const { compare, shadow } = require('../../utilities/awards/shadow.js');
const types = require('../../utilities/awards/types/index.js');
const duel = require('../../utilities/awards/types/duel/index.js');
const { calculate, steps, calcSummary } = require('../../utilities/awards/types/duel/calc.js');
const ChanUtils = require('../../utilities/channelUtils.js');
const LevelUtils = require('../../utilities/levelUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');
const Mutex = require('../../utilities/mutexUtils.js');
const { calculateExp } = require('../../utilities/funcsDuel.js');
const { memoryStore } = require('./helpers/ledgerHelpers.js');
const { log, makeMessages, sceneBreak, makeChannel } = require('./helpers/duelHelpers.js');

const ALDER = '100000000000000001', CORIN = '100000000000000002', OUTSIDER = '100000000000000003';
const RP_CHANNEL = '200000000000000001', RP_START = '500000000000000050';
const DM = config.DEV ? config.debug.dmPing : config.chan.dmPing;

// Registered under its own test name, to show that nothing depends on the name
types.register('duelTest', duel);
// The minimums are off in DEV, but these tests check them in either mode
config.FEATURES.RP_MINIMUM = true;

// ── The maths ───────────────────────────────────────────────────────────

/// A 1v1 award between two levels. The first one wins unless `wins` says otherwise.
function makeDuel(winLevel, lossLevel, wins = [true, false])
{
	const award = record.createAward({ type: 'duel' });
	award.participants = [winLevel, lossLevel].map((level, i) => record.createParticipant('duel',
		{ user: String(i + 1), char: `Char ${i + 1}`, level, team: i, win: wins[i], hp: { cur: i ? 0 : 10, max: 50 } }));
	return award;
}

test('calculate gives today\'s exp for every pair of levels', () => {
	for (let w = 3; w <= 20; w++)
		for (let l = 3; l <= 20; l++)
		{
			const award = makeDuel(w, l);
			calculate(award);
			// The same duel through the old code
			const old = calculateExp({ outcome: { winner: { uid: '1', char: 'W' }, loser: { uid: '2', char: 'L' } },
									   characters: { W: { level: w }, L: { level: l } } });
			assert.deepEqual(award.participants.map(p => p.reward.xp.calc), [old.characters.W.xp.xp, old.characters.L.xp.xp], `${w} beats ${l}`);
			assert.deepEqual(record.check(award), []);
		}
});

test('calculate adds gold, and the steps explain the amounts without being saved', () => {
	// Level 5 beats 6: the purse is 24, so 18 for the winner, who can't get more than 16
	const award = makeDuel(5, 6);
	calculate(award);
	const [winner, loser] = award.participants;
	assert.deepEqual([winner.reward.gp.calc, loser.reward.gp.calc], [16, 6]);
	const before = record.clone(award);
	const [won, lost] = steps(award);
	assert.deepEqual(won, { 'Exp': '600 × 75% = 450', 'Gold': '24 × 75% = 18, held to 16' });
	assert.deepEqual(lost, { 'Exp': '600 × 25% = 150', 'Gold': '24 × 25% = 6' });
	// Asking for the steps leaves the award as it was
	assert.deepEqual(award, before);
	// The pools those are shares of, from the loser's level
	assert.equal(calcSummary(award), 'Exp pool: `600` · Gold pool: `24`\n-# From the losing side: Char 2 (6)');
	// The view adds no mult to them, only how full the day is, in exp: 0.4 used before and 0.6 now
	winner.cap = { dayBefore: 0.4, dayCap: 1, appliedMult: 0.6, overflowMult: 0.3, ratio: 2 / 3 };
	winner.reward.rpp.overflow = 300;
	assert.deepEqual(calcLines(award, winner, { steps: won }), [
		'Exp: 600 × 75% = 450', 'Gold: 24 × 75% = 18, held to 16',
		'Daily cap: 500 / 500', 'Past the cap: 300 RPP', 'Every other reward × 67%',
	]);

	// A winner held to their own exp cap: the step says so
	const capped = makeDuel(5, 8);
	assert.equal(steps(capped)[0].Exp, '900 × 75% = 675, held to 500');
	// The one amount in today's table that isn't the share: shown as it is, not as a sum that is wrong
	assert.equal(steps(makeDuel(19, 19))[1].Exp, '4900 × 25% = 1225, but 1125 in the exp table');
});

test('calculate starts over each time, and gives nothing without a winner', () => {
	// What changing the outcome will do: the other side wins, then nobody
	const award = makeDuel(5, 6);
	calculate(award);
	const [first, second] = award.participants;
	[first.win, second.win] = [false, true];
	calculate(award);
	// The pool now comes from the level 5: 375 and 125
	assert.deepEqual([first.reward.xp.calc, second.reward.xp.calc], [125, 375]);
	[first.win, second.win] = [null, null];
	calculate(award);
	for (const p of award.participants)
		assert.deepEqual([p.mult, p.reward.xp.calc, p.reward.gp.calc], [0, 0, 0]);
	assert.deepEqual(steps(award), [{}, {}]);
	assert.equal(calcSummary(award), null);
});

test('calculate refuses anything but a 1v1 until teams exist', () => {
	const award = makeDuel(5, 6);
	award.participants.push(record.clone(award).participants[0]);
	assert.throws(() => calculate(award), TypeError);
});

// ── Stand-ins for a run ─────────────────────────────────────────────────

let nextId = 600000000000000000n;

/// Give a channel a send() that keeps what is sent, with its edits and whether it was deleted
function recording(channel)
{
	channel.sent = [];
	channel.send = async (payload) =>
	{
		const message = {
			id: String(nextId++), channelId: channel.id, payload, edits: [], deleted: false,
			edit: async (p) => { message.edits.push(p); return message; },
			delete: async () => { message.deleted = true; },
		};
		channel.sent.push(message);
		return message;
	};
	return channel;
}

///
/// Everything a run needs: the sample duel in its mechanics channel, the RP channel, and stand-ins for the database.
///   hp       Corin Vale's remaining HP (0 in the sample)
///   pinned   how many messages are pinned in the mechanics channel
///   levels   level on record by character; everyone else has none
///   rp       what getRoleplayData returns
///   closed   true = the old flow has already ended the duel with a scene break
///   choices  who selects what when asked for the winner: [[user, value], …]
///
function setup(t, { hp = 0, pinned = 0, levels = { 'Alder': 5, 'Corin Vale': 6 }, choices = [], closed = false,
					rp = { startId: RP_START, [ALDER]: { posts: 4, length: 2000 }, [CORIN]: { posts: 3, length: 900 } } } = {})
{
	const messages = [...makeMessages(), ...(closed ? [sceneBreak()] : [])];
	messages[0].content = messages[0].content.replace('<0/47 HP>', `<${hp}/47 HP>`);
	const mech = recording(makeChannel(messages)), rpChan = recording({ id: RP_CHANNEL });
	mech.messages.fetchPinned = async () => ({ size: pinned });
	mech.guild = { channels: { resolve: (id) => id === RP_CHANNEL ? rpChan : null } };

	// The channel pair, the RP and the levels normally come from the config, Discord and Mongo
	const owners = { 'Alder': ALDER, 'Corin Vale': CORIN, 'Wolf': ALDER };
	t.mock.method(ChanUtils, 'getDuelChannelPair', () => ({ RP: RP_CHANNEL, MECHANICS: mech.id }));
	t.mock.method(MsgUtils, 'getRoleplayData', async () => rp);
	t.mock.method(LevelUtils, 'getLevelData', async ({ name }) => levels[name] ? { user: owners[name], level: levels[name] } : null);

	const others = new Map([DM, config.debug.duel].map(id => [id, recording({ id })]));
	const client = { channels: { fetch: async (id) => others.get(id) } };
	const replies = [], questions = recording({ id: mech.id });
	// The first choice that passes the question's filter is the answer; with none left it times out
	const awaitMessageComponent = async ({ filter }) =>
	{
		for (const [user, value] of choices)
		{
			const choice = { values: [value], user: { id: user }, member: { roles: { cache: new Map() } }, deferUpdate: async () => {} };
			if (filter(choice))
				return choice;
		}
		throw new Error('time');
	};
	const interaction = { user: { id: ALDER }, channel: mech, client, editReply: async (p) => { replies.push(p); },
						  followUp: async (p) => Object.assign(await questions.send(p), { awaitMessageComponent }) };
	const store = memoryStore();
	const deps = { ledger: createLedger({ store }), mutex: new Mutex.constructor(), ask: async () => true };
	return { mech, rpChan, store, interaction, client, replies, questions, deps, dm: others.get(DM), debug: others.get(config.debug.duel) };
}

/// The award.json in a sent or edited payload
const savedAward = (payload) => record.parse(JSON.parse(payload.files[0].attachment.toString()));
/// The value of an embed field
const fieldOf = (embed, name) => embed.fields.find(f => f.name === name)?.value;
/// The codes of an award's issues
const codesOf = (award) => award.issues.map(i => i.code);

// ── A run that works ────────────────────────────────────────────────────

test('the sample duel becomes the expected award', async (t) => {
	const s = setup(t);
	const { ok, award } = await close('duelTest', { interaction: s.interaction }, s.deps);
	assert.equal(ok, true);

	// Winner first, with today's exp plus gold. Wolf has no level, so it isn't in the award.
	const rows = award.participants.map(p => [p.char, p.user, p.level, p.win, p.hp, p.reward.xp.calc, p.reward.gp.calc]);
	assert.deepEqual(rows, [
		['Alder', ALDER, 5, true, { cur: 47, max: 55 }, 450, 16],
		['Corin Vale', CORIN, 6, false, { cur: 0, max: 47 }, 150, 6],
	]);
	assert.deepEqual(award.participants[1].rp, { posts: 3, length: 900, days: 0 });
	// The only thing to mention is the wolf: no warnings
	assert.deepEqual(award.issues, [{ code: 'DUEL.INVALID_CHARS', data: { names: ['Wolf'] } }]);
	assert.equal(award.closure.involved, true);
	assert.deepEqual(award.meta, { rounds: 2, rpStart: RP_START });
	// Nobody had to be asked for the winner, and everything is unlocked
	assert.ok(!s.questions.sent.some(m => m.payload.embeds?.[0].description === TEXT.INSTRUCT.WINNER));
	assert.equal(s.deps.mutex.test(s.mech.id), false);

	// The DM post
	const [post] = s.dm.sent;
	const [embed] = post.payload.embeds;
	assert.ok(embed.title.includes('(1 v 1)'));
	assert.deepEqual(embed.fields.filter(f => /Win|Loss/.test(f.name)).map(f => f.name), ['👑 Win: Alder (5)', '💀 Loss: Corin Vale (6)']);
	// Each side's part of the reward pool follows the projected amounts
	assert.match(fieldOf(embed, '👑 Win: Alder (5)'), /^Projected \(75%\): .*`450`.*`16` gold$/m);
	assert.match(fieldOf(embed, '💀 Loss: Corin Vale (6)'), /^Projected \(25%\): .*`150`.*`6` gold$/m);
});

test('after posting, both channels get the summary and a scene break', async (t) => {
	const s = setup(t);
	await close('duelTest', { interaction: s.interaction }, s.deps);
	// Mechanics: the summary, the transcript, then the break that stops the duel from being found again
	const [summary, transcript, end] = s.mech.sent;
	assert.equal(s.mech.sent.length, 3);
	assert.equal(transcript.payload.embeds[0].toJSON().title, 'Duel Transcript');
	assert.ok(MsgUtils.isSceneBreak(end.payload.content));
	// RP: the same summary, then a break with the button for the next duel
	const [rpSummary, next] = s.rpChan.sent;
	assert.deepEqual(rpSummary.payload, summary.payload);
	assert.ok(MsgUtils.isSceneBreak(next.payload.content));
	assert.equal(next.payload.components[0].toJSON().components[0].custom_id, 'duel.startDuel');

	// The final save knows all of these, and the DM post now links to the transcript
	const [edit] = s.dm.sent[0].edits;
	const saved = savedAward(edit);
	assert.deepEqual(saved.messages.player, [{ channel: s.mech.id, id: summary.id }, { channel: RP_CHANNEL, id: rpSummary.id }]);
	assert.deepEqual(saved.sources, [{ channel: log.channel, start: '500000000000000001', end: null, roleplay: RP_CHANNEL,
									   transcript: transcript.id, truncated: false }]);
	// One field has every link: the mechanics channel with the transcript, then the RP channel
	const [mechLine, rpLine, ...rest] = fieldOf(edit.embeds[0], 'Channels').split('\n');
	assert.ok(mechLine.includes(s.mech.id) && mechLine.includes(transcript.id));
	assert.ok(rpLine.includes(`${RP_CHANNEL}/${RP_START}`));
	assert.deepEqual(rest, []);
});

test('if the transcript fails, the scene break is still posted', async (t) => {
	// The failure is reported, which logs it
	t.mock.method(console, 'error', () => {});
	const s = setup(t);
	const send = s.mech.send;
	s.mech.send = async (payload) =>
	{
		// Only the transcript is an EmbedBuilder; the summary is a plain object
		if (payload.embeds?.[0].toJSON)
			throw new Error('Too large');
		return send(payload);
	};
	const { ok, trace } = await close('duelTest', { interaction: s.interaction }, s.deps);
	// The award was already posted, so it stands
	assert.equal(ok, true);
	assert.equal(trace.at(-1).note, 'failed: UNKNOWN');
	assert.ok(s.debug.sent[0].payload.embeds[0].description.includes('Too large'));
	// Without the break the same duel could be processed again
	assert.ok(MsgUtils.isSceneBreak(s.mech.sent.at(-1).payload.content));
	assert.equal(s.rpChan.sent.length, 2);
});

// ── Refusals ────────────────────────────────────────────────────────────

/// [what is wrong, setup options, error code, text the player must see]
const REFUSALS = [
	['the initiative is still pinned', { pinned: 1 }, 'DUEL_ACTIVE', '!i end'],
	['there is no roleplay', { rp: null }, 'DUEL_NO_RP', 'No roleplay'],
	['a player wrote too little', { rp: { [ALDER]: { posts: 4, length: 2000 }, [CORIN]: { posts: 1, length: 80 } } },
		'RP_INSUFFICIENT', `<@${CORIN}>: ||*80 characters, 1 post(s)*||`],
	['a character was never set up', { levels: { 'Alder': 5 } }, 'DUEL_PARTICIPANTS', 'Corin Vale / Wolf'],
	['a third character has a level', { levels: { 'Alder': 5, 'Corin Vale': 6, 'Wolf': 3 } }, 'DUEL_PARTICIPANTS', `Wolf (3, <@${ALDER}>)`],
];

for (const [label, options, code, text] of REFUSALS)
{
	test(`refused when ${label}`, async (t) => {
		const s = setup(t, options);
		const { ok, error } = await close('duelTest', { interaction: s.interaction }, s.deps);
		assert.equal(ok, false);
		assert.equal(error.code, code);
		// The player is told why. It isn't a fault, so nothing goes to the debug channel.
		assert.ok(s.replies.at(-1).content.includes(text), s.replies.at(-1).content);
		assert.deepEqual([s.dm, s.debug, s.mech, s.rpChan].map(c => c.sent.length), [0, 0, 0, 0]);
		assert.equal(s.deps.mutex.test(s.mech.id), false);
	});
}

test('refused outside a mechanics channel', async (t) => {
	// Not a duel channel at all
	const s = setup(t);
	t.mock.method(ChanUtils, 'getDuelChannelPair', () => null);
	assert.equal((await close('duelTest', { interaction: s.interaction }, s.deps)).error.code, 'WRONG_CHANNEL');
	// The RP channel of the pair
	t.mock.method(ChanUtils, 'getDuelChannelPair', () => ({ RP: s.mech.id, MECHANICS: '1' }));
	assert.equal((await close('duelTest', { interaction: s.interaction }, s.deps)).error.code, 'DUEL_RP_CHANNEL');
});

test('a forced close turns those problems into warnings', async (t) => {
	const s = setup(t, { pinned: 1, rp: null });
	const { ok, award } = await close('duelTest', { interaction: s.interaction, force: true }, s.deps);
	assert.equal(ok, true);
	for (const code of ['CLOSE.FORCED', 'SOURCE.ACTIVE_INIT', 'RP.INSUFFICIENT'])
		assert.ok(codesOf(award).includes(code), code);
	// Both players are short of RP. The rewards are still worked out: a DM decides.
	assert.equal(codesOf(award).filter(c => c === 'RP.INSUFFICIENT').length, 2);
	assert.equal(award.participants[0].reward.xp.calc, 450);
});

// ── Who won ─────────────────────────────────────────────────────────────

test('when both are standing, the players are asked who won', async (t) => {
	// Someone else answers first, which doesn't count. Then Corin's player picks Corin (the second option).
	const s = setup(t, { hp: 12, choices: [[OUTSIDER, '0'], [CORIN, '1']] });
	const { ok, award } = await close('duelTest', { interaction: s.interaction }, s.deps);
	assert.equal(ok, true);
	// The pool comes from the loser, level 5: 375 and 125
	assert.deepEqual(award.participants.map(p => [p.char, p.win, p.reward.xp.calc]), [['Corin Vale', true, 375], ['Alder', false, 125]]);
	// DMs are told that a player chose, and who
	assert.deepEqual(award.issues.find(i => i.code === 'DUEL.INVALID_OUTCOME').data, { user: CORIN });
	// The question offered both with the HP they had left, and is gone afterwards
	const question = s.questions.sent.find(m => m.payload.embeds?.[0].description === TEXT.INSTRUCT.WINNER);
	const [select] = question.payload.components[0].toJSON().components;
	assert.deepEqual(select.options.map(o => [o.label, o.description]),
					 [['Alder (5)', '47 / 55 HP left'], ['Corin Vale (6)', '12 / 47 HP left'], ['Cancel', undefined]]);
	// One winner only, until there are teams
	assert.equal(select.max_values, 1);
	assert.equal(question.deleted, true);
});

test('cancelling that question, or not answering it, stops the close', async (t) => {
	for (const choices of [[[ALDER, 'cancel']], []])
	{
		const s = setup(t, { hp: 12, choices });
		const { error } = await close('duelTest', { interaction: s.interaction }, s.deps);
		assert.equal(error.code, 'CANCELED');
		assert.equal(s.dm.sent.length, 0);
		assert.ok(s.questions.sent.every(m => m.deleted));
	}
});

test('an automatic close leaves the winner to the DMs and can\'t be approved yet', async (t) => {
	const s = setup(t, { hp: 12 });
	const { ok, award } = await close('duelTest', { channel: s.mech, client: s.client }, s.deps);
	assert.equal(ok, true);
	assert.ok(codesOf(award).includes('DUEL.OUTCOME_UNRESOLVED'));
	assert.ok(award.participants.every(p => p.win === null && p.reward.xp.calc === 0));
	// Nobody was asked anything
	assert.equal(s.questions.sent.length, 0);
	const approve = s.dm.sent[0].payload.components[0].components[0];
	assert.deepEqual([approve.label, approve.disabled], ['Approve', true]);
});

test('nothing in a duel can be moved to another character', () => {
	assert.equal(duel.reassignable({ level: 20 }), false);
});

// ── Shadow mode ─────────────────────────────────────────────────────────

/// What the old flow would have got for the sample duel
const OLD = [{ user: ALDER, char: 'Alder', level: 5, xp: 450 }, { user: CORIN, char: 'Corin Vale', level: 6, xp: 150 }];

/// Run shadow mode as /duel does once the old flow is done, with Alder as the winner unless told otherwise
function runShadow(s, { old = OLD, winner = { user: ALDER, char: 'Alder' } } = {})
{
	return shadow('duelTest', { channel: s.mech, client: s.client, by: ALDER, mode: 'command', old,
								args: { startId: log.messages[0].id, winner }, link: 'https://example.com/old' }, { ledger: s.deps.ledger });
}

test('shadow: the same result is reported as no differences, and nothing else happens', async (t) => {
	const s = setup(t, { closed: true });
	// Someone already started closing the next duel: shadow mode must neither be stopped by that lock nor release it
	Mutex.lock(s.mech.id);
	assert.equal(await runShadow(s), true);
	assert.equal(Mutex.test(s.mech.id), true);
	Mutex.unlock(s.mech.id);

	// One post in the debug channel, without data because there is nothing to look into
	assert.equal(s.debug.sent.length, 1);
	const { embeds: [embed], files } = s.debug.sent[0].payload;
	assert.ok(embed.title.includes('no differences'));
	assert.deepEqual(files, []);
	// Gold and the result after the daily cap are there to read
	assert.ok(embed.fields[0].value.includes('Gold: `16`') && embed.fields[0].value.includes('`450` xp · `0` RPP'));
	// No DM post, nothing in the duel's channels, no questions, and nothing in the ledger
	assert.deepEqual([s.dm, s.mech, s.rpChan, s.questions].map(c => c.sent.length), [0, 0, 0, 0]);
	assert.deepEqual(await s.store.all(), []);
});

test('shadow: a different amount is marked, with the data attached', async (t) => {
	const s = setup(t, { closed: true });
	assert.equal(await runShadow(s, { old: [{ ...OLD[0], xp: 500 }, OLD[1]] }), false);
	const { payload } = s.debug.sent[0];
	const [alder, corin] = payload.embeds[0].fields;
	assert.ok(alder.name.startsWith(config.emoji.warn) && alder.value.includes('`500` old · `450` new'));
	assert.ok(corin.name.startsWith(config.emoji.yes));
	assert.equal(savedAward(payload).participants.length, 2);
});

test('shadow: uses the winner the old flow settled on, without asking', async (t) => {
	// Both are standing, and the players picked Corin
	const s = setup(t, { closed: true, hp: 12 });
	const old = [{ ...OLD[1], xp: 375 }, { ...OLD[0], xp: 125 }];
	assert.equal(await runShadow(s, { old, winner: { user: CORIN, char: 'Corin Vale' } }), true);
	assert.equal(s.questions.sent.length, 0);
});

test('shadow: a duel the pipeline would refuse is a difference', async (t) => {
	const s = setup(t, { closed: true, levels: { 'Alder': 5, 'Corin Vale': 6, 'Wolf': 3 } });
	assert.equal(await runShadow(s), false);
	assert.ok(s.debug.sent[0].payload.embeds[0].fields[0].name.includes('DUEL_PARTICIPANTS'));
});

test('shadow: a fault never reaches the old flow', async (t) => {
	t.mock.method(console, 'error', () => {});
	// Reading the duel fails: reported once, as an error
	const s = setup(t, { closed: true });
	s.mech.messages.fetch = async () => { throw new Error('Missing Access'); };
	assert.equal(await runShadow(s), null);
	assert.equal(s.debug.sent.length, 1);
	assert.ok(s.debug.sent[0].payload.embeds[0].description.includes('Missing Access'));
	// Even the debug channel is gone
	const gone = setup(t, { closed: true });
	gone.client.channels.fetch = async () => { throw new Error('Unknown Channel'); };
	assert.equal(await runShadow(gone), null);
});

test('compare: levels, and characters only one side has, count as differences', () => {
	const award = makeDuel(5, 6);
	calculate(award);
	const old = award.participants.map(p => ({ user: p.user, char: p.char, level: p.level, xp: p.reward.xp.calc }));
	assert.equal(compare(old, award).same, true);
	// Another level, even with the same exp
	assert.equal(compare([{ ...old[0], level: 4 }, old[1]], award).same, false);
	// The old flow had someone else instead of the second character: each is listed once
	const { same, fields } = compare([old[0], { ...old[1], char: 'Someone' }], award);
	assert.equal(same, false);
	assert.deepEqual(fields.map(f => f.name.slice(config.emoji.warn.length).trim()).slice(1), ['Someone (6)', 'Char 2 (6)']);
});
