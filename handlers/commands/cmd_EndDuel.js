const { EmbedBuilder, MessageFlags, SlashCommandBuilder } = require('discord.js');
const DuelUtils	= require(`../../utilities/funcsDuel.js`)
const Utils		= require(`../../utilities/utilFuncs.js`)
//const Log		= require(`../../utilities/loggerUtils.js`)
const mod		= process.env.mod || "";
const config	= require(`../../config/${mod}_config.json`);
const util		= require('util')

async function execute(interaction, message=null) {
	// Private when a moderator concludes a duel from the message menu, or when a tester in DEV asks for it with the
	// "private" option. The questions are then private too
	const isPrivate	= message || (config.DEV && interaction.options.getBoolean("private"))
	const ephemeral	= isPrivate ? {flags:MessageFlags.Ephemeral} : {}
	const reply		= await interaction.deferReply({withResponse:true, ...ephemeral})

	// Filled in only if the duel went through to the DMs
	let closed = null;
	try {
		const response = await DuelUtils.processDuel(interaction, message, data => { closed = data; });
		if (response !== true)
			await interaction.editReply(response);
		else if (interaction.ephemeral)
			await interaction.editReply("Done")
		else
			await interaction.deleteReply();
	} catch (error) {
		throw error.message
	}

	// The duel is closed and answered by now, so this can't hold it up
	if (closed)
		await runShadow(interaction.client, closed);
}

///
/// Shadow mode: compare this duel with what the new award code makes of it (utilities/awards/shadow.js).
/// config.FEATURES.AWARDS.DUEL picks what the new code does. Restart after changing it:
///   "off"      nothing
///   "shadow"   this comparison
///   "on"       the approval post gets an award file, made while the duel is closed (postApproval in funcsDuel.js)
///
async function runShadow(client, closed) {
	try {
		if (config.FEATURES.AWARDS.DUEL !== "shadow")
			return;
		// Loaded here rather than at the top of the file, so that a problem in the new code can't stop /duel from loading
		const { shadowDuel } = require(`../../utilities/awards/shadow.js`);
		await shadowDuel(client, closed);
	} catch (error) {
		console.error("Shadow mode failed:", error);
	}
}

async function button(interaction) {
	const subCommand = interaction.customId;

	// Clicks on a question asked while closing a duel can land here too, because it belongs to this command. Their ids
	// don't start with "duel.", and they are answered where the question was asked (utilities/awards/prompts.js)
	if (!subCommand.startsWith("duel."))
		return;

	if ("duel.startDuel" == subCommand) {
		const client = interaction.client;
		client.commands.get('startduel').execute(interaction)
		return;
	}
	else if ("duel.transcript" == subCommand) {
		await interaction.deferReply({ephemeral:true});
		const transcript = await DuelUtils.generateTranscriptFromLog(interaction.message);
		await interaction.editReply({embeds:[...transcript]});
		return;
	}
	else if ("duel.undo" == subCommand) {
		// A post with an award file is undone from the file (Duel 7). Only the DM who clicked sees the answer
		if (hasAwardFile(interaction.message)) {
			await interaction.deferReply({flags:MessageFlags.Ephemeral});
			const { undoDuel } = require(`../../utilities/awards/undo.js`);
			await undoDuel(interaction);
			return;
		}
		await interaction.deferReply();
		await DuelUtils.undoApproval(interaction.message, interaction.client)
		await interaction.deleteReply();
		return;
	}
	else if ("duel.reopen" == subCommand) {
		// Puts a rejected duel back up for approval (Duel 8). Only posts with an award file have this button, and only the DM
		// who clicked sees the answer
		await interaction.deferReply({flags:MessageFlags.Ephemeral});
		const { reopenDuel } = require(`../../utilities/awards/undo.js`);
		await reopenDuel(interaction);
		return;
	}
	else if ("duel.backdate" == subCommand) {
		// DEV only: move the duel back a day in its award file, to try a late approval. Ignored on the live bot
		if (!config.DEV)
			return;
		await interaction.deferReply({flags:MessageFlags.Ephemeral});
		const { backdateDuel } = require(`../../utilities/awards/approval.js`);
		await backdateDuel(interaction);
		return;
	}

	// A post with an award file is decided from the file (Duel 5). Only the DM who clicked sees the answer
	if (hasAwardFile(interaction.message)) {
		await interaction.deferReply({flags:MessageFlags.Ephemeral});
		const { decideDuel } = require(`../../utilities/awards/approval.js`);
		await decideDuel(interaction);
		return;
	}

	await interaction.deferReply();
	const confirmResult = await DuelUtils.approveDuel(interaction.message,
													  interaction.user,
													  subCommand)
	await interaction.deleteReply();
}

///
/// Whether an approval post has an award file. Posts made before Duel 5, or while the setting was off, don't: those still use
/// their Data link
///
function hasAwardFile(message) {
	try {
		// Loaded here, so that a problem in the new code can't stop /duel from loading. The post still has its Data link then
		return require(`../../utilities/awards/store.js`).hasAward(message);
	} catch (error) {
		console.error("Could not check for an award file:", error);
		return false;
	}
}

const data = new SlashCommandBuilder()
	.setName(`duel${config.DEV ? "dev" : ""}`)
	.setDescription('Conclude a duel')

// Only DEV has this option, for testing the same duel again and again (see isTest in funcsDuel.js)
if (config.DEV) {
	data.addBooleanOption(option => option
		.setName('private')
		.setDescription('Test run: only you see it, and the duel can be closed again')
		.setRequired(false))
}

module.exports = {
	data: data,
	execute: execute,
	button: button,

	build:config.PRODUCTION || config.DEV
};

const requiredRoles = [ config.role.Builder, config.role.Staff, config.role.Helper, config.role.OffDutyHelper ]
if (config.DEV) {
	module.exports.aliases = ["duel"]
	module.exports.whitelistRoles = requiredRoles
}