/// Tests for the questions asked while closing a duel: who sees them, who may answer, and where the clicks go.
/// No Discord: the interaction is a stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const command = require('../../handlers/commands/cmd_EndDuel.js');
const DuelUtils = require('../../utilities/funcsDuel.js');
const Prompt = require('../../utilities/promptUtils.js');
const { ask } = require('../../utilities/awards/prompts.js');

const ALDER = '100000000000000001', CORIN = '100000000000000002', STAFF = '100000000000000003';
const QUESTION = '500000000000000001';

///
/// A command that has been run and deferred. `calls` collects everything sent through it, in order.
///   isPrivate     whether its reply is private
///   deleteFails   an error that removing the question throws
///
function makeInteraction({ isPrivate, deleteFails = null })
{
	const calls = [];
	return {
		calls,
		ephemeral: isPrivate,
		user: { id: STAFF },
		editReply: async (post) => { calls.push(['edit', post]); },
		followUp: async (post) => { calls.push(['ask', post]); return { id: QUESTION }; },
		deleteReply: async (id) =>
		{
			calls.push(['delete', id]);
			if (deleteFails)
				throw deleteFails;
		},
	};
}

// ── Asking ──────────────────────────────────────────────────────────────

/// After /duel everyone sees the question, both players are pinged (in DEV the ping is broken on purpose), and both may
/// answer. The reply is filled in before the question is sent, or Discord would merge the two.
test('a public command asks the players, and pings them', async () => {
	const interaction = makeInteraction({ isPrivate: false });
	const { users } = await ask(interaction, [ALDER, CORIN], { title: 'Q' });
	assert.deepEqual(users, [ALDER, CORIN]);

	const [[first], [second, post]] = interaction.calls;
	assert.deepEqual([first, second], ['edit', 'ask']);
	const ping = config.DEV ? '<-' : '<@';
	assert.equal(post.content, `${ping}${ALDER}> ${ping}${CORIN}>`);
	assert.ok(!('flags' in post));
});

/// From the message menu only the staff member who ran it sees the question. So only they are waited for, and nobody is pinged.
test('a private command asks only whoever ran it', async () => {
	const interaction = makeInteraction({ isPrivate: true });
	const { users } = await ask(interaction, [ALDER, CORIN], { title: 'Q' });
	assert.deepEqual(users, [STAFF]);

	const post = interaction.calls[1][1];
	assert.ok('flags' in post);
	assert.ok(!('content' in post));
});

/// A player who ran the command themselves is listed twice. They must be asked once, or the bot would wait for a third answer.
test('nobody is asked twice', async () => {
	const { users } = await ask(makeInteraction({ isPrivate: false }), [ALDER, CORIN, ALDER], { title: 'Q' });
	assert.deepEqual(users, [ALDER, CORIN]);
});

/// Buttons are added to the question, not to the command's reply, and removing it leaves the reply alone.
test('changing or removing the question leaves the reply alone', async () => {
	const interaction = makeInteraction({ isPrivate: true });
	const { message } = await ask(interaction, [ALDER], { title: 'Q' });
	await message.edit({ components: [] });
	await message.delete();
	assert.deepEqual(interaction.calls.slice(2), [['edit', { components: [], message: QUESTION }], ['delete', QUESTION]]);
});

/// Someone deleted the question by hand, for example. The duel must still close.
test('a question that can\'t be removed doesn\'t stop the duel', async (t) => {
	t.mock.method(console, 'error', () => {});	// The problem is logged
	const interaction = makeInteraction({ isPrivate: false, deleteFails: new Error('Unknown Message') });
	const { message } = await ask(interaction, [ALDER], { title: 'Q' });
	await message.delete();
});

// ── Public or private ───────────────────────────────────────────────────

///
/// Run /duel and say whether its reply was private.
///   dev       whether the bot runs in DEV
///   option    the "private" option: true, false, or null if it was left empty
///   message   the message it was run on, if it came from the message menu
///
async function isReplyPrivate(t, { dev, option = null, message = null })
{
	// Put the setting back afterwards: every test shares the config
	const before = config.DEV;
	config.DEV = dev;
	t.after(() => { config.DEV = before; });
	// The duel itself isn't part of this
	t.mock.method(DuelUtils, 'processDuel', async () => ({ embeds: [] }));

	let reply = null;
	await command.execute({ options: { getBoolean: () => option }, editReply: async () => {},
							deferReply: async (post) => { reply = post; } }, message);
	return 'flags' in reply;
}

/// In DEV the tester chooses, and an empty option means public, as live.
test('in DEV, the private option decides who sees /duel', async (t) => {
	assert.equal(await isReplyPrivate(t, { dev: true, option: true }), true);
	assert.equal(await isReplyPrivate(t, { dev: true, option: false }), false);
	assert.equal(await isReplyPrivate(t, { dev: true }), false);
});

/// The live bot's /duel is always public. The message menu is always private, whatever the option says.
test('live /duel is public, and the message menu is private', async (t) => {
	assert.equal(await isReplyPrivate(t, { dev: false, option: true }), false);
	assert.equal(await isReplyPrivate(t, { dev: false, message: {} }), true);
	assert.equal(await isReplyPrivate(t, { dev: true, option: false, message: {} }), true);
});

// ── Waiting for both players ────────────────────────────────────────────

/// After the first 👍 the button counts it, and the caller is told who it was so it can be shown. The question stays open
/// until the other player answers too.
test('the first player\'s 👍 is shown while the other is waited for', async () => {
	const edits = [], on = {};
	const message = {
		id: QUESTION,
		edit: async (post) => { edits.push(post); },
		// Keeps the code that handles clicks, so the test can click
		createMessageComponentCollector: ({ filter }) =>
			({ on: (event, run) => { on[event] = run; on.filter = filter; }, stop: () => on.end() }),
	};
	const buttons = [{ style: 3, label: 'Approve', custom_id: '👍' }, { style: 4, label: 'Decline', custom_id: '👎' }];
	const answer = Prompt.promptUserButton(null, message, [ALDER, CORIN], buttons, '👍', '👎', false, 1000,
										   (ids) => ({ shown: [...ids] }));
	// Let it add its buttons first
	await new Promise(setImmediate);

	const click = async (id) =>
	{
		const press = { user: { id }, member: { roles: { cache: new Map() } }, message, customId: '👍', deferUpdate: () => {} };
		if (on.filter(press))
			await on.collect(press);
	};
	await click(ALDER);
	assert.equal(edits.length, 2);
	assert.equal(edits[1].components[0].components[0].data.label, 'Approve x 1');
	assert.deepEqual(edits[1].shown, [ALDER]);

	// A second click by the same player doesn't count, so this is still the answer of both
	await click(ALDER);
	assert.equal(edits.length, 2);
	await click(CORIN);
	assert.equal((await answer).react, '👍');
});

// ── Clicks ──────────────────────────────────────────────────────────────

/// A click on 👍 also reaches /duel's own button code, which takes anything it doesn't know for a DM's approval. It must
/// ignore the answers to a question, and still pass on the DM's buttons.
test('answers to a question are never taken for a DM\'s approval', async (t) => {
	const approved = [];
	t.mock.method(DuelUtils, 'approveDuel', async (message, user, id) => { approved.push(id); });
	const click = (customId) => command.button({ customId, deferReply: async () => {}, deleteReply: async () => {} });

	await click('👍');
	await click('👎');
	assert.deepEqual(approved, []);

	await click('duel.approve');
	assert.deepEqual(approved, ['duel.approve']);
});
