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
///   2. All words of one name are in the other, such as "Corin" and "Corin Vale": that one. Nobody has to be asked, if it is just one character
///      and not a single word of a longer name, such as "Ash" for "Ash Golem", who may be someone else
///   3. The name is the start or end of a word in a character's name, such as "Des" and "Desdemona": that one
///   4. As rule 2, but a title is all they share, such as "Lady" and "Lady Vale", and it is just one character: that one
///   5. A character's name is close enough: that one
///   6. The player has only one character: that one
///   7. Nobody, so it is an NPC
/// If several characters fit rule 2 or 3, it is the one with the highest rating. If that is a draw, the rule is passed over.
/// @name: What they posted as
/// @characters: The player's characters: [{ name, level }]
/// → { match, isSure, isPartial, other, ranked }
///     match      the character, or null if it is nobody
///     isSure     whether nobody has to be asked, by the first two rules
///     isPartial  whether it is sure by rule 2, which the DMs are told
///     other      the name of the next closest character, if only the rating decided between several by rule 2 or 3. Otherwise null
///     ranked     all of the player's characters with their rating, from 0 to 1: match first, and then the closest: [{ name, level, rating }]
///
function matchCharacter(name, characters)
{
	const ranked = rankNames(name, characters.map(one => one.name)).map(({ name, score, ...words }) =>
		({ name, level: characters.find(one => one.name === name).level, rating: score, ...words }));
	const [closest] = ranked, sameWords = ranked.filter(one => one.hasSameWords);
	const sameNames = sameWords.filter(one => !one.isTitleOnly), longForms = ranked.filter(one => one.isShort);
	// The closest of some characters, who are in the order of ranked. null if there is none, or if the first two are equally close
	const pickClosest = ([first, second]) => first && first.rating !== second?.rating ? first : null;

	let match = null, isSure = false, isPartial = false, other = null;
	if (closest?.rating >= ROLEPLAY.NAME_MATCH.SURE)
	{
		match = closest;
		isSure = true;
	}
	else if (pickClosest(sameNames))
	{
		match = pickClosest(sameNames);
		// With several, the rating is only a tiebreaker, so somebody is still asked
		isSure = isPartial = sameNames.length === 1 && !match.hasExtraWords;
		other = sameNames[1]?.name ?? null;
	}
	else if (pickClosest(longForms))
	{
		match = pickClosest(longForms);
		other = longForms[1]?.name ?? null;
	}
	else if (sameWords.length === 1)
		match = sameWords[0];
	else if (closest?.rating >= ROLEPLAY.NAME_MATCH.LIKELY || ranked.length === 1)
		match = closest;

	const clean = ({ name, level, rating }) => ({ name, level, rating });
	return { match: match && clean(match), isSure, isPartial, other, ranked: [...(match ? [match] : []), ...ranked.filter(one => one !== match)].map(clean) };
}

module.exports = { matchCharacter };
