/// Award and error report tests. No Discord: the client is a stand-in that keeps what is sent.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config report.js picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const { checkAward, createAward, createDuelCharacter, createSceneCharacter } = require('../../utilities/awards/record.js');
const { Refusal } = require('../../utilities/awards/errors.js');
const { BUILDER_PING, reportFault } = require('../../utilities/awards/report.js');
const { createJsonAttachment } = require('../../utilities/awards/awardFile.js');
const { populateDuelRewards } = require('../../utilities/awards/types/duel/calc.js');

/// A duel in which Alder (5) beat Corin (6)
function makeDuel()
{
	const award = createAward({ type: 'duel', sources: [{ channel: '20', start: '50' }] });
	award.participants.push(
		createDuelCharacter({ user: '1', char: 'Alder', level: 5, hp: 47 }),
		createDuelCharacter({ user: '2', char: 'Corin', level: 6, hp: 0 }));
	award.participants[0].win = true;
	award.participants[1].win = false;
	return award;
}

/// A scene with Alder (5), an NPC and someone who was left out
function makeScene()
{
	const award = createAward({ type: 'scene', sources: [{ channel: '20', start: '50' }] });
	const rp = { posts: 10, length: 10000, days: 1, dates: ['2026-01-01'] };
	award.participants.push(...[['Alder', 5], ['Guard', 0], ['Zyx', -1]].map(([char, level]) =>
		createSceneCharacter({ user: '1', char, names: [char], level, rp })));
	return award;
}

/// A client with one channel, the debug channel for duels. `sent` collects what is posted there.
function makeClient()
{
	const sent = [];
	const channel = { send: async (post) => { sent.push(post); } };
	return { sent, channels: { fetch: async (id) => id === config.debug.duel ? channel : null } };
}

// ── The award ───────────────────────────────────────────────────────────

/// A character starts with no exp and no gold. Also gives one character exp and checks that the other still has none,
/// since two characters sharing one reward by mistake would both be paid.
test('new characters have earned nothing, and share nothing with each other', () => {
	const [a, b] = makeDuel().participants;
	assert.deepEqual([a.mult, a.reward], [0, { xp: { calc: 0 }, gp: { calc: 0 } }]);
	// Changing one character must not change the other
	a.reward.xp.calc = 100;
	assert.equal(b.reward.xp.calc, 0);
});

/// Makes an award and runs the duel maths on it, to check that the two fit together: Alder and Corin must get the
/// right exp and gold.
test('the duel maths can fill in an award', () => {
	const award = makeDuel();
	populateDuelRewards(award);
	assert.deepEqual(award.participants.map(p => [p.char, p.reward.xp.calc, p.reward.gp.calc]), [['Alder', 450, 16], ['Corin', 150, 6]]);
});

/// An award can be posted as a file, to look into a problem later. Reads the file back and checks that it holds
/// exactly what the award did.
test('an award can be attached as JSON without losing anything', () => {
	const award = makeDuel();
	const file = createJsonAttachment(award);
	assert.equal(file.name, 'award.json');
	assert.deepEqual(JSON.parse(file.attachment.toString()), award);
});

/// A scene has other characters than a duel: no winner, HP or gold, but NPCs and people who were left out. Checks that these are accepted.
test('a scene\'s award can have an NPC and someone who is skipped', () => {
	assert.doesNotThrow(() => checkAward(makeScene()));
});

/// Breaks one thing at a time in a good award, and checks that the error names it. The last two are about a duel: it must not
/// accept what only a scene can have.
test('a wrong value in an award is refused', () => {
	const BROKEN = [
		[makeScene, (award) => { award.type = 'quest'; }, /type is "quest"/],
		[makeScene, ({ participants: [p] }) => { p.level = -2; }, /Alder: level is -2/],
		[makeScene, ({ participants: [p] }) => { p.names = []; }, /Alder: names is \[\]/],
		[makeScene, ({ participants: [p] }) => { p.rp = null; }, /Alder: rp is null/],
		[makeScene, ({ participants: [p] }) => { delete p.reward.rpp; }, /Alder: reward\.rpp/],
		// Parts are only there for several names, and each says who wrote what
		[makeScene, ({ participants: [p] }) => { p.parts = [{ names: p.names, rp: p.rp }]; }, /Alder: parts/],
		[makeScene, ({ participants: [p] }) => { p.parts = [{ names: ['A'], rp: p.rp }, { names: ['B'] }]; }, /Alder: parts/],
		// A choice for an NPC must say who chose, and in an approved scene what it gave
		[makeScene, ({ participants: [p] }) => { p.reassign = { char: 'rpp', level: 0, at: 1 }; }, /Alder: reassign/],
		[makeScene, (award) => { award.status = 'approved'; award.participants[0].reassign = { char: 'Brann', level: 3, mult: 1, at: 1, by: '1' }; }, /Alder: reassign/],
		[makeScene, ({ participants: [p] }) => { p.reassign = {}; }, /Alder: reassign/],
		[makeDuel, ({ participants: [p] }) => { p.level = -1; }, /Alder: level is -1/],
		[makeDuel, ({ participants: [p] }) => { delete p.win; }, /Alder: win/],
	];
	for (const [make, breakIt, message] of BROKEN)
	{
		const award = make();
		breakIt(award);
		assert.throws(() => checkAward(award), message);
	}
});

