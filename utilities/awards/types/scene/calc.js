///
/// Works out what each character in a scene earns, before and after the daily cap. Only maths: it changes nothing, and needs no Discord or database.
///
const { CAP, LEVEL, MULT, ROLEPLAY } = require('../../constants.js');
const { calcSceneExp } = require('../../rules/exp.js');
const { calcRoleplayMult } = require('../../rules/mult.js');
const { roundToStep } = require('../../rules/round.js');

///
/// What everyone earns, before the daily cap.
/// @characters: The characters from participants/roleplay.js, with their names merged. Their xp isn't used
/// → one for each character: { user, char, level, mult, xp, rpp }
///     level   LEVEL.NPC or LEVEL.SKIP if they earn no exp. Someone who wrote too little is skipped
///     mult    the multiplier for their roleplay
///     xp      exp, for a character with a level
///     rpp     RPP, for an NPC whose player has no character to give the exp to. For other NPCs the player chooses later
///
function calcSceneRewards(characters)
{
	return characters.map(({ user, char, level: known, rp, rpp: takesRpp }) =>
	{
		const mult = calcRoleplayMult(rp.length, rp.days, MULT.SCENE);
		const level = mult > 0 ? known : LEVEL.SKIP;
		return {
			user, char, level, mult,
			xp: level > 0 ? calcSceneExp(level, mult) : 0,
			rpp: level === LEVEL.NPC && takesRpp ? mult * ROLEPLAY.RPP_MULT : 0,
		};
	});
}

///
/// What someone gets of the exp they earned, for the exp log post.
/// @xp, @mult: The exp they earned before the daily cap, and its multiplier
/// @counted: What countAwardAgainstCap (capTracker.js) gave back for it: { prevMult, appliedMult }
/// → { xp, total, cap }: what they get, what their day comes to with it, and the most a day can give
///
function calcCappedExp(level, xp, mult, { prevMult, appliedMult })
{
	const { EXP, DAY_MULT, ROUND_TO } = CAP.SCENE;
	const limit = EXP[level];
	// The exp is scaled by how much of what they earned fitted under the cap
	return { xp: mult > 0 ? roundToStep(xp * appliedMult / mult, ROUND_TO) : 0, total: roundToStep((prevMult + appliedMult) * limit, ROUND_TO), cap: limit * DAY_MULT };
}

///
/// The RPP for exp that doesn't fit under the daily cap: as much as an NPC gets for the same multiplier. There is no limit to it.
/// Example: 2.5 of the day's 3 were used, and the scene earns 1. Half of that fits, so the other half gives 500 RPP.
/// @mult: The multiplier they earned
/// @counted: What countAwardAgainstCap gave back for it, with appliedMult: how much of it fitted
///
function calcOverCapRpp(mult, { appliedMult })
{
	return roundToStep((mult - appliedMult) * ROLEPLAY.RPP_MULT, CAP.SCENE.ROUND_TO);
}

module.exports = { calcSceneRewards, calcCappedExp, calcOverCapRpp };
