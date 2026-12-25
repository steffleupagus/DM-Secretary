///
/// Makes the award for a duel that is about to be closed, from what /duel has read and the players have confirmed (funcsDuel.js). Looks up
/// everyone's level once more, as it may have changed meanwhile, and works out what each character earns. funcsDuel.js puts the award on
/// the approval post. Without one, the duel stays open.
///
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const LevelUtils = require('../../../levelUtils.js');
const { THUMB } = require('../../constants.js');
const { Refusal } = require('../../errors.js');
const { checkAward, createAward, createDuelCharacter } = require('../../record.js');
const { reportFault } = require('../../report.js');
const { DEBUG_FILE_NAME, createJsonAttachment } = require('../../awardFile.js');
const time = require('../../time.js');
const { populateDuelRewards } = require('./calc.js');

/// What whoever closes a duel is told when something broke. A refusal has its own reason
const DUEL_FAULT_TEXT = 'Something went wrong while working out the exp.';

///
/// Make the award. Nothing has been posted in the duel's channels yet. Never throws: whatever goes wrong is posted in the debug channel.
/// Works in two steps: put the characters in an award, then work out the exp and gold. If one breaks, the error post says which it was.
/// @client: The Discord client
/// @duel: The duel as it was confirmed: { channel, id, logDate, rounds, combatants, winner, loser }. id is its initiative post, and
///   combatants is everyone in the initiative: [{ name, user, hp, maxHp }]
/// @details: The roleplay: { rp, roleplay }, see addDuelDetails
/// → one of these three. The last two say why there is no award, in plain words for whoever closed the duel:
///     { award }
///     { changed }   a level changed since the players confirmed. Nothing is wrong: the duel only has to be closed again
///     { problem }   the duel was refused, or something broke. The debug channel has been told more by then
///
async function createDuelAward(client, duel, details)
{
	// Kept outside the try, so that an error post can say how far it got and attach the award if there is one
	let award = null, step = 'characters';
	try
	{
		award = createAward({ type: 'duel', sources: [{ channel: duel.channel, start: duel.id }] });
		await addDuelCharacters(award, duel);
		// Both stop here with a refusal if something is wrong
		checkParticipants(award);
		setOutcome(award, duel);
		const changed = findNewLevels(award, duel);
		if (changed)
			return { changed };
		step = 'score';
		// Fill in each character's exp and gold
		populateDuelRewards(award);
		return { award: checkAward(addDuelDetails(award, duel, details)) };
	}
	catch (error)
	{
		// The duel breaks one of the rules. Nothing broke, so there is no call stack to show, only the reason
		if (error instanceof Refusal)
		{
			await postDuelRefusal(client, duel, error);
			return { problem: error.message };
		}
		// Anything else means that something broke
		await reportFault(error, { client, type: 'duel', channel: duel.channel, step, award, data: duel });
		return { problem: DUEL_FAULT_TEXT };
	}
}

///
/// Put the duel's characters in the award, with the level they have on record now. Everyone without one is only listed by name: those
/// are companions, summons and monsters, or a character who was never set up.
///
async function addDuelCharacters(award, { rounds, combatants })
{
	award.meta.rounds = Number(rounds);
	// Kept for looking into problems
	award.meta.leftOut = [];
	for (const { name, user, hp, maxHp } of combatants)
	{
		// The player is 0 if the combatant never had a turn. getLevelData then searches by name alone
		const data = await LevelUtils.getLevelData({ name, user });
		// The player on record is used, because the messages may not have shown one
		if (data?.user && data.level)
			award.participants.push(createDuelCharacter({ user: data.user, char: name, level: data.level, hp: Number(hp), maxHp: Number(maxHp) }));
		else
			award.meta.leftOut.push(name);
	}
}

