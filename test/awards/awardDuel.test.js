/// Tests for making a duel's award: what is in it, and what the debug channel and whoever closed the duel hear when there is none.
/// No Discord: the client is a stand-in. Closing a whole duel with it is tested in closeDuel.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config the code picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const LevelUtils = require('../../utilities/levelUtils.js');
const { BUILDER_PING } = require('../../utilities/awards/report.js');
const { createDuelAward } = require('../../utilities/awards/types/duel/award.js');
const time = require('../../utilities/awards/time.js');

const ALDER = '100000000000000001', CORIN = '100000000000000002', RP = '200000000000000001', MECH = '200000000000000002';
/// When the duel was closed, in real time
const CLOSED_AT = Date.UTC(2026, 11, 14, 20);

/// Level 5 Alder beating level 6 Corin Vale, as the players confirmed it and funcsDuel.js passes it on
function makeDuel()
{
	return {
		channel: MECH, id: '500000000000000001', logDate: time.toServerClock(CLOSED_AT),
		sides: [{ uid: ALDER, char: 'Alder', level: 5, win: true }, { uid: CORIN, char: 'Corin Vale', level: 6, win: false }],
		// Everyone in the initiative, as parse.js gives them. The wolf never had a turn, so its player is unknown
		rounds: '2', combatants: [{ name: 'Alder', user: ALDER, hp: '47', maxHp: '55' }, { name: 'Corin Vale', user: CORIN, hp: '0', maxHp: '47' },
								  { name: 'Wolf', user: 0, hp: '3', maxHp: '11', group: 'Pack' }],
	};
}

/// The same duel, but the messages don't show who plays someone
function withoutPlayer(name)
{
	const duel = makeDuel();
	duel.combatants.find(one => one.name === name).user = 0;
	return duel;
}

/// What the award can't read itself: how much each wrote, where the roleplay starts, and how the duel was closed: here with /duel by Alder's player
const DETAILS = { rp: { [ALDER]: { posts: 10, length: 5000 } }, roleplay: { channel: RP, start: '9' },
				  closing: { mode: 'command', by: ALDER, pickedBy: null, minRp: { posts: 0, length: 0 }, isPinned: false, isUnmarked: false, partlyRead: [] } };

///
/// Make the award for a duel, with stand-ins for Discord and the level database.
///   duel      the duel that was confirmed
///   levels    the level on record for each character now; anyone else has none
///   owners    who plays each character, on record
///   namesakes  more records: { name: [{ user, level }] }, of other players' characters with the same name
///   fails     an error that looking up a level throws
///   closing   what is different about how the duel was closed, see DETAILS
/// → { award, changed, problem, sent }: what createDuelAward gives back, and what reached the debug channel
///
async function makeAward(t, { duel = makeDuel(), levels = { 'Alder': 5, 'Corin Vale': 6 }, owners = {}, namesakes = {}, fails = null, closing = {} } = {})
{
	const users = { 'Alder': ALDER, 'Corin Vale': CORIN, 'Wolf': ALDER, ...owners };
	t.mock.method(LevelUtils, 'findLevelData', async ({ name }) =>
	{
		if (fails)
			throw fails;
		return [...(namesakes[name] ?? []), ...(levels[name] ? [{ user: users[name], level: levels[name] }] : [])];
	});

	// Only the debug channel can be reached: the duel's messages aren't read again
	const sent = [];
	const client = { channels: { fetch: async (id) =>
	{
		assert.equal(id, config.debug.duel);
		return { send: async (post) => { sent.push(post); } };
	} } };
	return { ...await createDuelAward(client, duel, { ...DETAILS, closing: { ...DETAILS.closing, ...closing } }), sent };
}

/// An award that can be made: the amounts, when the duel was closed in real time, and the details. The debug channel stays quiet
test('the award has the amounts and the details', async (t) => {
	const { award, problem, sent } = await makeAward(t);
	assert.deepEqual([problem, sent.length], [undefined, 0]);
	assert.deepEqual(award.participants.map(p => [p.char, p.level, p.win, p.reward.xp.calc]), [['Alder', 5, true, 450], ['Corin Vale', 6, false, 150]]);
	assert.deepEqual(award.participants.map(p => [p.user, p.hp, p.maxHp]), [[ALDER, 47, 55], [CORIN, 0, 47]]);
	// Wolf has no level on record, so it isn't a character
	assert.deepEqual(award.meta, { rounds: 2, leftOut: [{ name: 'Wolf', user: null, hp: 3, maxHp: 11, group: 'Pack', rp: null }] });
	assert.equal(award.loggedAt, CLOSED_AT);
	// Nothing is known about how much Corin Vale's player wrote
	assert.deepEqual(award.participants.map(p => p.rp), [{ posts: 10, length: 5000 }, null]);
	assert.deepEqual(award.sources, [{ channel: MECH, start: '500000000000000001', roleplay: { channel: RP, start: '9' }, transcript: null }]);
});

