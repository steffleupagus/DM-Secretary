///
/// Works a duel out with the new code and compares it with the live bot's result. Used in two ways, picked by
/// config.FEATURES.AWARDS.DUEL:
///   "shadow"   after a duel is closed, post how the two compare in the debug channel. Players and DMs see nothing
///   "on"       before a duel is closed, make the award for the approval post's file. Without one, the duel stays open. The debug
///              channel only hears of problems
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { THUMB } = require('./constants.js');
const { Refusal } = require('./errors.js');
const { checkAward } = require('./record.js');
const { reportFault } = require('./report.js');
const { DATA_FILE, toFile } = require('./store.js');
const { readDuel } = require('./types/duel/read.js');
const { calculate } = require('./types/duel/calc.js');
const time = require('./time.js');

/// How each result is shown, with the icons of the live duel posts. null means the new code couldn't tell who won
const RESULT = {
	true: { icon: config.emoji.crown, text: 'won' },
	false: { icon: config.emoji.skull, text: 'lost' },
	null: { icon: null, text: 'unknown' },
};

/// What whoever closes a duel is told when there is no award. A refusal has its own reason
const PROBLEM = {
	DIFFERENT: 'The bot worked this duel out twice and got two different results.',
	FAULT: 'Something went wrong while working out the exp.',
};

///
/// Compare a duel that has been closed, and post the result.
/// @client: The Discord client
/// @closed: The duel as funcsDuel.js sent it to the DMs: { channel, id, link, winner, loser }
///
async function shadowDuel(client, closed)
{
	await checkDuel(client, closed);
}

///
/// Make the award for a duel that is about to be closed. Nothing has been posted in its channels yet.
/// @client: The Discord client
/// @closed: The duel as funcsDuel.js worked it out: { channel, id, logDate, winner, loser }
/// @details: What the new code doesn't read itself: { rp, roleplay }, see addDetails
/// → { award }, or { problem } if the new code refuses the duel, breaks, or gets another result than the live bot: why, in plain
///   words for whoever closed it. The debug channel has been told more by then
///
async function awardDuel(client, closed, details)
{
	return await checkDuel(client, closed, details);
}

///
/// Work a duel out and compare it. Never throws: whatever goes wrong is posted in the debug channel.
/// Works in three steps: read the duel's messages, work out the exp and gold, then post the comparison. If one breaks,
/// the error post says which step it was.
/// @details: Only given when the award is for an approval post. Nothing is posted then if both results are the same
/// → { award } if both results are the same, otherwise { problem }
///
async function checkDuel(client, closed, details = null)
{
	// Kept outside the try, so that an error post can say how far it got and attach the award if there is one
	let award = null, step = 'read';
	try
	{
		// What the live bot decided, winner first
		const old = [fromLive(closed.winner, true), fromLive(closed.loser, false)];
		const channel = await client.channels.fetch(closed.channel);
		// Read the duel again from its messages. The live winner is only used if the HP can't decide
		award = await readDuel({ channel, startId: closed.id, knownWinner: old[0] });
		step = 'score';
		// Fill in each character's exp and gold
		calculate(award);
		if (details)
			checkAward(addDetails(award, closed, details));
		step = 'post';
		// Compare the two, and post the result
		const result = compare(old, award);
		if (!details || !result.same)
			await post(client, closed, { ...result, award });
		return result.same ? { award } : { problem: PROBLEM.DIFFERENT };
	}
	catch (error)
	{
		// The duel breaks one of the new code's rules. Nothing broke, so there is no call stack to show, only the reason
		if (error instanceof Refusal)
		{
			await postRefusal(client, closed, error);
			return { problem: error.message };
		}
		// Anything else means that something broke
		await reportFault(error, { client, type: 'duel', channel: closed.channel, step, award, data: closed });
		return { problem: PROBLEM.FAULT };
	}
}

///
/// Add what only the live bot knows, so that the award holds everything the approval post shows.
///   closed.logDate       when the duel was closed. The daily limit goes by this day. The live bot keeps it on the server
///                        clock, and the award keeps it as the real time
///   details.rp           how much each player wrote, by player id: { posts, length }
///   details.roleplay     where the roleplay starts: { channel, start }, both ids
/// The transcript isn't posted yet. funcsDuel.js fills in the id of its first post afterwards. It stays null for a test
/// → the same award
///
function addDetails(award, closed, { rp, roleplay })
{
	award.loggedAt = time.fromServerClock(closed.logDate);
	Object.assign(award.sources[0], { roleplay, transcript: null });
	for (const p of award.participants)
		p.rp = rp[p.user] ?? null;
	return award;
}

