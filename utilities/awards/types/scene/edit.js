///
/// The Edit button on a scene's approval post that has an award file: a DM gives an entry to another of the player's characters, makes it
/// an NPC, or skips it. Two entries that become the same character are merged. Reset undoes all that was edited about an entry.
/// cmd_EndScene.js sends the clicks here.
///
/// If a player chose who gets the exp of an NPC or a Level 20 before the scene was undone, any edit of that entry forgets the choice, also picking the
/// same again.
///
/// Only Staff, Moderators and Builders may edit, and only they see the questions (askSceneEditDetails in approvalPrompts.js). Without an answer, nothing
/// changes. Everyone in the DMs' channel then sees who changed what, and that stays there.
///
const { EmbedBuilder } = require('discord.js');
const CharUtils = require('../../../charUtils.js');
const SceneUtils = require('../../../funcsScene.js');
const Utils = require('../../../utilFuncs.js');
const { askSceneEditDetails } = require('../../approvalPrompts.js');
const { LEVEL, ROLEPLAY, SCENE_EDIT, STATUS, THUMB } = require('../../constants.js');
const { EDITOR_ROLES } = require('../../edit.js');
const { placeNote } = require('../../notes.js');
const { pickName } = require('../../participants/roleplay.js');
const { createSceneCharacter } = require('../../record.js');
const { CLICK_REPLY } = require('../../replies.js');
const { reportFault } = require('../../report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('../../statusRecordDB.js');
const { saveAwardToPost } = require('../../awardFile.js');
const { runLocked, sendSceneClickReply } = require('./approval.js');
const { removeDataLinks, getSceneFromAward, mergeSceneCharacters, buildSceneCharacters, placeAssigned } = require('./award.js');
const { calcSceneRewards } = require('./calc.js');

/// The player of an entry, if nobody knows who played it (record.js)
const UNKNOWN_PLAYER = 'Unknown';

///
/// Change one entry of a scene.
/// Works in three steps: check who clicked and that the scene may be changed, ask the DM, then work everyone's exp out again and save it. The post
/// isn't locked while the DM is asked, so the last step checks again.
/// @interaction: The click on Edit, already answered privately (deferReply)
///
async function editScene(interaction)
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
		change = await askSceneEdit(interaction, before);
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

		const edited = { ...award, participants: applyChange(before, change) };
		await saveAwardToPost(message, edited, { embeds: [buildEditedSceneEmbed(message, edited)] });
		return await tellEveryone(interaction, `**Edit Complete**\n${describeChange(before, change)}\n${CLICK_REPLY.COMMON.UPDATED_BY(message.url, interaction.user.id)}`);
	});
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
/// Ask the DM which entry to change, and what it should become.
/// @participants: The award's characters. They aren't changed
/// → { index, char, level, takesRpp }: the entry's place in the list, and who it becomes. takesRpp is as in getOriginal. { index, isReset: true } for
///   Reset. null if the DM cancelled or didn't answer
///
async function askSceneEdit(interaction, participants)
{
	// An option's value is its place in the list, because two players can have an NPC with the same name
	const toOptions = (list) => list.map(({ label, description, emoji }, i) => ({ label: label.slice(0, 100), description, emoji, value: String(i) }));
	const entries = participants.map(p => ({ label: describeCharacter(p), description: describeNames(p) }));
	const who = { question: SCENE_EDIT.WHICH_ENTRY(participants.map(p => ({ name: describeCharacter(p), user: p.user === UNKNOWN_PLAYER ? null : p.user }))), options: toOptions(entries) };

	let targets = [];
	const answer = await askSceneEditDetails(interaction, who, async (index) =>
	{
		targets = await getTargets(participants, index);
		return { question: SCENE_EDIT.WHAT_BECOMES(describeCharacter(participants[index]), describeNames(participants[index])), options: toOptions(targets) };
	});
	return answer && { index: Number(answer.who), ...targets[Number(answer.to)].change };
}

