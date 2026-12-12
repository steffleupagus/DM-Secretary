/// /awardpreview tests: every sample builds all three views without Discord or the database.
const test = require('node:test');
const assert = require('node:assert/strict');

const { ISSUE } = require('../../utilities/awards/constants.js');
const { buildViews, MATCHUPS } = require('../../handlers/commands/testcmd_AwardPreview.js');

const USER = '100000000000000001', CHANNEL = '200000000000000001';

/// Every sample: a scene, a table, and a duel of each size
const SAMPLES = [['scene'], ['table'], ...MATCHUPS.map(matchup => ['duel', matchup])];

for (const [type, matchup] of SAMPLES)
{
	test(`the ${type} sample${matchup ? ` (${matchup})` : ''} renders all three views`, async () => {
		const views = await buildViews(type, USER, CHANNEL, { matchup });
		assert.equal(views.length, 3);
		const [dm, player, log] = views.map(v => JSON.stringify(v.embeds));
		// Players see no amounts until approval
		assert.ok(!player.includes('Projected') && !player.includes('Daily cap'));
		// The title gives the size that was asked for, and only group duels list who was defeated
		if (matchup)
		{
			assert.ok(dm.includes(`(${matchup})`));
			assert.equal(dm.includes('*Defeated:*'), matchup !== '1 v 1');
		}
		// No missing data shows up as text
		for (const text of [dm, player, log])
			assert.doesNotMatch(text, /undefined|NaN/);
		// The sample is meant to show the daily cap: projected before approval, final afterwards
		assert.ok(dm.includes('Projected: ') && dm.includes('Daily cap reached'));
		assert.ok(log.includes('Daily cap reached') && !log.includes('Projected: '));
	});
}

// ── Sample problems ─────────────────────────────────────────────────────

/// Worked out from the participants, and shown as part of their rewards rather than by name
const DERIVED = ['CAPPED', 'PENDING_NPC', 'PENDING_L20'];

for (const type of ['scene', 'duel', 'table'])
{
	test(`problems: the ${type} sample shows every issue a ${type} can have`, async () => {
		const views = await buildViews(type, USER, CHANNEL, { problems: 'all' });
		// Players don't see these, so there is only the DM message
		assert.equal(views.length, 1);
		const text = JSON.stringify(views[0].embeds);
		assert.doesNotMatch(text, /undefined|NaN/);
		// This also fails when a new issue is added to the catalog without sample data
		for (const group of Object.values(ISSUE))
			for (const [key, { name, types }] of Object.entries(group))
				if (!DERIVED.includes(key))
					assert.equal(text.includes(name), types.includes(type), name);
	});
}

test('problems: one severity leaves the others out', async () => {
	// Notes alone don't turn the embed orange, and the scene's usual warnings are gone
	const [notes] = await buildViews('scene', USER, CHANNEL, { problems: 'info' });
	assert.equal(notes.embeds[0].color, undefined);
	assert.ok(!JSON.stringify(notes.embeds).includes('⚠️'));
	// A blocked duel has no winner and no rewards yet
	const [blocked] = await buildViews('duel', USER, CHANNEL, { problems: 'block' });
	const text = JSON.stringify(blocked.embeds);
	assert.ok(text.includes('🛑 No clear winner') && text.includes('*No reward*'));
	assert.ok(!text.includes('Win: ') && !text.includes('Loss: '));
});
