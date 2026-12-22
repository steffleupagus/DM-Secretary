///
/// Makes the award for a duel that is about to be closed: reads it from its messages, checks that it is still the duel that was
/// confirmed, and works out what each character earns. funcsDuel.js puts the award on the approval post. Without one, the duel stays
/// open, and the debug channel hears why.
///
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const { THUMB } = require('../../constants.js');
const { Refusal } = require('../../errors.js');
const { checkAward } = require('../../record.js');
const { reportFault } = require('../../report.js');
const { DATA_FILE, toFile } = require('../../store.js');
const time = require('../../time.js');
const { calculate } = require('./calc.js');
const { readDuel } = require('./read.js');

/// What whoever closes a duel is told when something broke. A refusal has its own reason
const FAULT = 'Something went wrong while working out the exp.';

///
/// Make the award. Nothing has been posted in the duel's channels yet. Never throws: whatever goes wrong is posted in the debug channel.
/// Works in two steps: read the duel's messages, then work out the exp and gold. If one breaks, the error post says which it was.
/// @client: The Discord client
/// @duel: The duel as funcsDuel.js worked it out: { channel, id, logDate, winner, loser }
/// @details: What isn't read here: { rp, roleplay }, see addDetails
/// → { award }, or { problem } if the duel is refused or something breaks: why, in plain words for whoever closed it. The debug
///   channel has been told more by then
///
async function awardDuel(client, duel, details)
{
	// Kept outside the try, so that an error post can say how far it got and attach the award if there is one
	let award = null, step = 'read';
	try
	{
		const { channel: id, winner } = duel;
		const channel = await client.channels.fetch(id);
		// The confirmed winner is only used if the HP can't decide
		award = await readDuel({ channel, startId: duel.id, knownWinner: { user: winner.uid, char: winner.char } });
		checkConfirmed(award, duel);
		step = 'score';
		// Fill in each character's exp and gold
		calculate(award);
		return { award: checkAward(addDetails(award, duel, details)) };
	}
	catch (error)
	{
		// The duel breaks one of the rules. Nothing broke, so there is no call stack to show, only the reason
		if (error instanceof Refusal)
		{
			await postRefusal(client, duel, error);
			return { problem: error.message };
		}
		// Anything else means that something broke
		await reportFault(error, { client, type: 'duel', channel: duel.channel, step, award, data: duel });
		return { problem: FAULT };
	}
}

///
/// Refuse the duel if it isn't what was confirmed any more: the same two characters, at the same levels, with the same winner. The
/// levels are looked up again here, so one that was updated with !xp while the players were being asked would otherwise give other
/// exp than the approval post shows.
/// @award: The award, as just read
/// @duel: What was confirmed, with a winner and a loser
///
function checkConfirmed(award, { winner, loser })
{
	const changes = [];
	for (const [side, win] of [[winner, true], [loser, false]])
	{
		// The same character means the same player and the same name
		const found = award.participants.find(p => p.user === side.uid && p.char === side.char);
		if (!found)
			changes.push(`- ${side.char}: not found any more`);
		else if (found.level !== side.level)
			changes.push(`- ${side.char}: level \`${side.level}\` when confirmed, \`${found.level}\` now`);
		else if (found.win !== win)
			changes.push(`- ${side.char}: ${win ? 'won' : 'lost'} when confirmed, not any more`);
	}
	if (changes.length > 0)
		throw new Refusal('DUEL_CHANGED', `The duel changed while it was being closed.\n${changes.join('\n')}`, award);
}

///
/// Add what readDuel doesn't know, so that the award holds everything the approval post shows.
///   duel.logDate         when the duel was closed. The daily limit goes by this day. funcsDuel.js keeps it on the server
///                        clock, and the award keeps it as the real time
///   details.rp           how much each player wrote, by player id: { posts, length }
///   details.roleplay     where the roleplay starts: { channel, start }, both ids
/// The transcript isn't posted yet. funcsDuel.js fills in the id of its first post afterwards. It stays null for a test
/// → the same award
///
function addDetails(award, duel, { rp, roleplay })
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
async function postRefusal(client, duel, { code, message, award })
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
			files: [...(award ? [toFile(award)] : []), toFile(duel, DATA_FILE)],
			allowedMentions: { parse: [] },		// Names are for reading: never ping anyone
		});
	}
	catch (error) { await reportFault(error, { client, type: 'duel', channel: duel.channel, step: 'post', data: duel }); }
}

module.exports = { awardDuel };
