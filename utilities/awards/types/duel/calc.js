///
/// Duel maths (plan §8.1, §8.4). Pure: it reads only the award, so the same award always gives the same amounts.
/// 1v1 only: exp is today's split by the loser's level, and gold is a share of the loser's gold cap. Teams come in D4b.
///
const { CAP, SHARE, TYPE } = require('../../constants.js');
const { duelParity } = require('../../rules/exp.js');
const { duelGold, duelGoldCap } = require('../../rules/gold.js');
const { unitCap } = require('../../rules/caps.js');

/// The steps behind one character's amounts, as { label: text }: the pool × their share of it = the amount
function describe(p, loserLevel, xp, gold)
{
	const raw = CAP.DUEL.PARITY[loserLevel]?.[p.win ? 0 : 1] ?? 0;
	const pool = unitCap(TYPE.DUEL, loserLevel), share = poolShare(p);
	// The exp comes from a table, not from this sum. They agree apart from rounding, except for the loser at level 19:
	// show both there, rather than a sum that doesn't add up.
	const exact = pool * share;
	const sum = Math.abs(exact - raw) < 1 ? raw : `${exact}, but ${raw} in the exp table`;
	// Only say "held to" when the character's own cap made a difference
	const held = (before, after) => before > after ? `, held to ${after}` : '';
	return {
		'Exp': `${pool} × ${share * 100}% = ${sum}${held(raw, xp)}`,
		'Gold': `${gold.purse} × ${gold.share * 100}% = ${gold.uncapped}${held(gold.uncapped, gold.gp)}`,
	};
}

///
/// Work out the whole duel from who won, without changing the award. Until the winner is known nobody earns anything.
/// → per character, in the same order: { mult, xp, gp, steps }
///
function work(award)
{
	const all = award.participants;
	// identify() only lets 1v1 duels through, so anything else is a bug: stop rather than pay a wrong amount
	if (all.length !== 2)
		throw new TypeError(`Duel maths needs exactly 2 characters, got ${all.length}`);

	const winner = all.find(p => p.win === true), loser = all.find(p => p.win === false);
	if (!winner || !loser)
		return all.map(() => ({ mult: 0, xp: 0, gp: 0, steps: {} }));

	const exp = duelParity(winner.level, loser.level);
	const gold = duelGold(all.map(p => ({ level: p.level, win: p.win, partial: false, hpCur: p.hp?.cur ?? 0 })));
	return all.map((p, i) =>
	{
		const { xp, mult } = p.win ? exp.winner : exp.loser;
		return { mult, xp, gp: gold[i].gp, steps: describe(p, loser.level, xp, gold[i]) };
	});
}

/// Set every character's mult, exp and gold. All of them are set again each time, because the DMs' changes run this more
/// than once (edits.recalculate).
function calculate(award)
{
	work(award).forEach(({ mult, xp, gp }, i) =>
	{
		const p = award.participants[i];
		p.mult = mult;
		p.reward.xp.calc = xp;
		p.reward.gp.calc = gp;
	});
}

/// Every character's steps for the Calcs view. They aren't saved in the award: this works them out when a DM asks.
function steps(award)
{
	return work(award).map(result => result.steps);
}

/// The pools everyone's amounts are a share of, for the top of the Calcs view. They come from the losing character's level,
/// so there are none until the winner is known (null).
function calcSummary(award)
{
	const loser = award.participants.find(p => p.win === false);
	if (!loser)
		return null;
	return `Exp pool: \`${unitCap(TYPE.DUEL, loser.level)}\` · Gold pool: \`${duelGoldCap(loser.level)}\`\n`
		 + `-# From the losing side: ${loser.char} (${loser.level})`;
}

///
/// The part of the duel's reward pool that a character's result is worth: 0.75 for the winner, 0.25 for the loser. Null until
/// the winner is known. It is the share before anyone is held to their own cap. 1v1 only: in a team it is split further (D4b).
///
function poolShare(p)
{
	if (p.win === null)
		return null;
	return p.win ? SHARE.VICTOR : SHARE.DEFEAT;
}

module.exports = { calculate, steps, calcSummary, poolShare };
