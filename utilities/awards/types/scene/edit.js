///
/// The Edit button on a scene's approval post that has an award file: a DM gives an entry to another of the player's characters, makes it
/// an NPC, or skips it. Two entries that become the same character are merged. cmd_EndScene.js sends the clicks here.
///
/// The questions are the live bot's (askCharacterReassignment in funcsScene.js). Everyone can see them in the DMs' channel, and who changed what stays
/// there. Scene 7 replaces them.
///
const { EmbedBuilder } = require('discord.js');
const SceneUtils = require('../../../funcsScene.js');
const { LEVEL, STATUS } = require('../../constants.js');
const { placeNote } = require('../../notes.js');
const { consolidateData } = require('../../participants/roleplay.js');
const { CLICK_REPLY } = require('../../replies.js');
const { reportFault } = require('../../report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusRecordDB = require('../../statusRecordDB.js');
const { saveAwardToPost } = require('../../awardFile.js');
const { runLocked, sendSceneClickReply } = require('./approval.js');
const { removeDataLinks, getSceneFromAward, buildSceneCharacters } = require('./award.js');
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
		change = await SceneUtils.askCharacterReassignment(interaction, getSceneFromAward({ participants: before }));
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

		// Merge what is the same character now, and work out the exp and RPP again
		const characters = consolidateData(change.data);
		const edited = { ...award, participants: keepChoices(before, buildSceneCharacters(characters, calcSceneRewards(characters))) };
		await saveAwardToPost(message, edited, { embeds: [buildEditedSceneEmbed(message, edited)] });
		return `**Edit Complete**\n${describeChange(change)}\n${CLICK_REPLY.COMMON.UPDATED_BY(message.url, interaction.user.id)}`;
	});
}

/// What was changed, for the answer to the DM: the name before, if it is another one now, then the name with the level, NPC or Skip, as on the post
function describeChange({ from, to, level })
{
	const kind = { [LEVEL.NPC]: 'NPC', [LEVEL.SKIP]: 'Skip' }[level] ?? level;
	return `${from === to ? '' : `${from} → `}${to} (${kind})`;
}

///
/// Copy the choices that were made for NPCs before an Undo (reassign) to the edited characters. Only for an NPC that is still the same: an entry that
/// was changed or merged has to be chosen for again.
/// @before, @after: The award's characters before and after the edit. → @after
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
	return placeNote(new EmbedBuilder({ ...embed, fields }), award);
}

module.exports = { editScene };