///
/// What an entry can become: one of the player's characters, someone else of theirs in the scene, an NPC, or skipped. Also Reset, if there is something
/// to undo.
/// → [{ label, description, emoji, change }]: a menu option, and the change it makes, as askSceneEdit gives it back
///
async function getTargets(participants, index)
{
	const entry = participants[index], { user, char, names } = entry;
	const ownName = pickName({ name: names.join(ROLEPLAY.NAME_SEPARATOR), char });
	const { matches } = await CharUtils.findClosestMatch(ownName, user, true) ?? {};
	const registered = matches ?? [];

	// Someone in the scene who is also registered is listed once, with their registered level
	const inScene = participants.filter((p, i) => i !== index && p.user === user);
	const others = inScene.filter(p => !registered.some(({ name }) => name === p.char)).map(p => ({ name: p.char, level: p.level }));
	const characters = [...registered, ...others].map(({ name, level, rating }) => ({
		label: describeCharacter({ char: name, level }),
		description: inScene.some(p => p.char === name) ? SCENE_EDIT.MERGES : rating ? SCENE_EDIT.MATCH(rating) : undefined,
		change: { char: name, level },
	}));

	// As when a scene is closed, a player without characters gets RPP for an NPC. If nobody knows who the player is, nobody can get anything
	const npc = user === UNKNOWN_PLAYER ? [] : [{ ...SCENE_EDIT.NPC(registered.length > 0), change: { char: ownName, level: LEVEL.NPC, takesRpp: !registered.length } }];
	const skip = { ...SCENE_EDIT.SKIP, change: { char: ownName, level: LEVEL.SKIP } };
	const reset = canReset(entry) ? [{ ...SCENE_EDIT.RESET, change: { isReset: true } }] : [];
	return [...characters.slice(0, SCENE_EDIT.MAX_CHARACTERS), ...npc, skip, ...reset];
}

/// Whether Reset would do something for an entry: it was edited, or a player chose who gets its exp
const canReset = ({ original, reassign }) => Boolean(original || reassign);

///
/// What an entry was when the scene was closed, in a list: several if Edit merged them, or as it is now if it was never edited.
/// The file only has what differs (original in record.js), so the rest is taken from the entry itself.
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
/// The characters after an edit: what is the same character now is merged, and everyone's exp and RPP is worked out again. An entry that isn't what it
/// was when the scene was closed remembers that (original), for Reset.
/// @before: The award's characters. They aren't changed
/// @change: The answers, from askSceneEdit
///
function applyChange(before, { index, char, level, takesRpp, isReset })
{
	// Reset puts what the entry was in its place. Otherwise the entry stays, as someone else
	const entries = isReset ? before.toSpliced(index, 1, ...getOriginal(before[index]).map(part => restoreEntry(part, before[index].parts))) : before;
	const changed = getSceneFromAward({ participants: entries }).map((character, i) => ({ ...character, parts: entries[i].parts }));
	if (!isReset)
		Object.assign(changed[index], { char, level }, takesRpp ? { rpp: 1 } : {});
	// Noted first, because merging changes the list
	const sources = changed.map(({ user, char }, i) => ({ user, char, original: getOriginal(entries[i]) }));

	const characters = mergeSceneCharacters(changed);
	const after = buildSceneCharacters(characters, calcSceneRewards(characters));
	for (const p of after)
	{
		const original = sources.filter(({ user, char }) => user === p.user && char === p.char).flatMap(source => source.original);
		// The player is always the same. Names and roleplay are only kept apart if they were added up in a merge
		if (original.length > 1)
			p.original = original.map(({ user, ...part }) => part);
		else if (original[0].char !== p.char || original[0].level !== p.level)
			p.original = original.map(({ user, names, rp, ...part }) => part);
	}
	return keepChoices(before.toSpliced(index, 1), after);
}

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
/// merged. @before, @change: As for applyChange
function describeChange(before, { index, char, level, isReset })
{
	const from = before[index].char;
	const now = isReset ? getOriginal(before[index]) : [{ char, level }];
	const isSameName = now.length === 1 && now[0].char === from;
	return `${isReset ? 'Reset: ' : ''}${isSameName ? '' : `${from} → `}${now.map(describeCharacter).join(', ')}`;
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

/// The approval post with the award's characters. The link to the scene, the field that says it is waiting, and the note stay
function buildEditedSceneEmbed(message, award)
{
	const embed = message.embeds[0].toJSON();
	const scene = embed.fields.find(field => field.name === 'Scene');
	const fields = [...removeDataLinks(SceneUtils.buildSceneCharacterFields(getSceneFromAward(award))), scene, embed.fields.at(-1)];
	return placeNote(placeAssigned(new EmbedBuilder({ ...embed, fields }), award), award);
}

module.exports = { editScene };
