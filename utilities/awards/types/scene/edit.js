///
/// The Edit button on a scene's approval post that has an award file: a DM gives an entry to another of the player's characters, makes it
/// an NPC, or skips it. Two entries that become the same character are merged. Split Merged takes one name out of an entry that was merged from several,
/// when the scene was closed or by Edit, and gives it to someone else. Reset undoes all that was edited about an entry. After a split, each half can be
/// reset: it becomes who it was when the scene was closed, and is merged with the other half again if that is still the same character. Change Player
/// gives an entry to another player, for example when nobody knew who played it, and then asks for one of that player's characters.
/// cmd_EndScene.js sends the clicks here.
///
/// If a player chose who gets the exp of an NPC or a Level 20 before the scene was undone, any edit of that entry forgets the choice, also picking the
/// same again.
///
/// Only Staff, Moderators and Builders may edit, and only they see the questions (askSceneEditDetails in approvalPrompts.js). Without an answer, nothing
/// changes. Everyone in the DMs' channel then sees who changed what, and that stays there.
///
/// In DEV, a button makes the player of an entry unknown (forgetPlayer), to try Change Player.
///
const { EmbedBuilder } = require('discord.js');
const CharUtils = require('../../../charUtils.js');
const SceneUtils = require('../../../funcsScene.js');
const Utils = require('../../../utilFuncs.js');
const { askSceneEditDetails } = require('../../approvalPrompts.js');
const { LAYOUT, LEVEL, ROLEPLAY, SCENE_EDIT, STATUS, THUMB } = require('../../constants.js');
const { EDITOR_ROLES } = require('../../edit.js');
const { placeIssues } = require('../../issues.js');
const { placeNote } = require('../../notes.js');
// Called through the file, so that tests can say who a name is
const NameMatch = require('../../participants/nameMatch.js');
const { pickName } = require('../../participants/roleplay.js');
const { createSceneCharacter } = require('../../record.js');
const { CLICK_REPLY } = require('../../replies.js');
const { reportFault } = require('../../report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('../../statusRecordDB.js');
const { saveAwardToPost } = require('../../awardFile.js');
const { buildSceneButtons, runLocked, sendSceneClickReply } = require('./approval.js');
const { DEV_ROWS, getSceneFromAward, mergeSceneCharacters, buildSceneCharacters, placeAssigned, updateIssues } = require('./award.js');
const { calcSceneRewards } = require('./calc.js');

/// The player of an entry, if nobody knows who played it (record.js)
const { UNKNOWN_PLAYER } = ROLEPLAY;

///
/// Change one entry of a scene.
/// Works in three steps: check who clicked and that the scene may be changed, ask the DM, then work everyone's exp out again and save it. The post
/// isn't locked while the DM is asked, so the last step checks again.
/// @interaction: The click on Edit, already answered privately (deferReply)
/// @ask, @apply: What asks the DM, and what then makes the changed characters. Only forgetPlayer gives others than askSceneEdit and applyChange
///
async function editScene(interaction, ask = askSceneEdit, apply = applyChange)
{
	const { message, client } = interaction;
	if (!Utils.hasAnyRole(interaction.member, EDITOR_ROLES))
		return await sendSceneClickReply(interaction, CLICK_REPLY.SCENE_EDIT.NOT_ALLOWED);

	// The characters as the DM gets to see them, or null if the scene can't be changed
	let before = null;
	await runLocked(interaction, 'edit', async (award) =>
	{
		const refusal = await getSceneEditRefusal(message, award);
		before = refusal ? null : award.participants;
		return refusal ?? 'One moment…';
	});
	if (!before)
		return;

	let change;
	try
	{
		change = await ask(interaction, before);
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: message.channelId, post: message.url, step: 'edit' });
		return await sendSceneClickReply(interaction, CLICK_REPLY.COMMON.FAILED);
	}
	if (!change)
		return await sendSceneClickReply(interaction, CLICK_REPLY.COMMON.NOTHING_CHANGED);

	await runLocked(interaction, 'edit', async (award) =>
	{
		const refusal = await getSceneEditRefusal(message, award);
		if (refusal)
			return refusal;
		// A note added meanwhile is fine: it stays
		if (JSON.stringify(award.participants) !== JSON.stringify(before))
			return CLICK_REPLY.SCENE_EDIT.CHANGED_MEANWHILE;

		const edited = await updateIssues(interaction.guild, before, { ...award, participants: apply(before, change) });
		// The buttons too, because another player can make it possible to approve the scene, or no longer possible
		await saveAwardToPost(message, edited, { embeds: [buildEditedSceneEmbed(message, edited)], components: [buildSceneButtons(message, edited), ...DEV_ROWS] });
		return await tellEveryone(interaction, `**Edit Complete**\n${describeChange(before, change)}\n${CLICK_REPLY.COMMON.UPDATED_BY(message.url, interaction.user.id)}`);
	});
}