/// One side of the live bot's result, in the same terms as an award's participants. Its exp is before the daily limit, because
/// the live bot only applies that once a DM approves.
function fromLive({ uid, char, level, xp }, win)
{
	return { user: uid, char, level, win, xp: xp.xp };
}

///
/// Compare who took part, their level, who won, and the exp. Gold is only shown, because the live bot has none.
/// Goes through the live bot's characters first, then adds any that only the new code found, so nobody is left out.
/// Each character's field is named like "✅ 👑 Alder (5)": whether everything matched, the result, and the level.
/// @old: The live bot's two characters, from fromLive
/// → { same, fields }: whether everything matched, and an embed field for each character
///
function compare(old, award)
{
	// The same character means the same player and the same name
	const isSame = (a, b) => a.user === b.user && a.char === b.char;
	const fields = [];
	let same = true;
	// Add one character to the post, with a tick or a warning. One mismatch makes the whole duel "different"
	const add = (matches, { char, level, win }, lines) =>
	{
		same = same && matches;
		// The result is left out if nobody knows it
		const icons = [matches ? config.emoji.yes : config.emoji.warn, RESULT[win]?.icon].filter(Boolean);
		fields.push({ name: `${icons.join(' ')} ${char} (${level})`, value: lines.join('\n') });
	};

	for (const before of old)
	{
		// Find the same character in the new result
		const after = award.participants.find(p => isSame(p, before));
		if (!after)
		{
			add(false, before, ['Only in the live result']);
			continue;
		}
		// One line for each value: shown once if it matches, and for both sides if it differs
		const line = (label, a, b) => a === b ? `${label}: \`${a}\`` : `${label}: \`${a}\` live, \`${b}\` new`;
		const exp = after.reward.xp.calc;
		// The field's name already has the live level and result, so they only get a line if the new ones differ
		const lines = [];
		if (before.level !== after.level)
			lines.push(line('Level', before.level, after.level));
		if (before.win !== after.win)
			lines.push(line('Result', RESULT[before.win].text, RESULT[after.win].text));
		const matches = lines.length === 0 && before.xp === exp;
		add(matches, before, [...lines, line('Exp', before.xp, exp), `Gold: \`${after.reward.gp.calc}\` (new)`]);
	}
	// Characters that only the new code found
	for (const after of award.participants.filter(p => !old.some(before => isSame(p, before))))
		add(false, after, ['Only in the new result']);
	return { same, fields };
}

/// Post the comparison, with the award attached if there is something to look into. Refusals go through postRefusal, and faults
/// through reportFault.
async function post(client, closed, { same, fields, award })
{
	const channel = await client.channels.fetch(config.debug.duel);
	await channel.send({
		embeds: [{
			title: `Duel shadow: ${same ? 'no differences' : 'different'}`,
			thumbnail: { url: THUMB.DUEL },
			description: whichDuel(closed),
			fields,
		}],
		files: same ? [] : [toFile(award)],
		allowedMentions: { parse: [] },		// Names are for reading: never ping anyone
	});
}

/// The first line of a post in the debug channel: the duel's channel, and its approval post. Without one, the duel wasn't closed
function whichDuel(closed)
{
	return `<#${closed.channel}> · ${closed.link ? `[Approval post](${closed.link})` : 'Not closed: the duel stays open'}`;
}

///
/// Post an error that the new code refused a duel the old code accepted: the reason, and everything known up to then. If that fails
/// too, report it.
/// @refusal: Its code, its reason, and the award as far as it got, or null if it was refused before there was one
/// Attaches that award as award.json, and the live bot's duel as data.json
///
async function postRefusal(client, closed, { code, message, award })
{
	try
	{
		const channel = await client.channels.fetch(config.debug.duel);
		await channel.send({
			embeds: [{
				title: `${config.emoji.no} Duel refused: ${code}`,
				thumbnail: { url: THUMB.DUEL },
				description: `${whichDuel(closed)}\n\n${message}`,
			}],
			files: [...(award ? [toFile(award)] : []), toFile(closed, DATA_FILE)],
			allowedMentions: { parse: [] },		// Names are for reading: never ping anyone
		});
	}
	catch (error) { await reportFault(error, { client, type: 'duel', channel: closed.channel, step: 'post', data: closed }); }
}

module.exports = { shadowDuel, awardDuel, compare };
