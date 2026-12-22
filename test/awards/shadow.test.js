/// Shadow mode tests: what is posted, and that nothing in it can disturb /duel. No Discord: the client is a stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const command = require('../../handlers/commands/cmd_EndDuel.js');
const DuelUtils = require('../../utilities/funcsDuel.js');
const LevelUtils = require('../../utilities/levelUtils.js');
const Parse = require('../../utilities/awards/types/duel/parse.js');
const { shadowDuel } = require('../../utilities/awards/shadow.js');

const { yes, warn, crown, skull } = config.emoji;
const ALDER = '100000000000000001', CORIN = '100000000000000002', MECH = '200000000000000002';

/// The live bot's result for level 5 Alder beating level 6 Corin Vale, as funcsDuel.js passes it on
function makeClosed()
{
	return {
		channel: MECH, id: '500000000000000001', link: 'https://example.com/approval',
		winner: { uid: ALDER, char: 'Alder', level: 5, xp: { xp: 450, cap: 500 } },
		loser: { uid: CORIN, char: 'Corin Vale', level: 6, xp: { xp: 150, cap: 600 } },
	};
}

///
/// Stand-ins for Discord, the duel's messages and the level database. `sent` collects what reaches the debug channel.
/// Reading real messages is tested in duelRead.test.js.
///   levels   the level on record for each character; anyone else has none
///   fails    an error that reading the duel throws
///
function setup(t, { levels = { 'Alder': 5, 'Corin Vale': 6 }, fails = null } = {})
{
	const owners = { 'Alder': ALDER, 'Corin Vale': CORIN };
	t.mock.method(Parse, 'getDuelData', async () =>
	{
		if (fails)
			throw fails;
		return { rounds: '2', characters: { 'Alder': { name: 'Alder', user: ALDER, hp: '47' },
											'Corin Vale': { name: 'Corin Vale', user: CORIN, hp: '0' } } };
	});
	t.mock.method(LevelUtils, 'getLevelData', async ({ name }) => levels[name] ? { user: owners[name], level: levels[name] } : null);

	const sent = [];
	const channels = {
		[MECH]: { id: MECH, messages: { fetch: async () => ({}) } },
		[config.debug.duel]: { send: async (post) => { sent.push(post); } },
	};
	return { sent, client: { channels: { fetch: async (id) => channels[id] } } };
}

// ── The comparison ──────────────────────────────────────────────────────

/// The live bot and the new code agree. Checks the whole post: the title, a tick, result and level for each
/// character, the amounts, and no file attached.
test('the same result is posted as no differences', async (t) => {
	const { client, sent } = setup(t);
	await shadowDuel(client, makeClosed());
	assert.equal(sent.length, 1);
	const [{ embeds: [embed], files }] = sent;
	assert.equal(embed.title, 'Duel shadow: no differences');
	assert.deepEqual(embed.fields.map(f => f.name), [`${yes} ${crown} Alder (5)`, `${yes} ${skull} Corin Vale (6)`]);
	assert.equal(embed.fields[0].value, 'Exp: `450`\nGold: `16` (new)');
	// Nothing to look into, so no file
	assert.deepEqual(files, []);
});

/// The live bot is said to have given Alder 500 exp where the new code gets 450. The post must show both amounts, mark
/// only Alder, and attach the award.
test('different exp is marked, with the award attached', async (t) => {
	const { client, sent } = setup(t);
	const closed = makeClosed();
	closed.winner.xp.xp = 500;
	await shadowDuel(client, closed);
	const [{ embeds: [embed], files }] = sent;
	assert.equal(embed.title, 'Duel shadow: different');
	assert.ok(embed.fields[0].value.includes('Exp: `500` live, `450` new'));
	// Only the character that differs is marked
	assert.deepEqual(embed.fields.map(f => f.name), [`${warn} ${crown} Alder (5)`, `${yes} ${skull} Corin Vale (6)`]);
	assert.deepEqual(files.map(f => f.name), ['award.json']);
});

/// The live bot is said to have picked the other winner. The post must show both results for Alder.
test('a different winner is a difference', async (t) => {
	const { client, sent } = setup(t);
	const { winner, loser, ...rest } = makeClosed();
	await shadowDuel(client, { ...rest, winner: loser, loser: winner });
	const [{ embeds: [embed] }] = sent;
	assert.ok(embed.fields[0].value.includes('Result: `won` live, `lost` new'));
});

/// The live bot is said to have used level 4 for Alder, who is level 5. The name shows the live level, so the new one must
/// be in the text.
test('a different level is a difference', async (t) => {
	const { client, sent } = setup(t);
	const closed = makeClosed();
	closed.winner.level = 4;
	await shadowDuel(client, closed);
	const [{ embeds: [embed] }] = sent;
	assert.equal(embed.fields[0].name, `${warn} ${crown} Alder (4)`);
	assert.ok(embed.fields[0].value.includes('Level: `4` live, `5` new'));
});

