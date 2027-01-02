///
/// Scores a duel: works out what each character earns and writes it on the award, and what they get of it under the daily cap.
/// Only maths: it reads nothing but the award.
///
const { CAP } = require('../../constants.js');
const { calcDuelExp } = require('../../rules/exp.js');
const { calcDuelGold } = require('../../rules/gold.js');
const { calcTeamRewards } = require('../../rules/team.js');

///
/// Fill in everyone's exp and gold. Changes the award it is given.
/// Works in three steps: clear any earlier amounts, check that someone won and someone lost, then write what each has earned.
///   award.meta.draw      true for a draw, from closing (award.js) or from a DM (edit.js). The winner and the loser stay marked, but each gets half of their pool
///   award.participants   the characters, two or more, each with:
///     level
///     hp                 what they had left. Only read with more than two characters (PARTIAL_VICTORY in constants.js)
///     win                true, false, or null while nobody knows who won
///     mult               filled in: the exp as a part of the character's limit (see rules/exp.js)
///     reward.xp.calc     filled in: exp, before the daily limit
///     reward.gp.calc     filled in: gold, before the daily limit
///
function populateDuelRewards(award)
{
	// Everyone, in whichever order they were listed
	const all = award.participants;
	// A duel with nobody to fight is a bug: stop rather than give a wrong amount
	if (all.length < 2)
		throw new TypeError(`Duel maths needs at least 2 characters, got ${all.length}`);

	// Start from nothing, so that working the same award out again can't leave old amounts behind
	for (const p of all)
		setCalcReward(p, 0, 0, 0);

	// Without a winner and a loser, nobody earns anything yet
	const winner = all.find(p => p.win === true), loser = all.find(p => p.win === false);
	if (!winner || !loser)
		return;

	const draw = award.meta?.draw === true;
	// More than two: one side against everyone else
	if (all.length > 2)
	{
		calcTeamRewards(all, draw).forEach(({ xp, gp }, i) => setCalcReward(all[i], calcDuelMult(all[i].level, xp), xp, gp));
		return;
	}

	// A 1v1. Both levels go in: the loser's level decides the amounts, or for a draw DRAW.POOL in constants.js, and each side's own level sets their limit
	const exp = calcDuelExp(winner.level, loser.level, draw), gold = calcDuelGold(winner.level, loser.level, draw);
	// Write each side's amounts on the award
	setCalcReward(winner, exp.winner.mult, exp.winner.xp, gold.winner);
	setCalcReward(loser, exp.loser.mult, exp.loser.xp, gold.loser);
}

///
/// Everyone in a duel, in the order its posts show them, and how it ended.
/// → { sides, winner, loser, draw, isUndecided }. sides has every character: the winning side first, then the others, each in the order of the file. winner
///   and loser are the first of each, which for a 1v1 is both characters. In a draw one is still marked as the winner (setOutcome in award.js, changeOutcome in edit.js). isUndecided is true while nobody
///   knows who won: winner and loser are then only the first two characters. Only a duel that closed by itself can be undecided
///
function getDuelSides({ participants, meta })
{
	const sides = participants.toSorted((a, b) => Number(b.win) - Number(a.win));
	const winner = sides.find(p => p.win === true), loser = sides.find(p => p.win === false);
	const isUndecided = participants.every(p => p.win === null);
	// Edit, Reverse and closing always set both, so this would be a bug
	if (sides.length < 2 || (!isUndecided && !(winner && loser)))
		throw new Error('The award has no winner and loser');
	return { sides, winner: winner ?? sides[0], loser: loser ?? sides[1], draw: meta?.draw === true, isUndecided };
}

/// An amount of exp as a part of the limit for a level, which is what the cap record counts in. Levels 0-2 have a limit of 0, and earn nothing
function calcDuelMult(level, xp)
{
	const limit = CAP.DUEL.EXP[level] ?? 0;
	return limit > 0 ? xp / limit : 0;
}

///
/// What someone gets of the exp they earned in a duel. Used when it is approved (approval.js), and by Calcs (details.js), so the two can't differ.
/// @xp: The exp they earned before the daily cap
/// @counted: What countAwardAgainstCap (capTracker.js) gave back for it: { prevMult, appliedMult }
/// → { xp, total, cap }: what they get, what their day comes to with it, and the most a day can give
///
function calcCappedDuelExp(level, xp, { prevMult, appliedMult })
{
	const limit = CAP.DUEL.EXP[level] ?? 0, earned = calcDuelMult(level, xp);
	// Exp in whole numbers, scaled by how much of what they earned fitted under the cap
	return { xp: earned > 0 ? Math.round(xp * appliedMult / earned) : 0, total: Math.round((prevMult + appliedMult) * limit), cap: limit * CAP.DUEL.DAY_MULT };
}

/// The winners by the standard rule: whoever is still standing, when someone else isn't. In a 1v1 that is one. Used by Edit's Recalculate (edit.js)
/// → a list of participants, or null if all or none of them are standing, as the HP can't tell then
function findWinnersByHp(participants)
{
	const standing = participants.filter(p => p.hp > 0);
	return standing.length > 0 && standing.length < participants.length ? standing : null;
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

module.exports = { populateDuelRewards, getDuelSides, calcDuelMult, calcCappedDuelExp, findWinnersByHp };