// ── Errors ──────────────────────────────────────────────────────────────

/// A refusal is how the new code says "this duel breaks a rule". Checks that it carries a short code for the program
/// and a reason for people to read.
test('a refusal has a code and a reason', () => {
	const refusal = new Refusal('DUEL_NONE', 'No duel found');
	assert.ok(refusal instanceof Error);
	assert.deepEqual([refusal.code, refusal.message], ['DUEL_NONE', 'No duel found']);
});

/// When something breaks, one post must reach the debug channel. Checks that it says what broke, where and at which
/// step, that the award is attached, and that only the Builders are pinged, and nobody in DEV.
test('a fault is posted once to the debug channel, with the award', async (t) => {
	// The log is not under test: keep it out of the output
	t.mock.method(console, 'error', () => {});
	const client = makeClient(), award = makeDuel();
	await reportFault(new Error('Missing Access'), { client, type: 'duel', channel: '20', step: 'gather', award });

	assert.equal(client.sent.length, 1);
	const [post] = client.sent;
	// What broke, where, and during what
	assert.ok(post.embeds[0].description.includes('Missing Access'));
	// The call stack is colored as JavaScript
	assert.ok(post.embeds[0].description.startsWith('```js\n'));
	assert.deepEqual(post.embeds[0].fields.map(f => f.value), ['<#20>', 'gather']);
	assert.deepEqual(post.files.map(f => f.name), ['award.json']);
	// The ping is outside the embed, where it notifies. Nothing in the error can ping anyone else
	assert.equal(post.content, `<@&${config.role.Builder}>`);
	assert.deepEqual(post.allowedMentions, config.DEV ? { parse: [] } : { roles: [config.role.Builder] });
	assert.deepEqual({ content: post.content, allowedMentions: post.allowedMentions }, BUILDER_PING);
});

/// Discord rejects a description over 4096 characters, and a code block inside the error would break the post's own.
/// Reports an error with both problems and checks that the post still works.
test('a long error, or one with a code block in it, still fits and stays readable', async (t) => {
	t.mock.method(console, 'error', () => {});
	const client = makeClient();
	await reportFault(new Error('```' + 'x'.repeat(10000)), { client, type: 'duel', channel: '20', step: 'gather' });
	const { description } = client.sent[0].embeds[0];
	assert.ok(description.length <= 4096);
	// Only the ``` at the start and the end are left
	assert.equal(description.split('```').length, 3);
	// There was no award yet, so nothing is attached
	assert.deepEqual(client.sent[0].files, []);
});

/// Before there is an award, what is known instead is attached, under another name so that it isn't taken for an award. Once there
/// is an award, only that is attached.
test('a fault without an award attaches the data there is', async (t) => {
	t.mock.method(console, 'error', () => {});
	const client = makeClient(), data = { winner: 'Alder' }, details = { client, type: 'duel', channel: '20', step: 'read', data };
	await reportFault(new Error('Broken'), details);
	await reportFault(new Error('Broken'), { ...details, award: makeDuel() });
	assert.deepEqual(client.sent.map(post => post.files.map(f => f.name)), [['data.json'], ['award.json']]);
	assert.deepEqual(JSON.parse(client.sent[0].files[0].attachment.toString()), data);
});

/// A fault on a button gives the link to the post the button is on. Checks that the report shows it, so that the post can be
/// opened from the debug channel.
test('a fault on a button links to its post', async (t) => {
	t.mock.method(console, 'error', () => {});
	const client = makeClient(), link = 'https://discord.com/channels/1/20/300';
	await reportFault(new Error('Broken'), { client, type: 'duel', channel: '20', post: link, step: 'approve' });
	assert.deepEqual(client.sent[0].embeds[0].fields.map(f => f.value), ['<#20>', link, 'approve']);
});

/// A problem with reporting must not cause a second problem. Tries it with the debug channel missing and then with
/// Discord failing: neither may throw, and everything must still reach the log.
test('reporting never throws, even when the debug channel is gone', async (t) => {
	const log = t.mock.method(console, 'error', () => {});
	const details = { type: 'duel', channel: '20', step: 'gather' };
	// The channel can't be found, then Discord itself fails
	await reportFault(new Error('Broken'), { ...details, client: { channels: { fetch: async () => null } } });
	await reportFault(new Error('Broken'), { ...details, client: { channels: { fetch: async () => { throw new Error('Offline'); } } } });
	// Each time, both the fault and the failed report are in the log
	assert.equal(log.mock.callCount(), 4);
});
