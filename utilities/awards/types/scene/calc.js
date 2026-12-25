///
/// Works out what each character in a scene earns. Only maths: it changes nothing, and needs no Discord or database.
///
const { LEVEL, MULT, ROLEPLAY } = require('../../constants.js');
const { calcSceneExp } = require('../../rules/exp.js');
const { calcRoleplayMult } = require('../../rules/mult.js');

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

module.exports = { calcSceneRewards };
