const { EmbedBuilder, MessageFlags, SlashCommandBuilder } = require('discord.js');
const DuelUtils	= require(`../../utilities/funcsDuel.js`)
const Awards	= require(`../../utilities/awards/index.js`)
const Utils		= require(`../../utilities/utilFuncs.js`)
const Mutex		= require(`../../utilities/mutexUtils.js`)
const { describeError } = require(`../../utilities/errorUtils.js`)
//const Log		= require(`../../utilities/loggerUtils.js`)
const mod		= process.env.mod || "";
const config	= require(`../../config/${mod}_config.json`);
const util		= require('util')

///
/// Close the duel in this channel. The feature flag (plan §14) decides how: 'on' uses the award pipeline; 'off' and 'shadow'
/// use the old flow, and 'shadow' then compares the two.
/// @message: the message picked from the menu (menuConclude), if it was closed that way. Only moderators can.
///
async function execute(interaction, message=null) {
	const ephemeral	= (message || config.DEV) ? {flags:MessageFlags.Ephemeral} : {}
	const channel	= interaction.channel;
	const user		= interaction.user;
	const reply		= await interaction.deferReply({withResponse:true, ...ephemeral})

	const feature = Awards.featureOf('duel');
	if (feature === 'on') {
		// Reports its own errors and answers the interaction itself
		await Awards.close('duel', { interaction, force: !!message, args: { message } });
		return;
	}

	// What the old flow decided, if it got as far as the DMs
	let closed = null;
	try {
		const response = await DuelUtils.processDuel(channel, user, message, data => { closed = data; });
		if (response !== true)
			await interaction.editReply(response);
		else if (interaction.ephemeral)
			await interaction.editReply("Done")
		else
			await interaction.deleteReply();
	} catch (error) {
		throw explainError(error, message)
	}

	if (feature === 'shadow' && closed)
		await compareDuel(interaction, message, closed);
}

///
/// What to tell the user when the old flow throws.
/// A refusal ("No duel found") is passed on as it is. Anything else is a fault: the log gets all of it, and the user gets
/// what failed and where, because the message alone can be as vague as "Received one or more errors".
/// @message: the message picked from the menu, if there was one, to show which duel it was
///
function explainError(error, message=null)
{
	if (error instanceof Mutex.MutexException)
		return error.message;

	const picked = message?.url ? `Duel: ${message.url}\n` : "";
	// The depth reaches the nested errors, which the default cuts off
	console.error(`Duel failed\n${picked}`, util.inspect(error, { depth: 8 }));
	return `${picked}\`\`\`\n${describeError(error)}\n\`\`\``;
}

/// Shadow mode: work the same duel out with the pipeline, and post any differences to the debug channel. Never throws.
async function compareDuel(interaction, message, closed)
{
	const { winner, loser } = closed;
	await Awards.shadow('duel', {
		channel: interaction.channel, client: interaction.client, by: interaction.user.id,
		mode: message ? 'context' : 'command', force: !!message,
		// The duel is over, so "the latest one" would find nothing. The winner may have been picked by hand.
		args: { startId: closed.id, winner: { user: winner.uid, char: winner.char } },
		old: [winner, loser].map(({ uid, char, level, xp }) => ({ user: uid, char, level, xp: xp.xp })),
		link: closed.link,
	});
}

async function run(client, message, command, args) {
	const channel = message.channel;
	const user = message.author;

	const reply = await channel.send(`●●● ${client.user.username} is thinking...`)
	try {
		const response = await DuelUtils.processDuel(channel, user, null);
		if (response === true)
			reply.delete();
		else
			await reply.edit(response);
	} catch (error) {
		await reply.edit(`There was an error executing this command:\n${explainError(error)}`);
	}

	message.delete()
}

///
/// Clicks on duel messages. What is on the message decides who handles it, not the feature flag: awards posted by the
/// pipeline and by the old flow both keep working after the flag changes (plan §14.4).
///
async function button(interaction) {
	const subCommand = interaction.customId;

	// The pipeline's own questions are replies to /duel, so their clicks arrive here too. They are already being waited for.
	if (!subCommand.startsWith("duel."))
		return;

	if ("duel.startDuel" == subCommand) {
		const client = interaction.client;
		client.commands.get('startduel').execute(interaction)
		return;
	}
	else if (Awards.hasAward(interaction.message)) {
		await Awards.handleComponent('duel', interaction);
		return;
	}
	else if ("duel.transcript" == subCommand) {
		await interaction.deferReply({ephemeral:true});
		const transcript = await DuelUtils.generateTranscriptFromLog(interaction.message);
		await interaction.editReply({embeds:[...transcript]});
		return;
	}
	else if ("duel.undo" == subCommand) {
		await interaction.deferReply();
		await DuelUtils.undoApproval(interaction.message, interaction.client)
		await interaction.deleteReply();
		return;
	}

	await interaction.deferReply();
	const confirmResult = await DuelUtils.approveDuel(interaction.message,
													  interaction.user,
													  subCommand)
	await interaction.deleteReply();
}

const data = new SlashCommandBuilder()
	.setName(`duel${config.DEV ? "dev" : ""}`)
	.setDescription('Conclude a duel')

module.exports = {
	data: data,
	execute: execute,
	message: run,
	button: button,
	// No select(): every select box on a duel is one of the pipeline's questions, which wait for the answer themselves

	build:config.PRODUCTION || config.DEV
};

const requiredRoles = [ config.role.Builder, config.role.Staff, config.role.Helper, config.role.OffDutyHelper ]
if (config.DEV) {
	module.exports.aliases = ["duel"]
	module.exports.whitelistRoles = requiredRoles
}