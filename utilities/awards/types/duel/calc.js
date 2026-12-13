///
/// Duel maths (plan §8.1, §8.4). Pure: it reads only the award, so the same award always gives the same amounts.
/// 1v1 only: exp is today's split by the loser's level, and gold is a share of the loser's gold cap. Teams come in D4b.
///
const { CAP } = require('../../constants.js');
const { duelParity } = require('../../rules/exp.js');
const { duelGold } = require('../../rules/gold.js');

/// The steps behind one character's amounts, for the Calcs view. The exp itself is added there, from the mult.
function steps(p, loserLevel, xp, gold)
{
	const raw = CAP.DUEL.PARITY[loserLevel]?.[p.win ? 0 : 1] ?? 0;
	// Only say "held to" when the character's own cap made a difference
	const held = (before, after) => before > after ? `, held to ${after}` : '';
	return {
		'Duel exp': `${raw} for ${p.win ? 'beating' : 'losing at'} level ${loserLevel}${held(raw, xp)}`,
		'Gold': `purse ${gold.purse} × ${gold.share * 100}% = ${gold.uncapped}${held(gold.uncapped, gold.gp)}`,
	};
}

///
/// Work out every character's mult, exp and gold from who won. Until that is known nobody earns anything.
/// Everything is set again each time, because the DMs' changes run this more than once (edits.recalculate).
///
function calculate(award)
{
	const all = award.participants;
	// identify() only lets 1v1 duels through, so anything else is a bug: stop rather than pay a wrong amount
	if (all.length !== 2)
		throw new TypeError(`Duel maths needs exactly 2 characters, got ${all.length}`);

	for (const p of all)
	{
		p.mult = p.reward.xp.calc = p.reward.gp.calc = 0;
		p.calc = {};
	}
	const winner = all.find(p => p.win === true), loser = all.find(p => p.win === false);
	if (!winner || !loser)
		return;

	const exp = duelParity(winner.level, loser.level);
	const gold = duelGold(all.map(p => ({ level: p.level, win: p.win, partial: false, hpCur: p.hp?.cur ?? 0 })));
	all.forEach((p, i) =>
	{
		const { xp, mult } = p.win ? exp.winner : exp.loser;
		p.mult = mult;
		p.reward.xp.calc = xp;
		p.reward.gp.calc = gold[i].gp;
		p.calc = steps(p, loser.level, xp, gold[i]);
	});
}

module.exports = { calculate };