/// The live result has "Someone" where the new one has Corin Vale. Both must be listed, each saying which side has it,
/// so that a missing character is never hidden.
test('a character that only one side has is listed once for each', async (t) => {
	const { client, sent } = setup(t);
	const closed = makeClosed();
	closed.loser.char = 'Someone';
	await shadowDuel(client, closed);
	assert.deepEqual(sent[0].embeds[0].fields.slice(1).map(f => f.value), ['Only in the live result', 'Only in the new result']);
});

/// Corin Vale has no level on record, so the new code refuses a duel that the live bot closed. The post must say why, with the award
/// as far as it got, which has Alder and says who was left out, and the live bot's duel.
test('a duel the new code refuses is posted with the reason and the data so far', async (t) => {
	const { client, sent } = setup(t, { levels: { 'Alder': 5 } });
	await shadowDuel(client, makeClosed());
	const [{ embeds: [embed], files }] = sent;
	assert.ok(embed.title.endsWith('Duel refused: DUEL_PARTICIPANTS'), embed.title);
	assert.ok(embed.description.includes('No level on record: Corin Vale'), embed.description);
	assert.deepEqual(files.map(f => f.name), ['award.json', 'data.json']);
	const [award, live] = files.map(f => JSON.parse(f.attachment.toString()));
	assert.deepEqual(award.participants.map(p => p.char), ['Alder']);
	assert.ok(award.meta.leftOut.includes('Corin Vale'));
	assert.deepEqual(live, makeClosed());
});

/// A duel can also be refused before there is an award: here its combat never ended. Then only the live bot's duel is attached
test('a duel refused before there is an award has only the live data', async (t) => {
	const { client, sent } = setup(t);
	t.mock.method(Parse, 'getDuelData', async () => null);
	await shadowDuel(client, makeClosed());
	assert.ok(sent[0].embeds[0].title.endsWith('Duel refused: DUEL_NONE'), sent[0].embeds[0].title);
	assert.deepEqual(sent[0].files.map(f => f.name), ['data.json']);
});

/// Reading the duel breaks with an error. One error post must be sent in place of the comparison, and nothing may be
/// thrown back at /duel.
test('a fault is reported instead, and never thrown', async (t) => {
	t.mock.method(console, 'error', () => {});	// The fault is logged too
	const { client, sent } = setup(t, { fails: new Error('Missing Access') });
	await shadowDuel(client, makeClosed());
	assert.equal(sent.length, 1);
	assert.ok(sent[0].embeds[0].description.includes('Missing Access'));
	// It broke before there was an award, so the live bot's duel is attached
	assert.deepEqual(JSON.parse(sent[0].files[0].attachment.toString()), makeClosed());
});

// ── /duel ───────────────────────────────────────────────────────────────

///
/// Run /duel with a stand-in for the live flow, and count what shadow mode posts.
///   flag      config.FEATURES.AWARDS.DUEL
///   process   replaces processDuel; gets the onClosed callback
///
async function runCommand(t, flag, process)
{
	// Put the setting back afterwards: every test shares the config
	const before = config.FEATURES.AWARDS.DUEL;
	config.FEATURES.AWARDS.DUEL = flag;
	t.after(() => { config.FEATURES.AWARDS.DUEL = before; });

	const { client, sent } = setup(t);
	t.mock.method(DuelUtils, 'processDuel', async (interaction, message, onClosed) => process(onClosed));
	const replies = [];
	const interaction = { client, user: { id: ALDER }, channel: { id: MECH }, deferReply: async () => {},
						  options: { getBoolean: () => null },	// DEV's "private" option, left empty
						  // How much shadow mode had posted when the player got their answer
						  editReply: async () => { replies.push(sent.length); } };
	await command.execute(interaction);
	return { sent, replies };
}

/// The live flow when it works
const closes = (onClosed) => { onClosed(makeClosed()); return { embeds: [] }; };

/// Runs /duel with shadow mode on. When the player gets their answer, nothing may have been posted yet. The comparison
/// comes after it, once.
test('/duel answers the player first, then compares', async (t) => {
	const { sent, replies } = await runCommand(t, 'shadow', closes);
	assert.deepEqual(replies, [0]);
	assert.equal(sent.length, 1);
});

/// Nothing may be posted in two cases: the setting is "off", or the live bot turned the duel down, so there is no
/// result to compare.
test('/duel compares nothing when the setting is off, or the duel did not go through', async (t) => {
	assert.equal((await runCommand(t, 'off', closes)).sent.length, 0);
	// Turned down: the live flow answers without calling onClosed
	assert.equal((await runCommand(t, 'shadow', () => ({ embeds: [] }))).sent.length, 0);
});

/// Shadow mode is handed an empty result, which it can't use. The player must still get their normal answer, and the
/// problem goes to the debug channel.
test('/duel still works when shadow mode gets data it can\'t use', async (t) => {
	t.mock.method(console, 'error', () => {});
	const { sent, replies } = await runCommand(t, 'shadow', (onClosed) => { onClosed({}); return { embeds: [] }; });
	// The player got their answer, and the problem went to the debug channel
	assert.deepEqual([replies, sent.length], [[0], 1]);
	assert.ok(sent[0].embeds[0].title.includes('Award error'));
});