///
/// The Unknown button on DEV posts: make the player of an entry unknown, as if the scene had closed by itself and nobody could be asked. It is skipped then,
/// and has nothing to reset. Its real player is gone from the file, and Change Player can give it back to them.
/// @interaction: The click, already answered privately (deferReply)
///
async function forgetPlayer(interaction)
{
	const ask = async (_, participants) =>
	{
		const answers = await askSceneEditDetails(interaction, getEntryMenu(participants), () => null);
		return answers && { index: answers[0], char: getOwnName(participants[answers[0]]), level: LEVEL.SKIP, user: UNKNOWN_PLAYER };
	};
	// The entry is changed first, so that applyChange takes it for what it was when the scene was closed
	await editScene(interaction, ask, (before, { index, char, level, user }) =>
		applyChange(before.with(index, { ...before[index], char, level, user, original: undefined }), { index, char, level, user }));
}

///
/// Show what was changed to everyone in the DMs' channel. Mentions in an embed never ping anyone.
/// @interaction: The click on Edit. Its own reply is private, but one that follows it can be public
/// → nothing, so that the private reply is taken away. The text if it couldn't be posted: then at least the DM is told, as the edit is saved
///
async function tellEveryone(interaction, text)
{
	try
	{
		await interaction.followUp({ embeds: [{ description: text, thumbnail: { url: THUMB.SCENE } }] });
	}
	catch (error)
	{
		console.error(error);
		return text;
	}
}

///
/// Ask the DM which entry to change, and what it should become. For Split Merged, two more menus ask which name to take out, and who that becomes.
/// For Change Player, they ask who played the entry, and which of their characters it is.
/// @participants: The award's characters. They aren't changed
/// → { index, char, level, takesRpp, splitName, user }: the entry's place in the list, and who it becomes. takesRpp is as in getOriginal. splitName is only for
///   Split Merged: the name that is taken out of the entry, and then only that name becomes someone else. user is only for Change Player: the
///   new player's id. { index, isReset: true } for Reset. null if the DM cancelled or didn't answer
///
async function askSceneEdit(interaction, participants)
{
	// What the latest menu offered, what was picked in the second one, and what Split Merged and Change Player asked
	let targets = [], option = null, details = {};
	const answers = await askSceneEditDetails(interaction, getEntryMenu(participants), async (picked) =>
	{
		// third is the place of the name in the list for Split Merged, and the player's id for Change Player
		const [index, to, third] = picked, entry = participants[index];
		switch (picked.length)
		{
			case 1:
				targets = await getTargets(participants, index);
				return getTargetMenu(describeCharacter(entry), describeNames(entry), targets);
			case 2:
				option = targets[to];
				if (option.isSplit)
					return { question: SCENE_EDIT.WHICH_NAME(describeCharacter(entry)), options: toOptions(getSplitParts(entry).map(describePart)) };
				return option.isPlayer ? { player: entry.names.join(', ') } : null;
			case 3:
			{
				const { names } = option.isSplit ? getSplitParts(entry)[third] : entry;
				details = option.isSplit ? { splitName: names[0] } : { user: third };
				targets = option.isSplit ? await getSplitTargets(participants, index, names[0]) : await getPlayerTargets(participants, index, third);
				return getTargetMenu(names[0], describeNames({ char: names[0], names }), targets);
			}
			default:
				return null;
		}
	});
	return answers && { index: answers[0], ...details, ...targets[answers.at(-1)].change };
}