/// Each warning and note is there for its own reason, and only then. The wolf is always left out
test('the award says what was unusual about closing the duel', async (t) => {
	const leftOut = { code: 'DUEL.LEFT_OUT', data: { names: ['Wolf'] } };
	const outsider = '100000000000000009';
	// Corin Vale's player wrote nothing that is known, and Alder's player exactly enough
	const minRp = { posts: 10, length: 5000 };
	const cases = [
		[{}, []],
		[{ by: outsider }, [{ code: 'CLOSE.UNINVOLVED', data: { user: outsider } }]],
		// From the message menu it is only a note, also for someone who wasn't in the duel
		[{ mode: 'menu', by: outsider }, [{ code: 'CLOSE.FORCED', data: { user: outsider } }]],
		[{ pickedBy: CORIN }, [{ code: 'DUEL.PICKED_WINNER', data: { user: CORIN } }]],
		[{ partlyRead: ['RP', 'duel'] }, [{ code: 'SOURCE.TRUNCATED', data: { parts: ['RP', 'duel'] } }]],
		// Only possible from the message menu, which also gives the note
		[{ isPinned: true, mode: 'menu' }, [{ code: 'SOURCE.ACTIVE_INIT', data: {} }, { code: 'CLOSE.FORCED', data: { user: ALDER } }]],
		[{ isUnmarked: true, mode: 'menu' }, [{ code: 'SOURCE.UNMARKED_END', data: {} }, { code: 'CLOSE.FORCED', data: { user: ALDER } }]],
		// Closed by itself, so nobody did it
		[{ mode: 'archive', by: null }, [{ code: 'CLOSE.AUTO', data: {} }]],
		[{ minRp }, [{ code: 'RP.INSUFFICIENT', data: { user: CORIN, char: 'Corin Vale' } }]],
	];
	for (const [closing, expected] of cases)
	{
		const { award } = await makeAward(t, { closing });
		assert.deepEqual(award.issues, [...expected, leftOut]);
		assert.deepEqual(award.closure, { mode: closing.mode ?? 'command', by: closing.by === undefined ? ALDER : closing.by });
	}
	// Without any, there is no list
	const { combatants, ...duel } = makeDuel();
	const { award } = await makeAward(t, { duel: { ...duel, combatants: combatants.slice(0, 2) } });
	assert.equal('issues' in award, false);
});

/// Whoever was confirmed as the winner wins, here Corin Vale, who was picked from the menu. The characters stay in the initiative's order
test('the confirmed winner wins', async (t) => {
	const { sides: [alder, corin], ...rest } = makeDuel();
	const { award } = await makeAward(t, { duel: { ...rest, sides: [{ ...corin, win: true }, { ...alder, win: false }] } });
	assert.deepEqual(award.participants.map(p => [p.char, p.win, p.reward.xp.calc]), [['Alder', false, 125], ['Corin Vale', true, 375]]);
});

/// A draw is marked in the award, with half of the other's limit for each. The warning says that it was picked, if it was
test('a duel can be closed as a draw', async (t) => {
	const { award } = await makeAward(t, { duel: { ...makeDuel(), draw: true }, closing: { pickedBy: CORIN } });
	assert.equal(award.meta.draw, true);
	// Level 5 gets half of level 6's limit, and the other way around
	assert.deepEqual(award.participants.map(p => p.reward.xp.calc), [300, 250]);
	assert.deepEqual(award.issues[0], { code: 'DUEL.PICKED_WINNER', data: { user: CORIN, draw: true } });
});

/// Both levels were updated after the players confirmed. There is no award, and whoever closed the duel hears what changed. Nothing is
/// wrong, so the debug channel stays quiet
test('a level that changed after it was confirmed gives no award and no error', async (t) => {
	const { award, changed, problem, sent } = await makeAward(t, { levels: { 'Alder': 4, 'Corin Vale': 7 } });
	assert.deepEqual([award, problem, sent.length], [undefined, undefined, 0]);
	assert.ok(changed.includes('Alder: level `5` → `4`') && changed.includes('Corin Vale: level `6` → `7`'), changed);
});

