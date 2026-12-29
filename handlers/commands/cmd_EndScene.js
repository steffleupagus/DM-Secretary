const { MessageFlags, SlashCommandBuilder } = require('discord.js');
const SceneUtils = require(`../../utilities/funcsScene.js`)
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const Activity  = require(`../../utilities/activityUtils.js`)
const { hasAwardFile } = require(`../../utilities/awards/awardFile.js`)

///
/// What the buttons on an approval post with an award file do, by customId. Loaded on the click, so that a problem in it can't stop /scene
/// from loading. popup is for one that opens with a pop-up, which Discord allows only as a click's first answer, so the action answers
/// the click itself. dev is for DEV only: the live bot ignores the click. Travel and Assign XP aren't here, because they work the same with and without a file.
///
const loadSceneApproval = () => require(`../../utilities/awards/types/scene/approval.js`)
const sceneButtonActions = {
	"scene.approve": { run: (interaction) => loadSceneApproval().approveScene(interaction) },
	"scene.decline": { run: (interaction) => loadSceneApproval().rejectScene(interaction) },
	"scene.undo":    { run: (interaction) => loadSceneApproval().undoScene(interaction) },
	"scene.edit":    { run: (interaction) => require(`../../utilities/awards/types/scene/edit.js`).editScene(interaction) },
	"scene.note":    { run: (interaction) => require(`../../utilities/awards/notes.js`).editNote(interaction), popup: true },
	"scene.backdate": { run: (interaction) => loadSceneApproval().backdateScene(interaction), dev: true },
	"scene.unknown": { run: (interaction) => require(`../../utilities/awards/types/scene/edit.js`).forgetPlayer(interaction), dev: true },
	"scene.break":   { run: (interaction) => loadSceneApproval().breakScene(interaction), dev: true },
}

async function execute(interaction, message=null) {
	//Private when staff conclude a scene from the message menu, or when a tester in DEV asks for it with the "private" option
	const isPrivate = Boolean(message || (config.DEV && interaction.options.getBoolean("private")))
	await interaction.deferReply(isPrivate ? {flags:MessageFlags.Ephemeral} : {})
	try {
		const response = await SceneUtils.processScene(interaction, message);
		//A whole reply: the scene is still open, so it doesn't count as activity
		if (typeof response === "object") {
			await interaction.editReply(response);
			return;
		}
		let reply;
		if (response !== true)
			reply = await interaction.editReply({content:`${response}`, embeds:[], components:[]});
		else
			reply = await interaction.editReply({content:"",components:[]});
		Activity.updateActivity(reply);
	} catch (error) {
		console.log(error, error.stack, Error().stack)
		await interaction.editReply({content:`${error.message}`, embeds:[], components:[]});
		throw error.message
	}
}

/// Close a scene without asking anyone. force also closes it in a channel that belongs to a player
async function autoClose(message, force = false) {
	await SceneUtils.autoCloseScene(message, force)
}

async function run(client, message, command, args) {
	const reply = await message.reply("*This command has been disabled. Please use `/scene` going forward.*")
	message.delete()
	return
}

async function button(interaction) {
	const subCommand = interaction.customId;
	console.log(subCommand)

	const action = hasAwardFile(interaction.message) ? sceneButtonActions[subCommand] : null;
	if (action) {
		if (action.dev && !config.DEV) return;
		//Answered first, and privately, so that only the DM who clicked sees what it says
		if (!action.popup) await interaction.deferReply({flags:MessageFlags.Ephemeral});
		await action.run(interaction);
		return;
	}

	//A post without a file, or a button that works the same either way
	switch(subCommand) {
		case "scene.approve":
			await SceneUtils.handleApprove(interaction);
			return;
		case "scene.decline":
			await SceneUtils.handleReject(interaction);
			return;
		case "scene.npc":
			await SceneUtils.handleNPC(interaction);
			return;
		case "scene.edit":
			await SceneUtils.handleEdit(interaction);
			return;
		case "scene.undo":
			await SceneUtils.handleUndo(interaction);
			return;
	}
	return;
}

async function select(interaction) {
	const subCommand = interaction.customId;
	const values = interaction.values.join(", ")
	return;
}

const data = new SlashCommandBuilder()
	.setName(`scene${config.DEV ? "dev" : ""}`)
	.setDescription('Conclude a scene')

//Only DEV has this option, for testing the same scene again and again (see isTest in funcsScene.js)
if (config.DEV) {
	data.addBooleanOption(option => option
		.setName('private')
		.setDescription('Test run: only you see it, and the scene can be closed again')
		.setRequired(false))
}

module.exports = {
	data: data,
	execute: execute,
	message: run,
	button: button,
	select: select,
	autoClose: autoClose,
	build:config.PRODUCTION||config.DEV
};

const requiredRoles = [ config.role.Builder, config.role.Staff, config.role.Helper, config.role.OffDutyHelper ]
if (config.DEV) {
	module.exports.aliases = ["scene"]
	module.exports.whitelistRoles = requiredRoles
}