/// The options of a menu, or its buttons. An option's value is its place in the list, because two players can have an NPC with the same name
const toOptions = (list) => list.map(({ label, description, emoji }, i) => ({ label: label.slice(0, 100), description, emoji, value: String(i) }));

/// The first menu: which entry to change. → { question, options }, as askSceneEditDetails takes it
function getEntryMenu(participants)
{
	const entries = participants.map(p => ({ label: describeCharacter(p), description: describeNames(p) }));
	const players = participants.map(p => ({ name: describeCharacter(p), user: p.user === UNKNOWN_PLAYER ? null : p.user }));
	return { question: SCENE_EDIT.WHICH_ENTRY(players), options: toOptions(entries) };
}

///
/// The menu that asks who someone becomes: the player's characters, with the other choices in rows of buttons below it. Skip can always be chosen, so there
/// is at least one row. A button's value is its place in `targets` too, so whatever is picked is found there.
/// @name, @names: Who it is about, and the names they were played as (describeNames)
/// @targets: From getTargets. Those with a row are buttons
/// → { question, options, buttons }, as askSceneEditDetails takes it
///
function getTargetMenu(name, names, targets)
{
	const all = toOptions(targets), inRow = (row) => all.filter((_, i) => targets[i].row === row);
	const buttons = [inRow(1), inRow(2)].filter(row => row.length);
	return { question: SCENE_EDIT.WHAT_BECOMES(name, names, buttons.flat()), options: inRow(undefined), buttons };
}

/// The one name an entry goes by as an NPC or when it is skipped (pickName in participants/roleplay.js)
const getOwnName = ({ names, char }) => pickName({ name: names.join(ROLEPLAY.NAME_SEPARATOR), char });

///
/// What an entry can become: one of the player's characters (Default is the closest one), someone else of theirs in the scene, an NPC, or skipped. Also Split Merged, if it was merged
/// from several names, Change Player, and Reset, if there is something to undo.
/// → [{ label, description, emoji, row, change }]: a menu option, or a button if it has a row, and the change it makes, as askSceneEdit gives it back.
///   Split Merged has isSplit: true instead of a change, and Change Player isPlayer: true, because more has to be asked first
///
async function getTargets(participants, index)
{
	const entry = participants[index], { user } = entry, ownName = getOwnName(entry);
	const { matches } = await CharUtils.findClosestMatch(ownName, user, true) ?? {};
	const registered = matches ?? [];

	// Someone in the scene who is also registered is listed once, with their registered level
	const inScene = participants.filter((p, i) => i !== index && p.user === user);
	const others = inScene.filter(p => !registered.some(({ name }) => name === p.char)).map(p => ({ name: p.char, level: p.level, takesRpp: p.reward.rpp.calc > 0 }));
	const characters = [...registered, ...others].map(({ name, level, rating, takesRpp }) => ({
		label: describeCharacter({ char: name, level }),
		description: inScene.some(p => p.char === name) ? SCENE_EDIT.MERGES : rating ? SCENE_EDIT.MATCH(rating) : undefined,
		change: { char: name, level, takesRpp },
	}));

	// Default is who the name would be if the scene was closed now. If no name is close enough, there is no Default
	const { match: closest } = NameMatch.matchCharacter(ownName, CharUtils.getCharacters(user));
	const standard = closest ? [{ ...SCENE_EDIT.DEFAULT(describeCharacter({ char: closest.name, level: closest.level })), change: { char: closest.name, level: closest.level } }] : [];
	// As when a scene is closed, a player without characters gets RPP for an NPC. If nobody knows who the player is, nobody can get anything
	const npc = user === UNKNOWN_PLAYER ? [] : [{ ...SCENE_EDIT.NPC(registered.length > 0), change: { char: ownName, level: LEVEL.NPC, takesRpp: !registered.length } }];
	const skip = { ...SCENE_EDIT.SKIP, change: { char: ownName, level: LEVEL.SKIP } };
	const split = entry.parts ? [{ ...SCENE_EDIT.SPLIT, isSplit: true }] : [];
	const reset = canReset(entry) ? [{ ...SCENE_EDIT.RESET, change: { isReset: true } }] : [];
	return [...characters.slice(0, SCENE_EDIT.MAX_CHARACTERS), ...standard, ...npc, skip, ...split, { ...SCENE_EDIT.PLAYER, isPlayer: true }, ...reset];
}

