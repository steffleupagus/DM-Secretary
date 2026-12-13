/// /duel tests (stage D1c): which flow the feature flag picks, and who handles a click. Both flows are stand-ins here.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the command picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const command = require('../../handlers/commands/cmd_EndDuel.js');
const Awards = require('../../utilities/awards/index.js');
const DuelUtils = require('../../utilities/funcsDuel.js');
const Mutex = require('../../utilities/mutexUtils.js');
const ChanUtils = require('../../utilities/channelUtils.js');
const Prompt = require('../../utilities/promptUtils.js');
const MsgUtils = require('../../utilities/messageUtils.js');

const USER = '100000000000000001', OTHER = '100000000000000002', START = '500000000000000001';

/// What the old flow passes on once a duel is with the DMs
const CLOSED = { id: START, link: 'https://example.com/old',
				 winner: { uid: USER, char: 'Alder', level: 5, xp: { xp: 450, cap: 500 } },
				 loser: { uid: OTHER, char: 'Corin Vale', level: 6, xp: { xp: 150, cap: 600 } } };

///
/// Set the flag and replace both flows. `calls` lists what ran, in order.
///   refused  the old flow's answer when it turns the duel down; otherwise the duel goes through
///   fails    stands in for an old flow that throws: called instead of closing the duel
/// Don't mock processDuel again in a test: Node undoes mocks oldest first, which would leave this one in place for later tests.
///
function setup(t, flag, { refused = null, fails = null } = {})
{
	// Restored afterwards, because the config is shared by every test in this file
	const before = config.FEATURES.AWARDS.DUEL;
	config.FEATURES.AWARDS.DUEL = flag;
	t.after(() => { config.FEATURES.AWARDS.DUEL = before; });

	const calls = [];
	t.mock.method(DuelUtils, 'processDuel', async (channel, user, message, onClosed) =>
	{
		calls.push('old');
		if (fails)
			return fails();
		if (refused)
			return refused;
		onClosed?.(CLOSED);
		return { embeds: [] };
	});
	const close = t.mock.method(Awards, 'close', async () => { calls.push('new'); });
	const shadow = t.mock.method(Awards, 'shadow', async () => { calls.push('shadow'); });
	const interaction = { user: { id: USER }, channel: { id: '1' }, client: {}, deferReply: async () => {},
						  editReply: async () => { calls.push('reply'); } };
	return { calls, close, shadow, interaction };
}

// ── The flag ────────────────────────────────────────────────────────────

test('off: only the old flow runs', async (t) => {
	const s = setup(t, 'off');
	await command.execute(s.interaction);
	assert.deepEqual(s.calls, ['old', 'reply']);
});

test('shadow: the old flow runs and answers first, then the comparison', async (t) => {
	const s = setup(t, 'shadow');
	await command.execute(s.interaction);
	assert.deepEqual(s.calls, ['old', 'reply', 'shadow']);
	const [type, options] = s.shadow.mock.calls[0].arguments;
	assert.equal(type, 'duel');
	assert.deepEqual(options.args, { startId: START, winner: { user: USER, char: 'Alder' } });
	assert.deepEqual(options.old, [{ user: USER, char: 'Alder', level: 5, xp: 450 }, { user: OTHER, char: 'Corin Vale', level: 6, xp: 150 }]);
	assert.deepEqual([options.mode, options.force], ['command', false]);
});

test('shadow: nothing to compare when the old flow turns the duel down', async (t) => {
	const s = setup(t, 'shadow', { refused: 'No duel found' });
	await command.execute(s.interaction);
	assert.deepEqual(s.calls, ['old', 'reply']);
});

test('on: only the pipeline runs; a message from the menu forces it', async (t) => {
	const s = setup(t, 'on');
	const message = { id: START };
	await command.execute(s.interaction);
	await command.execute(s.interaction, message);
	assert.deepEqual(s.calls, ['new', 'new']);
	const [slash, menu] = s.close.mock.calls.map(c => c.arguments[1]);
	assert.deepEqual([slash.force, slash.args.message], [false, null]);
	assert.deepEqual([menu.force, menu.args.message], [true, message]);
});

test('a misspelled flag counts as off', (t) => {
	setup(t, 'On');
	assert.equal(Awards.featureOf('duel'), 'off');
});

// ── Errors in the old flow ──────────────────────────────────────────────

test('a refusal reaches the user as it is', async (t) => {
	// Refusals are thrown by unlock, as processDuel does
	const s = setup(t, 'off', { fails: () => Mutex.unlock('1', 'No duel found') });
	await assert.rejects(command.execute(s.interaction), (err) => err === 'No duel found');
});

