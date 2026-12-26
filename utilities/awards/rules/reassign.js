///
/// What an NPC's roleplay is worth to the character who gets its exp. Only maths: no Discord, no database.
///
const { calcRoleplayMult } = require('./mult.js');
const { truncateFloat } = require('./round.js');

///
/// The multiplier that an NPC adds for a character. If the character earned something in the same scene, the roleplay is put together and only
/// the difference counts. Two multipliers can't simply be added up, because more roleplay earns less and less.
/// Example: the character and the NPC both earned 1 on the same day. Together that is still at most 1 for a day, so the NPC adds 0.
/// @npc: The NPC's roleplay: { length, dates }, how much was written and on which days
/// @others: The roleplay the character already got exp for: their own and that of NPCs given to them earlier, in a list. Can be empty
/// @settings: The numbers for the kind of session, such as MULT.SCENE
///
function calcAddedMult(npc, others, settings)
{
	const before = others.length > 0 ? calcMergedMult(others, settings) : 0;
	const after = calcMergedMult([...others, npc], settings);
	// Multipliers go in steps of 0.1. The 0.001 keeps a tiny error of the subtraction, such as 0.29999, from losing one
	return Math.max(0, truncateFloat(after - before + 0.001, 1));
}

/// The multiplier of several pieces of roleplay together: the lengths are added up, and a day that is in more than one counts once
function calcMergedMult(pieces, settings)
{
	const length = pieces.reduce((sum, rp) => sum + rp.length, 0);
	return calcRoleplayMult(length, new Set(pieces.flatMap(rp => rp.dates)).size, settings);
}

module.exports = { calcAddedMult };