/// What an entry can become once someone else played it: the same as any entry of that player. @user: The new player's id
async function getPlayerTargets(participants, index, user)
{
	const targets = await getTargets(participants.with(index, { ...participants[index], user }), index);
	return targets.filter(({ change }) => change && !change.isReset);
}

///
/// The names that can be taken out of a merged entry: all but the one that the entry goes by. That name stays, so that the two halves can't have the same
/// name as NPCs or when skipped, which would merge them again. To give that one to someone else, the DM takes the others out, or edits the entry afterwards.
/// → some of the entry's parts (record.js)
///
const getSplitParts = ({ char, parts }) => parts.filter(({ names }) => !names.includes(char)).slice(0, SCENE_EDIT.MAX_NAMES);

/// What a name that is taken out of an entry can become: the same as any entry, but not who it was just taken from
async function getSplitTargets(participants, index, name)
{
	const targets = await getTargets(splitEntry(participants, index, name), index + 1);
	return targets.filter(({ change }) => change && !change.isReset && change.char !== participants[index].char);
}

///
/// Split a merged entry in two, both still as the same character. Each half gets the roleplay of its own names, and what those were when the scene was
/// closed, for Reset.
/// @participants: The award's characters. They aren't changed
/// @name: The name that is taken out
/// → a new list, with what is left of the entry in its place, and the name that was taken out right after it
///
function splitEntry(participants, index, name)
{
	const entry = participants[index];
	const isTaken = (part) => part.names.includes(name);
	const makeHalf = (parts) =>
	{
		// If Edit merged several, each half only keeps those it has a name of, with just those names. One without names is about the whole entry, so both
		// halves get it
		const original = entry.original?.map(one => (one.names ? { ...one, ...addUpParts(parts.filter(part => one.names.includes(part.names[0]))) } : one))
			.filter(({ names }) => !names || names.length > 0);
		return { ...entry, ...addUpParts(parts), parts: parts.length > 1 ? parts : undefined, original };
	};
	return participants.toSpliced(index, 1, makeHalf(entry.parts.filter(part => !isTaken(part))), makeHalf(entry.parts.filter(isTaken)));
}

/// Several names and their roleplay together. @parts: [{ names, rp }] → { names, rp }, with the roleplay as an entry has it. A day counts once
function addUpParts(parts)
{
	const sum = (key) => parts.reduce((total, { rp }) => total + rp[key], 0);
	const dates = [...new Set(parts.flatMap(({ rp }) => rp.dates))];
	return { names: parts.flatMap(({ names }) => names), rp: { posts: sum('posts'), length: sum('length'), days: dates.length, dates } };
}

/// Whether Reset would do something for an entry: it was edited, or a player chose who gets its exp
const canReset = ({ original, reassign }) => Boolean(original || reassign);

