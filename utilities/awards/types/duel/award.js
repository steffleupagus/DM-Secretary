///
/// Makes the award for a duel that is about to be closed, from what funcsDuel.js has read and, for /duel, the players have confirmed. Looks up
/// everyone's level once more, as it may have changed meanwhile, and works out what each character earns. funcsDuel.js puts the award on
/// the approval post. Without one, the duel stays open.
///
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const { THUMB } = require('../../constants.js');
const { Refusal } = require('../../errors.js');
const { checkAward, createAward, createDuelCharacter } = require('../../record.js');
const { BUILDER_PING, reportFault } = require('../../report.js');
const { DEBUG_FILE_NAME, createJsonAttachment } = require('../../awardFile.js');
const time = require('../../time.js');
const { populateDuelRewards } = require('./calc.js');
const { findDuelCharacter } = require('./players.js');

/// What whoever closes a duel is told when something broke. A refusal has its own reason
const DUEL_FAULT_TEXT = 'Something went wrong while working out the exp.';

///
/// Make the award. Nothing has been posted in the duel's channels yet. Never throws: whatever goes wrong is posted in the debug channel.
/// Works in two steps: put the characters in an award, then work out the exp and gold. If one breaks, the error post says which it was.
/// @client: The Discord client
/// @duel: The duel as it was confirmed: { channel, id, logDate, rounds, combatants, winner, loser }. id is its initiative post, and
///   combatants is everyone in the initiative: [{ name, user, hp, maxHp, group }]. user is 0 if nobody knows the player, and group is missing for
///   someone who isn't in one. With draw: true nobody won, and with isUndecided: true nobody knows who did. winner and loser are then
///   only its two characters
/// @details: The roleplay, and how the duel was closed: { rp, roleplay, closing }, see addDuelDetails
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
/// Put the duel's characters in the award, with the level they have on record now. Everyone without one is only listed in meta.leftOut: those
/// are companions, summons and monsters, or a character who was never set up. What is known about them is kept: { name, user, hp, maxHp, group, rp },
/// with null for what isn't. addDuelDetails fills in rp. Files from before Duel 18 only have their names.
///
async function addDuelCharacters(award, { rounds, combatants })
{
	award.meta.rounds = Number(rounds);
	award.meta.leftOut = [];
	for (const { name, user, hp, maxHp, group = null } of combatants)
	{
		// funcsDuel.js has settled by now who plays whom, so a name that still isn't clear was left out
		const { record } = await findDuelCharacter({ name, user });
		const health = { hp: Number(hp), maxHp: Number(maxHp) };
		if (record)
			award.participants.push(createDuelCharacter({ user: record.user, char: name, level: record.level, ...health }));
		else
			award.meta.leftOut.push({ name, user: user || null, ...health, group, rp: null });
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
		+ `Found: ${found}\nNo level on record: ${meta.leftOut.map(({ name }) => name).join(', ') || 'nobody'}`, award);
}

