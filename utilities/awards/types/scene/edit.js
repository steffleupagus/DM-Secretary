///
/// The Edit button on a scene's approval post that has an award file: a DM gives an entry to another of the player's characters, makes it
/// an NPC, or skips it. Two entries that become the same character are merged. cmd_EndScene.js sends the clicks here.
///
/// The questions are the live bot's (askEdit in funcsScene.js). Everyone can see them in the DMs' channel, and who changed what stays
/// there. Scene 7 replaces them.
///
const { EmbedBuilder } = require('discord.js');
const SceneUtils = require('../../../funcsScene.js');
const { STATUS } = require('../../constants.js');
const { placeNote } = require('../../notes.js');
const { consolidateData } = require('../../participants/roleplay.js');
const { reportFault } = require('../../report.js');
// Called through the file, so that tests can swap the database for one in memory
const StatusStore = require('../../statusStore.js');
const { saveAward } = require('../../store.js');
const { REFUSAL: COMMON, runLocked, tell } = require('./approval.js');
const { dropLinks, toLiveData, toParticipants } = require('./award.js');
const { calculate } = require('./calc.js');

/// What the DM is told when nothing was changed
const REFUSAL =
{
	...COMMON,
	CANCELED: 'Nothing was changed.',
	UNFINISHED: 'This scene was cut off while it was being approved, so it can\'t be changed. Click Approve, which finishes it or says what to do.',
	CHANGED: 'Someone else edited this scene meanwhile, so nothing was changed. Click Edit again to see it as it is now.',
};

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
		const refusal = await refuse(message, award);
		before = refusal ? null : award.participants;
		return refusal ?? 'One moment…';
	});
	if (!before)
		return;

	let change;
	try
	{
		change = await SceneUtils.askEdit(interaction, toLiveData({ participants: before }));
	}
	catch (error)
	{
		await reportFault(error, { client, type: 'scene', channel: message.channelId, post: message.url, step: 'edit' });
		return await tell(interaction, REFUSAL.FAILED);
	}
	if (!change)
		return await tell(interaction, REFUSAL.CANCELED);

	await runLocked(interaction, 'edit', async (award) =>
	{
		const refusal = await refuse(message, award);
		if (refusal)
			return refusal;
		// A note added meanwhile is fine: it stays
		if (JSON.stringify(award.participants) !== JSON.stringify(before))
			return REFUSAL.CHANGED;

		// Merge what is the same character now, and work out the exp and RPP again
		const characters = consolidateData(change.data);
		const edited = { ...award, participants: toParticipants(characters, calculate(characters)) };
		await saveAward(message, edited, { embeds: [showCharacters(message, edited)] });
		const what = change.from === change.to ? change.to : `${change.from} → ${change.to}`;
		return `**Edit Complete**\n${what} · [Updated](${message.url}) by ${interaction.user}`;
	});
}

/// Why a scene can't be changed, or null if it can: it must be waiting, with no approval that was cut off, as that may have paid already
async function refuse(message, award)
{
	if (award.status !== STATUS.PENDING)
		return REFUSAL.DECIDED;
	return await StatusStore.mongoStatus().get(message.id) ? REFUSAL.UNFINISHED : null;
}

/// The approval post with the award's characters. The link to the scene, the field that says it is waiting, and the note stay
function showCharacters(message, award)
{
	const embed = message.embeds[0].toJSON();
	const scene = embed.fields.find(field => field.name === 'Scene');
	const fields = [...dropLinks(SceneUtils.characterFields(toLiveData(award))), scene, embed.fields.at(-1)];
	return placeNote(new EmbedBuilder({ ...embed, fields }), award);
}

module.exports = { editScene };
