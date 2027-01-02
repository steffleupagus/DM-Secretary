/// Tests for the questions asked while closing a duel: who sees them, who may answer, and where the clicks go.
/// No Discord: the interaction is a stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const command = require('../../handlers/commands/cmd_EndDuel.js');
const DuelUtils = require('../../utilities/funcsDuel.js');
const Prompt = require('../../utilities/promptUtils.js');
const { postQuestion, askWinner, askDuelPlayer, askCloseType, askAbort } = require('../../utilities/awards/closingPrompts.js');

const ALDER = '100000000000000001', CORIN = '100000000000000002', STAFF = '100000000000000003';
/// Someone who isn't in the duel
const OUTSIDER = '100000000000000009';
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

// ── How to close it ─────────────────────────────────────────────────────

/// On live, a scene has no Send Approval, because closing one officially from the message menu already posts nothing in its channel. DEV has it, for
/// testing. No answer comes here, so nothing is chosen
test('the last question for a scene has Cancel, and only DEV has Send Approval', async () => {
	const interaction = makeInteraction({ isPrivate: true });
	assert.equal(await askCloseType(interaction, 'scene'), null);
	const { components: [row] } = interaction.calls.find(([kind]) => kind === 'ask')[1];
	assert.deepEqual(row.components.map(({ data }) => data.label),
		['Close Officially', ...(config.DEV ? ['Send Approval'] : []), 'Close as Test', 'Cancel']);
});

// ── Asking ──────────────────────────────────────────────────────────────

/// After /duel everyone sees the question, both players are pinged (in DEV the ping is broken on purpose), and both may
/// answer. The reply is filled in before the question is sent, or Discord would merge the two.
test('a public command asks the players, and pings them', async () => {
	const interaction = makeInteraction({ isPrivate: false });
	const { users } = await postQuestion(interaction, [ALDER, CORIN], { title: 'Q' });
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
	const { users } = await postQuestion(interaction, [ALDER, CORIN], { title: 'Q' });
	assert.deepEqual(users, [STAFF]);

	const post = interaction.calls[1][1];
	assert.ok('flags' in post);
	assert.ok(!('content' in post));
});

/// A player who ran the command themselves is listed twice. They must be asked once, or the bot would wait for a third answer.
test('nobody is asked twice', async () => {
	const { users } = await postQuestion(makeInteraction({ isPrivate: false }), [ALDER, CORIN, ALDER], { title: 'Q' });
	assert.deepEqual(users, [ALDER, CORIN]);
});

/// Buttons are added to the question, not to the command's reply, and removing it leaves the reply alone.
test('changing or removing the question leaves the reply alone', async () => {
	const interaction = makeInteraction({ isPrivate: true });
	const { message } = await postQuestion(interaction, [ALDER], { title: 'Q' });
	await message.edit({ components: [] });
	await message.delete();
	assert.deepEqual(interaction.calls.slice(2), [['edit', { components: [], message: QUESTION }], ['delete', QUESTION]]);
});

