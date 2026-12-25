///
/// Scores a duel: works out what each character earns and writes it on the award.
/// Only maths: it reads nothing but the award.
///
const { calcDuelExp } = require('../../rules/exp.js');
const { calcDuelGold } = require('../../rules/gold.js');

///
/// Fill in both characters' exp and gold. Changes the award it is given.
/// Works in three steps: clear any earlier amounts, find the winner and the loser, then write what each has earned.
///   award.meta.draw      true if a DM made it a draw (edit.js). The winner and the loser stay marked, but share equally
///   award.participants   the two characters, each with:
///     level
///     win                true, false, or null while nobody knows who won
///     mult               filled in: the exp as a part of the character's limit (see rules/exp.js)
///     reward.xp.calc     filled in: exp, before the daily limit
///     reward.gp.calc     filled in: gold, before the daily limit
///
function populateDuelRewards(award)
{
	// Both characters, in whichever order they were listed
	const all = award.participants;
	// Only 1v1 duels are supported, so anything else is a bug: stop rather than give a wrong amount
	if (all.length !== 2)
		throw new TypeError(`Duel maths needs exactly 2 characters, got ${all.length}`);

	// Start from nothing, so that working the same award out again can't leave old amounts behind
	for (const p of all)
		setCalcReward(p, 0, 0, 0);

	// Without a winner and a loser, nobody earns anything yet
	const winner = all.find(p => p.win === true), loser = all.find(p => p.win === false);
	if (!winner || !loser)
		return;

	// Both levels go in, because the loser's level decides the amounts and each side's own level sets their limit
	const draw = award.meta?.draw === true;
	const exp = calcDuelExp(winner.level, loser.level, draw), gold = calcDuelGold(winner.level, loser.level, draw);
	// Write each side's amounts on the award
	setCalcReward(winner, exp.winner.mult, exp.winner.xp, gold.winner);
	setCalcReward(loser, exp.loser.mult, exp.loser.xp, gold.loser);
}

/// The winner by the standard rule: the only character still standing. Used by Edit's Recalculate
/// (edit.js)
/// → one of the participants, or null if both or neither are standing, as the HP can't tell then
function findLastStanding(participants)
{
	const standing = participants.filter(p => p.hp > 0);
	return standing.length === 1 ? standing[0] : null;
}

/// Write one character's amounts.
/// Every calculated amount goes through here, so clearing and filling in always cover the same three values. An amount set by
/// hand (reward.xp.override) isn't calculated, so it is left alone here: edit.js clears it when the winner or a level changes.
function setCalcReward(p, mult, xp, gp)
{
	p.mult = mult;
	p.reward.xp.calc = xp;
	p.reward.gp.calc = gp;
}

module.exports = { populateDuelRewards, findLastStanding };