///
/// Mark the confirmed winner and loser, or nobody if the duel is undecided: a DM then has to pick the winner with Edit. A draw is marked in meta.draw,
/// and its two characters are still marked as the winner and the loser, as when a DM makes it one (changeOutcome in edit.js). Refuses the duel if one of them isn't in the award with the same player, rather than give the
/// exp to someone else.
///
function setOutcome(award, { winner, loser, draw = false, isUndecided = false })
{
	for (const [side, win] of [[winner, true], [loser, false]])
	{
		const found = award.participants.find(p => p.user === side.uid && p.char === side.char);
		if (!found)
			throw new Refusal('DUEL_CHANGED', `${side.char} isn't on record for <@${side.uid}> any more.`, award);
		if (!isUndecided)
			found.win = win;
	}
	if (draw)
		award.meta.draw = true;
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
///   details.roleplay     where the roleplay starts: { channel, start }, both ids. null if nobody wrote any
///   details.closing      how the duel was closed, see findDuelIssues. Who did it and from where is kept as `closure`
/// The transcript isn't posted yet. funcsDuel.js fills in the id of its first post afterwards. It stays null for a test
/// → the same award
///
function addDuelDetails(award, duel, { rp, roleplay, closing })
{
	award.loggedAt = time.fromServerClock(duel.logDate);
	Object.assign(award.sources[0], { roleplay, transcript: null });
	for (const p of award.participants)
		p.rp = rp[p.user] ?? null;
	for (const one of award.meta.leftOut)
		one.rp = rp[one.user] ?? null;
	award.closure = { mode: closing.mode, by: closing.by };
	// A duel without any has no list
	const issues = findDuelIssues(award, closing);
	if (issues.length > 0)
		award.issues = issues;
	return award;
}

///
/// What the DMs should know about how a duel was closed. It is shown on the approval post (issues.js), and says nothing about the exp.
/// @award: The award, with its characters, how much each wrote, and who was left out
/// @closing: { mode, by, pickedBy, minRp, isPinned, isUnmarked, partlyRead }
///   mode        'command' for /duel, 'menu' for the message menu, or 'archive' if the duel closed by itself. The last two don't enforce the
///               amount of roleplay
///   by          the id of whoever closed the duel, or null if it closed by itself
///   pickedBy    the id of whoever picked the winner or a draw, or null if it went by the HP
///   minRp       how much each player has to write: { posts, length }
///   isPinned    true if an initiative was still pinned in the mechanics channel, as Avrae does while a duel is going on
///   isUnmarked  true if the combat ended, but its initiative post doesn't say so
///   partlyRead  what had too many messages to read them all: a list with 'RP', 'duel', both or neither
/// → a list of { code, data }. The codes are in ISSUE in constants.js
///
function findDuelIssues({ participants, meta }, { mode, by, pickedBy, minRp, isPinned, isUnmarked, partlyRead })
{
	const issues = [];
	if (mode === 'archive')
		issues.push({ code: 'CLOSE.AUTO', data: {} });
	// Only possible if it closed by itself, as otherwise someone is asked
	if (participants.every(p => p.win === null))
		issues.push({ code: 'DUEL.OUTCOME_UNRESOLVED', data: {} });
	// Staff closing it from the message menu is nothing unusual, so that is only a note, further down
	if (mode === 'command' && !participants.some(p => p.user === by))
		issues.push({ code: 'CLOSE.UNINVOLVED', data: { user: by } });
	if (pickedBy)
		issues.push({ code: 'DUEL.PICKED_WINNER', data: { user: pickedBy, ...(meta.draw && { draw: true }) } });
	// Not possible with /duel, which refuses it
	if (isPinned)
		issues.push({ code: 'SOURCE.ACTIVE_INIT', data: {} });
	if (isUnmarked)
		issues.push({ code: 'SOURCE.UNMARKED_END', data: {} });
	if (partlyRead.length > 0)
		issues.push({ code: 'SOURCE.TRUNCATED', data: { parts: partlyRead } });
	// Not possible with /duel, which refuses it. In DEV, where any amount is enough, also with /duel for a player who wrote nothing
	for (const { user, char, rp } of participants)
		if ((rp?.posts ?? 0) < minRp.posts || (rp?.length ?? 0) < minRp.length)
			issues.push({ code: 'RP.INSUFFICIENT', data: { user, char } });
	if (mode === 'menu')
		issues.push({ code: 'CLOSE.FORCED', data: { user: by } });
	if (meta.leftOut.length > 0)
		issues.push({ code: 'DUEL.LEFT_OUT', data: { names: meta.leftOut.map(({ name }) => name) } });
	return issues;
}

///
/// Tell the debug channel that a duel was refused: the reason, and everything known up to then. If that fails too, report it.
/// funcsDuel.js also uses it for a duel that has to stay open when its thread is archived.
/// @duel: The duel as it was confirmed, or only its { channel }
/// @refusal: Its code, its reason, and the award as far as it got, or null if it was refused before there was one
/// Attaches that award as award.json, and the duel as it was confirmed as data.json
///
async function postDuelRefusal(client, duel, { code, message, award = null })
{
	try
	{
		const channel = await client.channels.fetch(config.debug.duel);
		await channel.send({
			...BUILDER_PING,
			embeds: [{
				title: `${config.emoji.no} Duel refused: ${code}`,
				thumbnail: { url: THUMB.DUEL },
				description: `<#${duel.channel}> · Not closed: the duel stays open\n\n${message}`,
			}],
			files: [...(award ? [createJsonAttachment(award)] : []), createJsonAttachment(duel, DEBUG_FILE_NAME)],
		});
	}
	catch (error) { await reportFault(error, { client, type: 'duel', channel: duel.channel, step: 'post', data: duel }); }
}

module.exports = { createDuelAward, postDuelRefusal };