test('a fault says which duel it was and what failed inside the error', async (t) => {
	// The log is not under test: keep it out of the output
	t.mock.method(console, 'error', () => {});
	// Shaped like a builder's validation error: a vague message around the real one
	const vague = Object.assign(new Error('Received one or more errors'), { errors: [['value', new Error('Invalid string length')]] });
	const s = setup(t, 'shadow', { fails: () => { throw vague; } });
	await assert.rejects(command.execute(s.interaction, { id: START, url: 'https://example.com/duel' }), (err) =>
	{
		assert.match(err, /https:\/\/example\.com\/duel/);
		assert.match(err, /value: Invalid string length/);
		return true;
	});
	// Nothing was closed, so there is no reply and nothing to compare
	assert.deepEqual(s.calls, ['old']);
});

test('a crash releases the lock, but a second run does not release the first one\'s', async (t) => {
	// A mechanics channel (2) paired with an RP channel (1), with no initiative pinned
	const mech = { id: '2', messages: { fetchPinned: async () => new Map() } };
	const channels = { 1: { id: '1' }, 2: mech };
	mech.guild = { channels: { resolve: id => channels[id] } };
	t.mock.method(ChanUtils, 'getDuelChannelPair', () => ({ RP: '1', MECHANICS: '2' }));
	// The first step after locking crashes
	const read = t.mock.method(MsgUtils, 'getRoleplayData', async () => { throw new Error('Broken'); });
	t.after(() => Mutex.unlock(mech));

	await assert.rejects(DuelUtils.processDuel(mech, { id: USER }, null), /Broken/);
	assert.equal(Mutex.test(mech), false);

	// Somebody else is processing this duel: refused before any work, and their lock stays
	Mutex.lock(mech);
	await assert.rejects(DuelUtils.processDuel(mech, { id: USER }, null), err => err instanceof Mutex.MutexException);
	assert.equal(Mutex.test(mech), true);
	assert.equal(read.mock.callCount(), 1);
});

test('a duel without two known characters names the ones with no level', () => {
	const alder = { name: 'Alder', user: USER, level: 5, pc: true };
	const corin = { name: 'Corin Vale', user: OTHER };
	const wolf = { name: 'Wolf', user: 0 };

	// One known character: the other two are listed, with the player if there was a turn to learn it from
	const text = DuelUtils.describeMissingPCs({ characters: { alder, corin, wolf } });
	assert.match(text, new RegExp(`Corin Vale.*<@${OTHER}>`));
	assert.match(text, /Wolf.*player unknown/);
	assert.ok(!text.includes('Alder'));

	// Nothing read from the initiative post is a different problem
	assert.match(DuelUtils.describeMissingPCs({ characters: {} }), /No combatants found/);
	// Two known characters are enough, whatever else was in the fight
	assert.equal(DuelUtils.describeMissingPCs({ characters: { alder, corin: { ...corin, level: 6, pc: true }, wolf } }), null);
});

// ── The old flow's winner prompt ────────────────────────────────────────

test('winner prompt: a number picks a duelist, and every word it accepts cancels', async (t) => {
	let answer;
	t.mock.method(Prompt, 'promptUserInputOption', async () => answer);
	const channel = { send: async () => ({ delete: async () => {} }) };
	const ask = (text) => { answer = text; return DuelUtils.promptWinnerInput(channel, '', { setFooter: () => {} }, [USER]); };

	// Shown from 1, returned from 0
	assert.deepEqual([await ask('1'), await ask('2')], [0, 1]);
	// 's' and 'skip' used to be read as numbers, which crashed the command
	for (const word of ['c', 'cancel', 's', 'skip', 'Skip'])
		assert.equal(await ask(word), 'Command canceled.', word);
	// No answer in time
	assert.equal(await ask(null), 'Input Timeout. Command canceled.');
});

// ── Clicks ──────────────────────────────────────────────────────────────

/// A click on a message, with or without award.json
function makeClick(customId, hasAward)
{
	return { customId, user: { id: USER }, client: {}, message: { attachments: hasAward ? [{ name: 'award.json' }] : [] },
			 deferReply: async () => {}, deleteReply: async () => {} };
}

test('the message decides who handles a click, whatever the flag says', async (t) => {
	for (const flag of ['off', 'on'])
	{
		setup(t, flag);
		const old = t.mock.method(DuelUtils, 'approveDuel', async () => {});
		const pipeline = t.mock.method(Awards, 'handleComponent', async () => {});
		await command.button(makeClick('duel.approve', true));
		assert.deepEqual([old.mock.callCount(), pipeline.mock.callCount()], [0, 1], flag);
		await command.button(makeClick('duel.approve', false));
		assert.deepEqual([old.mock.callCount(), pipeline.mock.callCount()], [1, 1], flag);
	}
});

test('clicks on the pipeline\'s own questions are left alone', async (t) => {
	setup(t, 'on');
	const old = t.mock.method(DuelUtils, 'approveDuel', async () => {});
	// The confirmation's 👍: the old code took any unknown id for an approval
	await command.button(makeClick('👍', false));
	assert.equal(old.mock.callCount(), 0);
	// Select boxes have no handler at all, so the winner question is only answered once
	assert.equal(command.select, undefined);
});