/// Someone deleted the question by hand, for example. The duel must still close.
test('a question that can\'t be removed doesn\'t stop the duel', async (t) => {
	t.mock.method(console, 'error', () => {});	// The problem is logged
	const interaction = makeInteraction({ isPrivate: false, deleteFails: new Error('Unknown Message') });
	const { message } = await postQuestion(interaction, [ALDER], { title: 'Q' });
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

// ── Picking the winner, or aborting ─────────────────────────────────────

/// Two characters still standing, so the HP can't show who won
const STANDING = [{ char: 'Alder', user: ALDER, level: 5, hp: '12', maxHp: '55' },
				  { char: 'Corin Vale', user: CORIN, level: 6, hp: '30', maxHp: '47' }];

///
/// Ask who won, or another question, and answer.
///   isPrivate   whether the command's reply is private
///   choices     who picks what, in order: [{ id, value, isStaff }]. Without one that counts, the time runs out
///   question    asks it. It gets the interaction
/// → { result, post, told, calls }: the answer, the question as it was sent, the ids of everyone told they can't answer,
///   and everything sent through the command
///
async function pickWinner({ isPrivate = false, choices = [],
	question = (interaction) => askWinner(interaction, [ALDER, CORIN], STANDING) })
{
	const interaction = makeInteraction({ isPrivate });
	const told = [];
	let post = null;
	interaction.followUp = async (sent) =>
	{
		post = sent;
		// Like Discord: goes through the choices until one counts, and throws if the time runs out
		const awaitMessageComponent = async ({ filter }) =>
		{
			for (const { id, value, isStaff } of choices)
			{
				const roles = new Map(isStaff ? [[config.role.Staff, {}]] : []);
				// A menu gives its value, and a button its id
				const choice = { user: { id }, member: { roles: { cache: roles } }, values: [value], customId: value,
								 deferUpdate: async () => {}, reply: async () => { told.push(id); } };
				if (filter(choice))
					return choice;
			}
			throw new Error('time');
		};
		return { id: QUESTION, awaitMessageComponent };
	};
	const result = await question(interaction);
	return { result, post, told, calls: interaction.calls };
}

/// A duel that can't be closed can be aborted by its players and by staff. Someone else is told they can't, and doesn't end it. The
/// answer is who aborted it, or nobody for Leave Open and when the time runs out.
test('only the players and staff can abort a duel', async () => {
	const abort = (choices) => pickWinner({ choices, question: (interaction) => askAbort(interaction, [ALDER, CORIN], 'Not a 1v1') });
	const byPlayer = await abort([{ id: OUTSIDER, value: 'abort' }, { id: CORIN, value: 'abort' }]);
	assert.deepEqual([byPlayer.result, byPlayer.told], [CORIN, [OUTSIDER]]);
	assert.deepEqual(byPlayer.calls.at(-1), ['delete', QUESTION]);
	assert.equal((await abort([{ id: OUTSIDER, value: 'abort', isStaff: true }])).result, OUTSIDER);
	assert.equal((await abort([{ id: ALDER, value: 'leave' }, { id: CORIN, value: 'abort' }])).result, null);
	assert.equal((await abort([{ id: OUTSIDER, value: 'abort' }])).result, null);
});

/// Each character is listed with their level and HP, then Cancel and Abort Duel. Picking one gives their place in the list and who
/// picked it, and the question is removed.
test('the winner is picked from a menu', async () => {
	const { result, post, calls } = await pickWinner({ choices: [{ id: ALDER, value: '1' }] });
	assert.deepEqual(result, { index: 1, by: ALDER });
	assert.deepEqual(calls.at(-1), ['delete', QUESTION]);

	const { options } = JSON.parse(JSON.stringify(post.components[0])).components[0];
	assert.deepEqual(options.map(o => [o.label, o.description, o.value]), [
		['Alder (5)', 'HP: <12/55>', '0'],
		['Corin Vale (6)', 'HP: <30/47>', '1'],
		['Cancel', 'Don\'t close the duel yet', 'cancel'],
		['Abort Duel', 'End it with no winner and no exp', 'abort'],
	]);
});

/// A draw is only offered if both are at 0 HP, above Cancel. With one of them standing, or both, the menu has no Draw
test('a draw can only be picked if both are down', async () => {
	const ask = (hps, choices = []) => pickWinner({ choices, question: (interaction) =>
		askWinner(interaction, [ALDER, CORIN], STANDING.map((character, i) => ({ ...character, hp: hps[i] }))) });
	const labelsOf = ({ post }) => JSON.parse(JSON.stringify(post.components[0])).components[0].options.map(o => o.label);

	const down = await ask([0, 0], [{ id: CORIN, value: 'draw' }]);
	assert.deepEqual(labelsOf(down), ['Alder (5)', 'Corin Vale (6)', 'Draw', 'Cancel', 'Abort Duel']);
	assert.deepEqual(down.result, { draw: true, by: CORIN });
	// A winner can still be picked
	assert.deepEqual((await ask([0, 0], [{ id: CORIN, value: '0' }])).result, { index: 0, by: CORIN });
	for (const hps of [[12, 30], [12, 0], [0, 30]])
		assert.equal(labelsOf(await ask(hps)).includes('Draw'), false, hps);
});

/// The question itself shows the same characters, with their players.
test('the winner question shows each character, player and HP', async () => {
	const { post } = await pickWinner({});
	assert.deepEqual(post.embeds[0].fields.map(f => [f.name, f.value]), [
		['Alder (5)', `<@${ALDER}> · HP: <\`12\`/\`55\`>`],
		['Corin Vale (6)', `<@${CORIN}> · HP: <\`30\`/\`47\`>`],
	]);
});

/// Both ways of getting no winner say why, and remove the question.
test('canceling or not answering gives a reason instead of a winner', async () => {
	const canceled = await pickWinner({ choices: [{ id: CORIN, value: 'cancel' }] });
	const timedOut = await pickWinner({});
	assert.deepEqual(canceled.result, { canceled: 'Winner selection was canceled.' });
	assert.deepEqual(timedOut.result, { canceled: 'Nobody picked a winner in time.' });
	for (const { calls } of [canceled, timedOut])
		assert.deepEqual(calls.at(-1), ['delete', QUESTION]);
});

/// Any player may abort, and the answer says who did. Someone who isn't in the duel may not.
test('aborting says who did it', async () => {
	const { result, told } = await pickWinner({ choices: [{ id: OUTSIDER, value: 'abort' }, { id: CORIN, value: 'abort' }] });
	assert.deepEqual([result, told], [{ aborted: CORIN }, [OUTSIDER]]);
});

/// Someone who isn't in the duel is told so, and their choice doesn't count. Staff may answer for the players.
test('only the players and staff can pick the winner', async () => {
	const { result, told } = await pickWinner({ choices: [{ id: OUTSIDER, value: '0' }, { id: CORIN, value: '1' }] });
	assert.deepEqual([result, told], [{ index: 1, by: CORIN }, [OUTSIDER]]);

	const byStaff = await pickWinner({ choices: [{ id: OUTSIDER, value: '0', isStaff: true }] });
	assert.deepEqual([byStaff.result, byStaff.told], [{ index: 0, by: OUTSIDER }, []]);
});

// ── Whose character it is ──────────────────────────────────────────────

/// Two players have a character with the same name. Gives what pickWinner does
/// @members: The server's members by id, or null if they can't be looked up
const pickPlayer = (choices, members = new Map([[CORIN, { displayName: 'Corin\'s player' }]])) => pickWinner({ choices, question: (interaction) =>
{
	interaction.guild = { members: { fetch: async () => { if (!members) throw new Error('No members'); return members; } } };
	return askDuelPlayer(interaction, [ALDER], 'Corin Vale', [{ user: CORIN, level: 6 }, { user: OUTSIDER, level: 9 }]);
} });

/// The menu has everyone with the name, by their name on the server, then Nobody and Cancel. The answer is the player's id
test('the player of a shared name is picked from a menu', async () => {
	const { result, post, calls } = await pickPlayer([{ id: ALDER, value: OUTSIDER }]);
	assert.deepEqual(result, { user: OUTSIDER });
	assert.deepEqual(calls.at(-1), ['delete', QUESTION]);
	assert.ok(post.embeds[0].description.includes('`Corin Vale`') && post.embeds[0].description.includes(`<@${CORIN}> (6)`));
	const { options } = JSON.parse(JSON.stringify(post.components[0])).components[0];
	// Someone who has left the server has no name there, so their id is shown
	assert.deepEqual(options.map(o => [o.label, o.value]), [['Corin\'s player', CORIN], [OUTSIDER, OUTSIDER], ['Nobody', 'nobody'], ['Cancel', 'cancel']]);
});

/// A monster is nobody's. Canceling and not answering leave the duel open, with the reason. Without the players' names it still asks
test('the player question can be answered with nobody, or canceled', async (t) => {
	t.mock.method(console, 'error', () => {});	// The failed lookup is logged
	assert.deepEqual((await pickPlayer([{ id: CORIN, value: 'nobody' }])).result, { user: null });
	assert.match((await pickPlayer([{ id: CORIN, value: 'cancel' }])).result.canceled, /canceled/);
	assert.match((await pickPlayer([])).result.canceled, /in time/);
	assert.deepEqual((await pickPlayer([{ id: CORIN, value: CORIN }], null)).result, { user: CORIN });
});

// ── Clicks ──────────────────────────────────────────────────────────────

/// A click on 👍 also reaches /duel's own button code. It must ignore the answers to a question, and still pass on
/// the DM's buttons.
test('answers to a question are never taken for a DM\'s approval', async (t) => {
	const approved = [];
	// What decides a duel is swapped for a stand-in that only notes the button
	t.mock.method(command.duelButtonActions['duel.approve'], 'run', () => async ({ customId }) => { approved.push(customId); });
	const message = { attachments: [{ name: 'award.json' }] };
	const click = (customId) => command.button({ customId, message, deferReply: async () => {} });

	await click('👍');
	await click('👎');
	assert.deepEqual(approved, []);

	await click('duel.approve');
	assert.deepEqual(approved, ['duel.approve']);
});