///
/// Refuse anything but two characters with a player each, because the duel maths only covers 1v1. /duel has checked this already, but
/// someone may have got a level, or lost it, since then.
/// @award: The award so far. It goes along with the refusal, so the debug channel shows who was found
///
function checkParticipants(award)
{
	const { participants, meta } = award;
	// Counts each player once, so one player with both characters counts as 1
	const players = new Set(participants.map(p => p.user));
	if (participants.length === 2 && players.size === 2)
		return;
	// Say who was found and who wasn't, so the reason shows what to fix
	const found = participants.map(p => `${p.char} (${p.level}, <@${p.user}>)`).join(', ') || 'nobody';
	throw new Refusal('DUEL_PARTICIPANTS', 'A duel needs exactly 2 characters, played by 2 different players.\n'
		+ `Found: ${found}\nNo level on record: ${meta.leftOut.join(', ') || 'nobody'}`, award);
}

///
/// Mark the confirmed winner and loser. Refuses the duel if one of them isn't in the award with the same player, rather than give the
/// exp to someone else.
///
function setOutcome(award, { winner, loser })
{
	for (const [side, win] of [[winner, true], [loser, false]])
	{
		const found = award.participants.find(p => p.user === side.uid && p.char === side.char);
		if (!found)
			throw new Refusal('DUEL_CHANGED', `${side.char} isn't on record for <@${side.uid}> any more.`, award);
		found.win = win;
	}
}

///
/// Find levels that changed since the players confirmed. The levels are looked up again for the award, so one that was updated with
/// !xp while the players were being asked would give other exp than the one they saw.
/// @award: The award, with the levels as they are now. setOutcome has made sure that it has both characters
/// @duel: What was confirmed, with a winner and a loser
/// → what changed, in plain words, or null if both levels are the same
///
function findNewLevels(award, { winner, loser })
{
	const changes = [];
	for (const side of [winner, loser])
	{
		const { level } = award.participants.find(p => p.user === side.uid);
		if (level !== side.level)
			changes.push(`- ${side.char}: level \`${side.level}\` → \`${level}\``);
	}
	return changes.length > 0 ? `A level changed while the duel was being closed.\n${changes.join('\n')}` : null;
}

///
/// Add the rest, so that the award holds everything the approval post shows.
///   duel.logDate         when the duel was closed. The daily limit goes by this day. funcsDuel.js keeps it on the server
///                        clock, and the award keeps it as the real time
///   details.rp           how much each player wrote, by player id: { posts, length }
///   details.roleplay     where the roleplay starts: { channel, start }, both ids
/// The transcript isn't posted yet. funcsDuel.js fills in the id of its first post afterwards. It stays null for a test
/// → the same award
///
function addDuelDetails(award, duel, { rp, roleplay })
{
	award.loggedAt = time.fromServerClock(duel.logDate);
	Object.assign(award.sources[0], { roleplay, transcript: null });
	for (const p of award.participants)
		p.rp = rp[p.user] ?? null;
	return award;
}

///
/// Tell the debug channel that a duel was refused: the reason, and everything known up to then. If that fails too, report it.
/// @refusal: Its code, its reason, and the award as far as it got, or null if it was refused before there was one
/// Attaches that award as award.json, and the duel as it was confirmed as data.json
///
async function postDuelRefusal(client, duel, { code, message, award })
{
	try
	{
		const channel = await client.channels.fetch(config.debug.duel);
		await channel.send({
			embeds: [{
				title: `${config.emoji.no} Duel refused: ${code}`,
				thumbnail: { url: THUMB.DUEL },
				description: `<#${duel.channel}> · Not closed: the duel stays open\n\n${message}`,
			}],
			files: [...(award ? [createJsonAttachment(award)] : []), createJsonAttachment(duel, DEBUG_FILE_NAME)],
			allowedMentions: { parse: [] },		// Names are for reading: never ping anyone
		});
	}
	catch (error) { await reportFault(error, { client, type: 'duel', channel: duel.channel, step: 'post', data: duel }); }
}

module.exports = { createDuelAward };