///
/// What an entry was when the scene was closed, in a list: several if Edit merged them, or as it is now if it was never edited.
/// The file only has what differs (original in record.js), so the rest is taken from the entry itself. That includes the player.
/// → [{ user, names, rp, char, level, takesRpp }]. takesRpp is true for an NPC that gets RPP without a choice, and missing for others
///
function getOriginal({ user, names, rp, char, level, reward, original })
{
	const asItIs = { char, level, ...(reward.rpp.calc > 0 ? { takesRpp: true } : {}) };
	return (original ?? [asItIs]).map(part => ({ user, names, rp, ...part }));
}

/// An entry as it was, to work the scene out again with. @part: One of getOriginal. @parts: What was written under each name of the entry as it is now
/// (record.js), of which this gets its own, or undefined
function restoreEntry({ takesRpp, ...part }, parts = [])
{
	const entry = createSceneCharacter(part);
	const own = parts.filter(({ names }) => part.names.includes(names[0]));
	if (own.length > 1)
		entry.parts = own;
	// Only says that it gets RPP. How much is worked out again
	entry.reward.rpp.calc = takesRpp ? 1 : 0;
	return entry;
}

///
/// Put halves of one entry together again in what a merged entry was when the scene was closed. The bot had merged them itself by then, so they were one.
/// @original: A list from getOriginal, of entries that are the same character now. → the same, with one for each character of back then
///
function joinHalves(original)
{
	const joined = [];
	for (const one of original)
	{
		const i = joined.findIndex(({ user, char, level }) => user === one.user && char === one.char && level === one.level);
		if (i < 0)
			joined.push(one);
		else
			joined[i] = { ...joined[i], ...addUpParts([joined[i], one]) };
	}
	return joined;
}

///
/// The characters after an edit: what is the same character now is merged, and everyone's exp and RPP is worked out again. An entry that isn't what it
/// was when the scene was closed remembers that (original), for Reset.
/// @before: The award's characters. They aren't changed
/// @change: The answers, from askSceneEdit
///
function applyChange(before, { index, char, level, takesRpp, splitName, user, isReset })
{
	// Reset puts what the entry was in its place. Otherwise the entry stays, as someone else. After a split, only the name that was taken out does
	const restored = isReset ? getOriginal(before[index]).map(part => restoreEntry(part, before[index].parts)) : [];
	const entries = isReset ? before.toSpliced(index, 1, ...restored) : splitName !== undefined ? splitEntry(before, index, splitName) : before;
	const changed = getSceneFromAward({ participants: entries }).map((character, i) => ({ ...character, parts: entries[i].parts }));
	const edited = isReset ? changed.slice(index, index + restored.length) : [changed[splitName !== undefined ? index + 1 : index]];
	// Whether an NPC gets RPP without a choice depends on the player, so a new player doesn't keep that from the old one
	if (!isReset)
		Object.assign(edited[0], { char, level }, user ? { user, rpp: undefined } : {}, takesRpp ? { rpp: 1 } : {});
	// Whoever they are merged with gets the level that the DM just picked, for example if that one was skipped before
	for (const one of edited)
		changed.filter(({ user, char }) => user === one.user && char === one.char).forEach(same => { same.level = one.level; });
	// Noted first, because merging changes the list
	const sources = changed.map(({ user, char }, i) => ({ user, char, original: getOriginal(entries[i]) }));

	const characters = mergeSceneCharacters(changed);
	const after = buildSceneCharacters(characters, calcSceneRewards(characters));
	for (const p of after)
	{
		const original = joinHalves(sources.filter(({ user, char }) => user === p.user && char === p.char).flatMap(source => source.original));
		// The player is only kept if it was another one, and names and roleplay only if they were added up in a merge
		const keepPlayer = ({ user, ...part }) => (user === p.user ? part : { user, ...part });
		if (original.length > 1)
			p.original = original.map(keepPlayer);
		else if (original[0].user !== p.user || original[0].char !== p.char || original[0].level !== p.level)
			p.original = original.map(({ names, rp, ...part }) => keepPlayer(part));
	}
	return keepChoices(before.toSpliced(index, 1), after);
}

