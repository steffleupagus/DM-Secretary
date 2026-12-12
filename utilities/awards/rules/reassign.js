///
/// NPC / Level 20 reassignment maths (plan §8.3). Pure.
///
/// A pending NPC or Level 20 entry can go to another of the player's characters (levels 3-20) or be taken as RPP.
/// Every reward kind is recalculated at the target's level from the moved mult (§16.13). If the target already
/// earned in the same award, the RP is merged rather than the mults added (today's funcsScene.handleNPC): the hybrid
/// curve isn't linear, so adding two mults would overpay. Keep (Level 20 only) needs no maths: the entry's own
/// rewards stand. Duels can't be reassigned (§16.3).
///
const { REWARD_KINDS, KIND, LEVEL, TYPE } = require('../constants.js');
const { floorTo } = require('./round.js');
const { hybrid } = require('./mult.js');
const { expFromMult } = require('./exp.js');
const { tableReward } = require('./gold.js');
const { rppFromMult } = require('./caps.js');

/// Throw unless rp carries the per-day list the merge needs (length, posts and dates)
function assertRp(rp, which)
{
	if (!rp || !Number.isFinite(rp.length) || !Number.isFinite(rp.posts) || !Array.isArray(rp.dates))
		throw new TypeError(`${which} rp needs length, posts and dates`);
}

///
/// Combine two entries' RP (today's consolidateData): lengths and posts add up, and the days are the distinct
/// dates either entry posted on (the same day twice counts once).
/// rp: { length, posts, dates: [day, …] } → { length, posts, dates, days }
///
function mergeRp(a, b)
{
	assertRp(a, 'first');
	assertRp(b, 'second');
	// Keep the first entry's dates in order, then add the second entry's new ones
	const dates = [...a.dates, ...b.dates.filter(d => !a.dates.includes(d))];
	return { length: a.length + b.length, posts: a.posts + b.posts, dates, days: dates.length };
}

///
/// The extra mult a target character gets when an entry's RP is merged into the target's own RP in this award.
/// Mirrors handleNPC: mult(merged RP) − mult(target's RP), cut to 1 decimal after adding 0.001 (so a float like
/// 0.29999 still counts as 0.3), and never negative.
///   sourceRp  the NPC / Level 20 entry's RP
///   targetRp  the target's own RP in this award, or null if the target didn't take part
///   settings  MULT.SCENE or MULT.TABLE
/// → { before, after, mult }: the target's mult before and after the merge, and the difference to award
///
function mergeMult(sourceRp, targetRp, settings)
{
	assertRp(sourceRp, 'source');
	// Target not in the award: it had nothing, and the merge is just the source's own RP
	const merged = targetRp ? mergeRp(targetRp, sourceRp) : { ...sourceRp, days: sourceRp.dates.length };
	const before = targetRp ? hybrid(targetRp.length, targetRp.dates.length, settings) : 0;
	const after = hybrid(merged.length, merged.days, settings);
	return { before, after, mult: Math.max(0, floorTo(after - before + 0.001, 1)) };
}

///
/// Every non-RPP reward kind the type pays, at `level` for `mult` (§16.13).
/// Table gold and loot are null until their tables exist (§16.11); the caller turns that into AWARD.NO_REWARD_TABLE.
/// → e.g. scene { xp } · table { xp, gp, lp }
///
function rewardsAt(type, level, mult)
{
	// Duels aren't reassignable, so there is no duel rule here (and duel gold depends on the outcome, not a mult)
	if (type === TYPE.DUEL)
		throw new TypeError('Duel awards cannot be reassigned (§16.3)');
	const rewards = {};
	for (const kind of REWARD_KINDS[type] ?? [])
	{
		// RPP isn't recalculated by level; it comes from overflow or Take RPP
		if (kind === KIND.RPP)
			continue;
		rewards[kind] = kind === KIND.XP ? expFromMult(type, level, mult) : tableReward(kind, level, mult);
	}
	return rewards;
}

///
/// Assign an entry to a character: work out the mult that moves and the rewards it buys at the target's level.
///   type      'scene' or 'table'
///   sourceRp  the entry's RP ({ length, posts, dates })
///   target    { level, rp }: rp is the target's own RP in this award, or null if it didn't take part
///   settings  MULT.SCENE or MULT.TABLE
/// → { mult, rewards, merge }  (merge is the before/after detail for the Calcs view)
///
function toCharacter(type, sourceRp, target, settings)
{
	// Only characters that can earn are targets: levels 3-20 (§16.18)
	if (!(Number.isInteger(target?.level) && target.level >= LEVEL.MIN_TARGET && target.level <= LEVEL.MAX_TARGET))
		throw new TypeError(`Assign target must be level ${LEVEL.MIN_TARGET}-${LEVEL.MAX_TARGET}, got ${target?.level}`);
	// The mult that moves: the merge difference if the target also took part, otherwise the entry's own mult.
	// Both go through mergeMult, so both are cut to 1 decimal exactly as handleNPC does today.
	const merge = mergeMult(sourceRp, target.rp ?? null, settings);
	return { mult: merge.mult, rewards: rewardsAt(type, target.level, merge.mult), merge };
}

/// Take RPP: the entry's mult paid as RPP (1000 per mult, rounded to 10), charged to no cap
function takeRpp(mult)
{
	return rppFromMult(mult);
}

module.exports = { mergeRp, mergeMult, rewardsAt, toCharacter, takeRpp };
