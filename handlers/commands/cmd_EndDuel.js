const { EmbedBuilder, MessageFlags, SlashCommandBuilder } = require('discord.js');
const DuelUtils	= require(`../../utilities/funcsDuel.js`)
const Utils		= require(`../../utilities/utilFuncs.js`)
//const Log		= require(`../../utilities/loggerUtils.js`)
const mod		= process.env.mod || "";
const config	= require(`../../config/${mod}_config.json`);
const { hasAwardFile } = require(`../../utilities/awards/awardFile.js`)
const { LAYOUT, PREFIX, THUMB } = require(`../../utilities/awards/constants.js`)
const { CLICK_REPLY } = require(`../../utilities/awards/replies.js`)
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

/// Close the latest duel in a thread without asking anyone, as when the thread is archived. Gives whether one was closed
async function autoClose(thread) {
	return await DuelUtils.autoCloseDuel(thread);
}

async function button(interaction) {
	const subCommand = interaction.customId;

	// Clicks on a question asked while closing a duel can land here too, because it belongs to this command. Their ids
	// don't start with "duel.", and they are answered where the question was asked (utilities/awards/closingPrompts.js)
	if (!subCommand.startsWith(PREFIX.DUEL))
		return;

	if ("duel.startDuel" == subCommand) {
		const client = interaction.client;
		client.commands.get('startduel').execute(interaction)
		return;
	}
	// Every other button is on an approval post, and works from its award file. Only posts from before Duel 5 have none
	if (!hasAwardFile(interaction.message)) {
		await interaction.reply({embeds:[{description:`${CLICK_REPLY.COMMON.BUTTONS_EXPIRED}\n${LAYOUT.SPACER}`, thumbnail:{url:THUMB.DUEL}}], flags:MessageFlags.Ephemeral});
		return;
	}
	// A button that isn't in the list does nothing, so that it can't decide a duel by accident
	const action = duelButtonActions[subCommand];
	if (action)
		await handleDuelButton(interaction, action);
}

///
/// What each button on an approval post does, by its customId. Each action:
///   run     gives the function that does it. It is loaded on the click, so that a problem in it can't stop /duel from loading
///   popup   it opens with a pop-up, so the click isn't answered first: Discord allows a pop-up only as a click's first answer.
///           The action must then answer the click itself, as Note does
///   dev     DEV only: the live bot ignores the click
/// Every other action is answered privately first, so only the DM who clicked sees what it says
///
const duelButtonActions = {
	"duel.approve":  { run: () => require(`../../utilities/awards/approval.js`).decideDuel },	// approve (Duel 5)
	"duel.decline":  { run: () => require(`../../utilities/awards/approval.js`).decideDuel },	// reject, after asking how to explain it (Duel 8)
	"duel.undo":     { run: () => require(`../../utilities/awards/undo.js`).undoDuel },		// take back an approval (Duel 7)
	"duel.reopen":   { run: () => require(`../../utilities/awards/undo.js`).reopenDuel },		// take back a rejection (Duel 8)
	"duel.note":     { run: () => require(`../../utilities/awards/notes.js`).editNote, popup: true },	// add, edit or remove the note (Duel 9)
	"duel.edit":     { run: () => require(`../../utilities/awards/edit.js`).editDuel },		// change the winner or the exp by hand (Duel 10)
	"duel.calcs":    { run: () => require(`../../utilities/awards/types/duel/details.js`).showDuelCalcs },		// how each amount was worked out (Duel 15)
	"duel.inspect":  { run: () => require(`../../utilities/awards/types/duel/details.js`).showDuelInspect },	// who did what, and why (Duel 15)
	// Move the duel back a day in its file, to try a late approval
	"duel.backdate": { run: () => require(`../../utilities/awards/approval.js`).backdateDuel, dev: true },
	// Break on purpose, to try the error report
	"duel.break":    { run: () => require(`../../utilities/awards/approval.js`).breakDuel, dev: true },
};

///
/// Run one of the actions above for a click on an approval post.
///
async function handleDuelButton(interaction, action) {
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
	autoClose: autoClose,
	// Exported for the tests, which add a pop-up action of their own
	duelButtonActions: duelButtonActions,

	build:config.PRODUCTION || config.DEV
};

const requiredRoles = [ config.role.Builder, config.role.Staff, config.role.Helper, config.role.OffDutyHelper ]
if (config.DEV) {
	module.exports.aliases = ["duel"]
	module.exports.whitelistRoles = requiredRoles
}