/// A name of a merged entry for the menu, with how much was written under it. It is several names if they can't be told apart (parts in record.js)
const describePart = ({ names, rp }) => ({ label: names.join(', '), description: SCENE_EDIT.WROTE(rp.posts, rp.length) });

/// A character's name with the level, NPC or Skip, as on the approval post
const describeCharacter = ({ char, level }) => `${char} (${{ [LEVEL.NPC]: 'NPC', [LEVEL.SKIP]: 'Skip' }[level] ?? level})`;

/// The names someone was played as, for the text under a menu option, or undefined if it was only their own. Discord allows 100 letters
function describeNames({ char, names })
{
	if (names.length === 1 && names[0] === char)
		return undefined;
	const text = `RP as ${names.join(', ')}`;
	return text.length > 100 ? `${text.slice(0, 99)}…` : text;
}

/// What was changed, for the message to everyone: the name before, if it is another one now, then who it is now. A reset can give several, if they were
/// merged. After a split, it is about the name that was taken out. Players are only named if that changed. @before, @change: As for applyChange
function describeChange(before, { index, char, level, splitName, user = before[index].user, isReset })
{
	const entry = before[index], from = splitName ?? entry.char;
	const describePlayer = (id) => (id === UNKNOWN_PLAYER ? 'an unknown player' : `<@${id}>`);
	const describe = (one) => `${describeCharacter(one)}${one.user === entry.user ? '' : `, played by ${describePlayer(one.user)} instead of ${describePlayer(entry.user)}`}`;
	const now = isReset ? getOriginal(entry) : [{ char, level, user }];
	const isSameName = now.length === 1 && now[0].char === from;
	const kind = isReset ? 'Reset: ' : splitName !== undefined ? `Split from ${entry.char}: ` : '';
	return `${kind}${isSameName ? '' : `${from} → `}${now.map(describe).join(', ')}`;
}

///
/// Copy the choices that were made before an Undo (reassign) to the edited characters. Only for an NPC or Level 20 that is still the same: one that
/// something was merged into has to be chosen for again.
/// @before: The award's characters before the edit, without the one that was picked in Edit: that one's choice is always forgotten
/// @after: The characters after the edit. → the same list
///
function keepChoices(before, after)
{
	const describe = ({ user, char, level, names, rp }) => JSON.stringify([user, char, level, names, rp.length]);
	for (const p of after)
	{
		const same = before.find(old => old.reassign && describe(old) === describe(p));
		if (same)
			p.reassign = same.reassign;
	}
	return after;
}

/// Why a scene can't be changed, or null if it can: it must be waiting, with no approval that was cut off, as that may have paid already
async function getSceneEditRefusal(message, award)
{
	if (award.status !== STATUS.PENDING)
		return CLICK_REPLY.COMMON.ALREADY_DECIDED('scene');
	return await StatusRecordDB.awardStatusDB().loadStatus(message.id) ? CLICK_REPLY.SCENE_EDIT.APPROVAL_CUT_OFF : null;
}

/// The approval post with the award's characters. The link to the scene, the field that says it is waiting, and the note stay. The issues are put on
/// again (issues.js), at the top too, because "Only one participant" can come or go. So is the orange, which goes if the edit took away the last warning
function buildEditedSceneEmbed(message, award)
{
	const { color, ...embed } = message.embeds[0].toJSON();
	const scene = embed.fields.find(field => field.name === 'Scene');
	const fields = [...SceneUtils.buildSceneCharacterFields(getSceneFromAward(award)), scene, embed.fields.at(-1)];
	// Without the issues, a scene's description is only this (generateDMEmbed in funcsScene.js)
	const withoutIssues = new EmbedBuilder({ ...embed, description: LAYOUT.SPACER, fields });
	return placeNote(placeAssigned(placeIssues(withoutIssues, award), award), award);
}

module.exports = { editScene, forgetPlayer };
