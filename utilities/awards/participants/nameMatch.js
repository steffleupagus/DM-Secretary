///
/// Decides which of a player's characters someone posted as. Used when a scene is closed (roleplay.js), and for the Default button in Edit
/// (types/scene/edit.js), so that both go by the same limits: ROLEPLAY.NAME_MATCH in constants.js.
/// How alike two names are is worked out by rankNames in charMatchUtils.js, which knows nothing about awards.
///
const { ROLEPLAY } = require('../constants.js');
const { rankNames } = require('../../charMatchUtils.js');

///
/// Find the character that a name stands for. The first rule that fits decides:
///   1. A character's name is almost the same: that one, and nobody has to be asked
///   2. All words of one name are in the other, such as "Corin" and "Corin Vale", for just one character: that one
///   3. A character's name is close enough: that one
///   4. The player has only one character: that one
///   5. Nobody, so it is an NPC
/// @name: What they posted as
/// @characters: The player's characters: [{ name, level }]
/// → { match, isSure, ranked }
///     match    the character, or null if it is nobody
///     isSure   whether it was the first rule
///     ranked   all of the player's characters with their rating, from 0 to 1: match first, and then the closest: [{ name, level, rating }]
///
function matchCharacter(name, characters)
{
	const ranked = rankNames(name, characters.map(one => one.name)).map(({ name, score, hasSameWords }) =>
		({ name, level: characters.find(one => one.name === name).level, rating: score, hasSameWords }));
	const [closest] = ranked, sameWords = ranked.filter(one => one.hasSameWords);

	const isSure = closest?.rating >= ROLEPLAY.NAME_MATCH.SURE;
	let match = null;
	if (isSure)
		match = closest;
	else if (sameWords.length === 1)
		match = sameWords[0];
	else if (closest?.rating >= ROLEPLAY.NAME_MATCH.LIKELY || ranked.length === 1)
		match = closest;

	const clean = ({ name, level, rating }) => ({ name, level, rating });
	return { match: match && clean(match), isSure, ranked: [...(match ? [match] : []), ...ranked.filter(one => one !== match)].map(clean) };
}

module.exports = { matchCharacter };
