///
/// The Edit button on a scene's approval post that has an award file: a DM gives an entry to another of the player's characters, makes it
/// an NPC, or skips it. Two entries that become the same character are merged. Reset undoes all that was edited about an entry.
/// cmd_EndScene.js sends the clicks here.
///
/// If a player chose who gets the exp of an NPC or a Level 20 before the scene was undone, any edit of that entry forgets the choice, also picking the
/// same again.
///
/// The questions are the live bot's (askCharacterReassignment in funcsScene.js). Everyone can see them in the DMs' channel, and who changed what stays
/// there. Scene 7 replaces them.
///
const { EmbedBuilder } = require('discord.js');
const SceneUtils = require('../../../funcsScene.js');
const { LEVEL, STATUS } = require('../../constants.js');
const { placeNote } = require('../../notes.js');
const { consolidateData } = require('../../participants/roleplay.js');
const { createSceneCharacter } = require('../../record.js');
const { CLICK_REPLY } = require('../../replies.js');
const { reportFault } = require('../../report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('../../statusRecordDB.js');
const { saveAwardToPost } = require('../../awardFile.js');
const { runLocked, sendSceneClickReply } = require('./approval.js');
const { removeDataLinks, getSceneFromAward, buildSceneCharacters, placeAssigned } = require('./award.js');
const { calcSceneRewards } = require('./calc.js');

///
/// Change one entry of a scene.
/// Works in three steps: check that the scene may be changed, ask the DM, then work everyone's exp out again and save it. The post isn't
/// locked while the DM is asked, so the last step checks again.
/// @interaction: The click on Edit, already answered (deferReply)
///
async function editScene(interaction)
{
	const { message, client } = interaction;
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
		change = await SceneUtils.askCharacterReassignment(interaction, getSceneFromAward({ participants: before }), (i) => canReset(before[i]));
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
		return `**Edit Complete**\n${describeChange(before, change)}\n${CLICK_REPLY.COMMON.UPDATED_BY(message.url, interaction.user.id)}`;
	});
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

/// An entry as it was, to work the scene out again with. @part: One of getOriginal
function restoreEntry({ takesRpp, ...part })
{
	const entry = createSceneCharacter(part);
	// Only says that it gets RPP. How much is worked out again
	entry.reward.rpp.calc = takesRpp ? 1 : 0;
	return entry;
}

///
/// The characters after an edit: what is the same character now is merged, and everyone's exp and RPP is worked out again. An entry that isn't what it
/// was when the scene was closed remembers that (original), for Reset.
/// @before: The award's characters. They aren't changed
/// @change: The answers, from askCharacterReassignment in funcsScene.js
///
function applyChange(before, { data, index, isReset })
{
	// Reset puts what the entry was in its place. Otherwise the answers have the same entries, with one changed
	const entries = isReset ? before.toSpliced(index, 1, ...getOriginal(before[index]).map(restoreEntry)) : before;
	const changed = isReset ? getSceneFromAward({ participants: entries }) : data;
	// Noted first, because merging changes the list
	const sources = changed.map(({ user, char }, i) => ({ user, char, original: getOriginal(entries[i]) }));

	const characters = consolidateData(changed);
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

/// What was changed, for the answer to the DM: the name before, if it is another one now, then the name with the level, NPC or Skip, as on the post.
/// A reset can give several, if they were merged. @before, @change: As for applyChange
function describeChange(before, { from, to, level, index, isReset })
{
	const describe = (p) => `${p.char} (${{ [LEVEL.NPC]: 'NPC', [LEVEL.SKIP]: 'Skip' }[p.level] ?? p.level})`;
	const now = isReset ? getOriginal(before[index]) : [{ char: to, level }];
	const isSameName = now.length === 1 && now[0].char === from;
	return `${isReset ? 'Reset: ' : ''}${isSameName ? '' : `${from} → `}${now.map(describe).join(', ')}`;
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
