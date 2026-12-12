/// /awardpreview tests: every sample builds all three views without Discord or the database.
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildViews, MATCHUPS } = require('../../handlers/commands/testcmd_AwardPreview.js');

/// Every sample: a scene, a table, and a duel of each size
const SAMPLES = [['scene'], ['table'], ...MATCHUPS.map(matchup => ['duel', matchup])];

for (const [type, matchup] of SAMPLES)
{
	test(`the ${type} sample${matchup ? ` (${matchup})` : ''} renders all three views`, async () => {
		const views = await buildViews(type, '100000000000000001', '200000000000000001', null, matchup);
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
