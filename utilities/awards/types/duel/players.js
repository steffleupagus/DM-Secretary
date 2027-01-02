///
/// Finds out whose character someone in a duel is. Avrae's initiative only has names, and it pings a player only when their turn starts, so a name
/// that several players use isn't always clear. Only looks: asks nobody and changes nothing.
/// Used by funcsDuel.js while a duel is being closed, and by award.js once it is settled, so that both give the same player.
///
const LevelUtils = require('../../../levelUtils.js');

///
/// Find the level record of someone in a duel.
///   With a known player   only that player's own record. Nobody else's is used, or the exp could go to the wrong person
///   Without one           the only record with that name. If there are several, that of the one player who wrote in the duel's roleplay. If none of
///                         them wrote any, it is taken for a companion or a monster that happens to have a character's name
/// @name, @user: The name in the initiative and the player's id, or 0 if they never had a turn
/// @rpData: The duel's roleplay by player id, or null if nobody wrote any, or if it is settled already
/// → { record, candidates }
///     record       { user, level }, or null if this isn't a character, or it isn't clear whose
///     candidates   if it isn't clear, the records it could be, one for each player. Otherwise empty
///
async function findDuelCharacter({ name, user }, rpData = null)
{
	// Only records that can be used, and only the first of each player
	const all = (await LevelUtils.findLevelData({ name })).filter(record => record.user && record.level);
	const records = all.filter((record, i) => all.findIndex(other => other.user === record.user) === i);

	if (user)
		return { record: records.find(record => record.user === user) ?? null, candidates: [] };
	if (records.length <= 1)
		return { record: records[0] ?? null, candidates: [] };

	// Several players have a character with this name. Without any roleplay, it could be any of them
	const writers = rpData ? records.filter(record => rpData[record.user]?.posts > 0) : records;
	return writers.length > 1 ? { record: null, candidates: writers } : { record: writers[0] ?? null, candidates: [] };
}

module.exports = { findDuelCharacter };
