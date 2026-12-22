const { EmbedBuilder, MessageFlags, SlashCommandBuilder } = require('discord.js');
const DuelUtils	= require(`../../utilities/funcsDuel.js`)
const Utils		= require(`../../utilities/utilFuncs.js`)
//const Log		= require(`../../utilities/loggerUtils.js`)
const mod		= process.env.mod || "";
const config	= require(`../../config/${mod}_config.json`);
const { hasAward } = require(`../../utilities/awards/store.js`)
const { LAYOUT, THUMB } = require(`../../utilities/awards/constants.js`)
const util		= require('util')

async function execute(interaction, message=null) {
	// Private when a moderator concludes a duel from the message menu, or when a tester in DEV asks for it with the
	// "private" option. The questions are then private too
	const isPrivate	= message || (config.DEV && interaction.options.getBoolean("private"))
	const ephemeral	= isPrivate ? {flags:MessageFlags.Ephemeral} : {}
	const reply		= await interaction.deferReply({withResponse:true, ...ephemeral})

	try {
		const response = await DuelUtils.processDuel(interaction, message);
		if (response !== true)
			await interaction.editReply(response);
		else if (interaction.ephemeral)
			await interaction.editReply("Done")
		else
			await interaction.deleteReply();
	} catch (error) {
		throw error.message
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
	// Every other button is on an approval post, and works from its award file. Only posts from before Duel 5 have none
	if (!hasAward(interaction.message)) {
		await interaction.reply({embeds:[{description:`${NO_FILE}\n${LAYOUT.SPACER}`, thumbnail:{url:THUMB.DUEL}}], flags:MessageFlags.Ephemeral});
		return;
	}
	await runFileAction(interaction, fileActions[subCommand] ?? fileActions.decide);
}

/// What a DM is told who clicks a button on a post without an award file
const NO_FILE = "This post is too old for its buttons to work: it has no award file. Nothing was changed."

///
/// What each button on an approval post does, by its customId. `decide` is for every other button: Approve, Reject, and the four old
/// buttons that posts from before Edit can still show, which only bring the post's buttons up to date. Each action:
///   run     gives the function that does it. It is loaded on the click, so that a problem in it can't stop /duel from loading
///   popup   it opens with a pop-up, so the click isn't answered first: Discord allows a pop-up only as a click's first answer.
///           The action must then answer the click itself, as Note does
///   dev     DEV only: the live bot ignores the click
/// Every other action is answered privately first, so only the DM who clicked sees what it says
///
const fileActions = {
	"decide":        { run: () => require(`../../utilities/awards/approval.js`).decideDuel },	// approve or reject (Duel 5, 8)
	"duel.undo":     { run: () => require(`../../utilities/awards/undo.js`).undoDuel },		// take back an approval (Duel 7)
	"duel.reopen":   { run: () => require(`../../utilities/awards/undo.js`).reopenDuel },		// take back a rejection (Duel 8)
	"duel.note":     { run: () => require(`../../utilities/awards/notes.js`).noteClick, popup: true },	// add, edit or remove the note (Duel 9)
	"duel.edit":     { run: () => require(`../../utilities/awards/edit.js`).editDuel },		// change the winner or the exp by hand (Duel 10)
	// Move the duel back a day in its file, to try a late approval
	"duel.backdate": { run: () => require(`../../utilities/awards/approval.js`).backdateDuel, dev: true },
	// Break on purpose, to try the error report
	"duel.break":    { run: () => require(`../../utilities/awards/approval.js`).breakDuel, dev: true },
};

///
/// Run one of the actions above for a click on an approval post.
///
async function runFileAction(interaction, action) {
	// A DEV-only button does nothing on the live bot
	if (action.dev && !config.DEV)
		return;
	// Answer privately first, unless the action opens with a pop-up
	if (!action.popup)
		await interaction.deferReply({flags:MessageFlags.Ephemeral});
	await action.run()(interaction);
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
	// Exported for the tests, which add a pop-up action of their own
	fileActions: fileActions,

	build:config.PRODUCTION || config.DEV
};

const requiredRoles = [ config.role.Builder, config.role.Staff, config.role.Helper, config.role.OffDutyHelper ]
if (config.DEV) {
	module.exports.aliases = ["duel"]
	module.exports.whitelistRoles = requiredRoles
}