/// Only a 1v1 between two players can be awarded, also if that changed after the players confirmed. Tries the wolf getting a level, for
/// example with !setup, one player having both characters, and Corin Vale now belonging to someone else. Each is refused with the reason
test('a duel that isn\'t the confirmed 1v1 any more is refused', async (t) => {
	const cases = [
		[{ levels: { 'Alder': 5, 'Corin Vale': 6, 'Wolf': 3 } }, 'DUEL_PARTICIPANTS', /Wolf \(3, /],
		[{ owners: { 'Corin Vale': ALDER } }, 'DUEL_PARTICIPANTS', /2 different players/],
		// The player is known from the messages, so someone else's character with that name isn't used
		[{ owners: { 'Corin Vale': '100000000000000003' } }, 'DUEL_PARTICIPANTS', /No level on record: Corin Vale/],
		// Here they aren't, so the only record counts, but that isn't the player who was confirmed
		[{ owners: { 'Corin Vale': '100000000000000003' }, duel: withoutPlayer('Corin Vale') }, 'DUEL_CHANGED', /Corin Vale isn't on record for/],
	];
	for (const [options, code, reason] of cases)
	{
		const { award, problem, sent: [{ embeds: [embed], files }] } = await makeAward(t, options);
		assert.equal(award, undefined);
		assert.match(problem, reason);
		assert.ok(embed.title.endsWith(`Duel refused: ${code}`), embed.title);
		// The award as far as it got, and the duel as it was confirmed
		assert.deepEqual(files.map(file => file.name), ['award.json', 'data.json']);
	}
});

/// Corin Vale has no level on record. The post says why the duel is refused, with the award as far as it got, which has Alder and says
/// who was left out, and the duel as it was confirmed
test('a refused duel is posted with the reason and the data so far', async (t) => {
	const { problem, sent: [{ embeds: [embed], files, content, allowedMentions }] } = await makeAward(t, { levels: { 'Alder': 5 } });
	// Someone has to look at it
	assert.deepEqual({ content, allowedMentions }, BUILDER_PING);
	assert.ok(problem.includes('No level on record: Corin Vale'), problem);
	assert.ok(embed.title.endsWith('Duel refused: DUEL_PARTICIPANTS'), embed.title);
	assert.ok(embed.description.includes(problem), embed.description);
	assert.deepEqual(files.map(file => file.name), ['award.json', 'data.json']);
	const [award, duel] = files.map(file => JSON.parse(file.attachment.toString()));
	assert.deepEqual(award.participants.map(p => p.char), ['Alder']);
	// Everything known about them is kept. How much they wrote isn't added to an award that was refused
	assert.deepEqual(award.meta.leftOut[0], { name: 'Corin Vale', user: CORIN, hp: 0, maxHp: 47, group: null, rp: null });
	assert.deepEqual(duel, makeDuel());
});

/// Someone else has a character with the same name, and their record comes first. The award goes to the player from the messages. A wolf that two
/// players have a character named after stays left out, because funcsDuel.js would have said whose it is. What its player wrote is kept
test('a name that several players use goes to the right one', async (t) => {
	const other = { user: '100000000000000003', level: 9 };
	const { award } = await makeAward(t, { namesakes: { 'Alder': [other], 'Wolf': [other, { user: CORIN, level: 4 }] } });
	assert.deepEqual(award.participants.map(p => [p.char, p.user, p.level]), [['Alder', ALDER, 5], ['Corin Vale', CORIN, 6]]);
	assert.deepEqual(award.meta.leftOut.map(({ name }) => name), ['Wolf']);

	// A turn showed that Alder's player controls the wolf
	const duel = makeDuel();
	duel.combatants[2].user = ALDER;
	const known = await makeAward(t, { duel, namesakes: { 'Wolf': [other] } });
	assert.deepEqual(known.award.meta.leftOut, [{ name: 'Wolf', user: ALDER, hp: 3, maxHp: 11, group: 'Pack', rp: DETAILS.rp[ALDER] }]);
});

/// Looking up a level breaks with an error. It is reported and never thrown, and whoever closed the duel is only told that something broke
test('a fault is reported, and never thrown', async (t) => {
	t.mock.method(console, 'error', () => {});	// The fault is logged too
	const { problem, sent } = await makeAward(t, { fails: new Error('No database') });
	assert.match(problem, /^Something went wrong/);
	assert.equal(sent.length, 1);
	assert.ok(sent[0].embeds[0].description.includes('No database'));
	// The award has nobody in it yet
	assert.deepEqual(JSON.parse(sent[0].files[0].attachment.toString()).participants, []);
});
