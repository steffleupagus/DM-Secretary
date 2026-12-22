///
/// Reads a finished duel from Discord and turns it into an award: who fought, at what level, and who won.
/// Finding and reading Avrae's messages is left to funcsDuel.js, so the live bot and this file can't read a duel differently.
///
const DuelUtils = require('../../../funcsDuel.js');
const LevelUtils = require('../../../levelUtils.js');
const { createAward, createParticipant } = require('../../record.js');
const { Refusal } = require('../../errors.js');
const { lastStanding } = require('./calc.js');

///
/// Read a duel that the live bot has already closed. Only looks: posts nothing and saves nothing.
/// Works in four steps: find the duel's messages, sort the characters from everyone else, check that it was a 1v1, then
/// mark who won.
/// @channel: The duel's mechanics channel
/// @startId: The id of the initiative post it starts with
/// @knownWinner: { user, char } of the winner the live bot settled on. Only used if the HP doesn't show who won
/// → an award with both characters, but no rewards yet. Throws a Refusal if the duel can't be awarded
///
async function readDuel({ channel, startId, knownWinner })
{
	// Find the initiative post, then let the live bot's reader go through the duel's messages from there
	const start = await channel.messages.fetch(startId);
	const duel = await DuelUtils.getDuelData(channel, start);
	if (!duel)
		throw new Refusal('DUEL_NONE', 'No finished duel starts at that message.');

	// Start an empty award that says which duel it is for
	const award = createAward({ type: 'duel', sources: [{ channel: channel.id, start: startId }] });
	award.meta.rounds = Number(duel.rounds);
	// Everyone in the initiative who isn't a known character, for looking into problems
	award.meta.leftOut = [];
	// Sort everyone in the initiative: characters go into the award, and the rest are only listed by name
	for (const combatant of Object.values(duel.characters))
	{
		const participant = await identify(combatant);
		if (participant)
			award.participants.push(participant);
		else
			award.meta.leftOut.push(combatant.name);
	}

	// Stops here with a refusal if this wasn't a 1v1
	checkParticipants(award);
	setWinner(award.participants, knownWinner);
	return award;
}

///
/// Turn a combatant into a character, or return null if it has no level on record. Those without one are companions,
/// summons and monsters, or a character who was never set up.
///
async function identify({ name, user, hp, maxHp })
{
	// The player is 0 if the combatant never had a turn. getLevelData then searches by name alone
	const data = await LevelUtils.getLevelData({ name, user });
	// No player or no level on record, so not a character that can earn anything
	if (!data?.user || !data.level)
		return null;
	// Use the player on record, because the messages may not have shown one
	return createParticipant({ user: data.user, char: name, level: data.level, hp: Number(hp), maxHp: Number(maxHp) });
}

/// Refuse anything but two characters with a player each, because the duel maths only covers 1v1
/// @award: The award so far. It goes along with the refusal, so the debug channel shows who was found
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
/// Mark who won and who lost. The winner is the only one still standing. If both or neither are, the HP can't tell, so use
/// the known winner. If that isn't one of the two, nobody is marked, and the maths gives nobody anything.
///
function setWinner(participants, knownWinner)
{
	const winner = lastStanding(participants)
		?? participants.find(p => p.user === knownWinner?.user && p.char === knownWinner?.char);
	if (!winner)
		return;
	// Exactly one character gets true, and the other gets false
	for (const p of participants)
		p.win = p === winner;
}

module.exports = { readDuel };
