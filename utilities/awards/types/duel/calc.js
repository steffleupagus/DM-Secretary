///
/// Scores a duel: works out what each character earns and writes it on the award.
/// Only maths: it reads nothing but the award.
///
const { duelExp } = require('../../rules/exp.js');
const { duelGold } = require('../../rules/gold.js');

///
/// Fill in both characters' exp and gold. Changes the award it is given.
///   award.participants   the two characters, each with:
///     level
///     win                true, false, or null while nobody knows who won
///     mult               filled in: the exp as a part of the character's limit (see rules/exp.js)
///     reward.xp.calc     filled in: exp, before the daily limit
///     reward.gp.calc     filled in: gold, before the daily limit
///
function calculate(award)
{
	const all = award.participants;
	// Only 1v1 duels are supported, so anything else is a bug: stop rather than give a wrong amount
	if (all.length !== 2)
		throw new TypeError(`Duel maths needs exactly 2 characters, got ${all.length}`);

	// Start from nothing, so that working the same award out again can't leave old amounts behind
	for (const p of all)
		setReward(p, 0, 0, 0);

	// Without a winner and a loser, nobody earns anything yet
	const winner = all.find(p => p.win === true), loser = all.find(p => p.win === false);
	if (!winner || !loser)
		return;

	const exp = duelExp(winner.level, loser.level), gold = duelGold(winner.level, loser.level);
	setReward(winner, exp.winner.mult, exp.winner.xp, gold.winner);
	setReward(loser, exp.loser.mult, exp.loser.xp, gold.loser);
}

/// Write one character's amounts
function setReward(p, mult, xp, gp)
{
	p.mult = mult;
	p.reward.xp.calc = xp;
	p.reward.gp.calc = gp;
}

module.exports = { calculate };
