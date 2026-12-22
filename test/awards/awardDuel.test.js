/// Tests for making a duel's award: what is in it, and what the debug channel and whoever closed the duel hear when there is none.
/// No Discord: the client is a stand-in. Closing a whole duel with it is tested in closeDuel.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const LevelUtils = require('../../utilities/levelUtils.js');
const { awardDuel } = require('../../utilities/awards/types/duel/award.js');
const Parse = require('../../utilities/awards/types/duel/parse.js');
const time = require('../../utilities/awards/time.js');

const ALDER = '100000000000000001', CORIN = '100000000000000002', RP = '200000000000000001', MECH = '200000000000000002';
/// When the duel was closed, in real time
const CLOSED_AT = Date.UTC(2026, 11, 14, 20);

/// Level 5 Alder beating level 6 Corin Vale, as the players confirmed it and funcsDuel.js passes it on
function makeDuel()
{
	return {
		channel: MECH, id: '500000000000000001', logDate: time.toServerClock(CLOSED_AT),
		winner: { uid: ALDER, char: 'Alder', level: 5 },
		loser: { uid: CORIN, char: 'Corin Vale', level: 6 },
	};
}

/// What the award can't read itself: how much each wrote, and where the roleplay starts
const DETAILS = { rp: { [ALDER]: { posts: 10, length: 5000 } }, roleplay: { channel: RP, start: '9' } };

///
/// Make the award for a duel, with stand-ins for Discord, the duel's messages and the level database.
/// Reading real messages is tested in duelRead.test.js.
///   duel      the duel that was confirmed
///   levels    the level on record for each character; anyone else has none
///   corinHp   the HP Corin Vale has left. Alder has 47
///   isFound   whether the duel's messages are found
///   fails     an error that reading the duel throws
/// → { award, problem, sent }: what awardDuel gives back, and what reached the debug channel
///
async function makeAward(t, { duel = makeDuel(), levels = { 'Alder': 5, 'Corin Vale': 6 }, corinHp = 0, isFound = true, fails = null } = {})
{
	const owners = { 'Alder': ALDER, 'Corin Vale': CORIN };
	t.mock.method(Parse, 'getDuelData', async () =>
	{
		if (fails)
			throw fails;
		return isFound ? { rounds: '2', characters: { 'Alder': { name: 'Alder', user: ALDER, hp: '47' },
			'Corin Vale': { name: 'Corin Vale', user: CORIN, hp: String(corinHp) } } } : null;
	});
	t.mock.method(LevelUtils, 'getLevelData', async ({ name }) => levels[name] ? { user: owners[name], level: levels[name] } : null);

	const sent = [];
	const channels = {
		[MECH]: { id: MECH, messages: { fetch: async () => ({}) } },
		[config.debug.duel]: { send: async (post) => { sent.push(post); } },
	};
	const client = { channels: { fetch: async (id) => channels[id] } };
	return { ...await awardDuel(client, duel, DETAILS), sent };
}

/// An award that can be made: the amounts, when the duel was closed in real time, and the details. The debug channel stays quiet
test('the award has the amounts and the details', async (t) => {
	const { award, problem, sent } = await makeAward(t);
	assert.deepEqual([problem, sent.length], [undefined, 0]);
	assert.deepEqual(award.participants.map(p => [p.char, p.level, p.win, p.reward.xp.calc]), [['Alder', 5, true, 450], ['Corin Vale', 6, false, 150]]);
	assert.equal(award.loggedAt, CLOSED_AT);
	// Nothing is known about how much Corin Vale's player wrote
	assert.deepEqual(award.participants.map(p => p.rp), [{ posts: 10, length: 5000 }, null]);
	assert.deepEqual(award.sources, [{ channel: MECH, start: '500000000000000001', roleplay: { channel: RP, start: '9' }, transcript: null }]);
});

/// Both are still standing, so the HP can't say who won. The winner that was picked while closing the duel is used
test('the confirmed winner is used if the HP can\'t decide', async (t) => {
	const { winner, loser, ...rest } = makeDuel();
	const { award } = await makeAward(t, { duel: { ...rest, winner: loser, loser: winner }, corinHp: 30 });
	assert.deepEqual(award.participants.map(p => [p.char, p.win]), [['Alder', false], ['Corin Vale', true]]);
});

/// The award must be for what the players confirmed. Tries another level, another winner and another character: each is refused, and says
/// what changed. The debug channel gets the award as it was read, and the duel as it was confirmed
test('a duel that changed after it was confirmed is refused', async (t) => {
	const level = makeDuel(), winner = makeDuel(), name = makeDuel();
	level.winner.level = 4;
	[winner.winner, winner.loser] = [winner.loser, winner.winner];
	name.loser.char = 'Someone';
	const cases = [[level, 'Alder: level `4` when confirmed, `5` now'], [winner, 'Corin Vale: won when confirmed, not any more'],
				   [name, 'Someone: not found any more']];
	for (const [duel, reason] of cases)
	{
		const { award, problem, sent } = await makeAward(t, { duel });
		assert.equal(award, undefined);
		assert.ok(problem.includes(reason), problem);
		assert.equal(sent.length, 1);
		const [{ embeds: [embed], files }] = sent;
		assert.ok(embed.title.endsWith('Duel refused: DUEL_CHANGED'), embed.title);
		assert.ok(embed.description.includes(reason), embed.description);
		assert.deepEqual(files.map(file => file.name), ['award.json', 'data.json']);
	}
});

/// Corin Vale has no level on record. The post says why the duel is refused, with the award as far as it got, which has Alder and says
/// who was left out, and the duel as it was confirmed
test('a refused duel is posted with the reason and the data so far', async (t) => {
	const { problem, sent: [{ embeds: [embed], files }] } = await makeAward(t, { levels: { 'Alder': 5 } });
	assert.ok(problem.includes('No level on record: Corin Vale'), problem);
	assert.ok(embed.title.endsWith('Duel refused: DUEL_PARTICIPANTS'), embed.title);
	assert.ok(embed.description.includes(problem), embed.description);
	assert.deepEqual(files.map(file => file.name), ['award.json', 'data.json']);
	const [award, duel] = files.map(file => JSON.parse(file.attachment.toString()));
	assert.deepEqual(award.participants.map(p => p.char), ['Alder']);
	assert.ok(award.meta.leftOut.includes('Corin Vale'));
	assert.deepEqual(duel, makeDuel());
});

/// A duel can also be refused before there is an award: here its messages aren't found. Then only the duel is attached
test('a duel refused before there is an award has only the duel', async (t) => {
	const { sent } = await makeAward(t, { isFound: false });
	assert.ok(sent[0].embeds[0].title.endsWith('Duel refused: DUEL_NONE'), sent[0].embeds[0].title);
	assert.deepEqual(sent[0].files.map(file => file.name), ['data.json']);
});

/// Reading the duel breaks with an error. It is reported and never thrown, and whoever closed the duel is only told that something broke
test('a fault is reported, and never thrown', async (t) => {
	t.mock.method(console, 'error', () => {});	// The fault is logged too
	const { problem, sent } = await makeAward(t, { fails: new Error('Missing Access') });
	assert.match(problem, /^Something went wrong/);
	assert.equal(sent.length, 1);
	assert.ok(sent[0].embeds[0].description.includes('Missing Access'));
	// It broke before there was an award, so the duel is attached
	assert.deepEqual(JSON.parse(sent[0].files[0].attachment.toString()), makeDuel());
});
