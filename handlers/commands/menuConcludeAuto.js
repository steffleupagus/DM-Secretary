const { ContextMenuCommandBuilder, MessageFlags } = require('discord.js')
const { ApplicationCommandType } = require(`../../utilities/enums.js`)
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`)
const ChanUtils = require(`../../utilities/channelUtils.js`)

///
/// Close the scene that the clicked message is in, as if its thread was archived, to try that in DEV. A scene can be closed again and
/// again this way. It also works in a channel that belongs to a player.
/// In a duel's mechanics thread, it closes the latest duel there instead, whichever message was clicked. That works once, as with archiving
///
async function execute(interaction)
{
	//Answer privately first: closing can take longer than Discord waits for an answer
	await interaction.deferReply({flags:MessageFlags.Ephemeral})

	const client = interaction.client;
	const messageId = interaction.targetId;
	const channel = interaction.channel;
	const message = await channel?.messages.fetch(messageId);

	const suffix = config.DEV ? "dev" : ""
	if (ChanUtils.isDuelMechanicsThread(channel))
	{
		const isClosed = await client.commands.get(`duel${suffix}`).autoClose(channel)
		await interaction.editReply({content:isClosed ? "Duel closed." : "No duel was closed. If there is one, the debug channel says why."})
		return
	}

	const command = `scene${suffix}`
	await client.commands.get(command).autoClose(message, true)
	await interaction.editReply({content:"Scene closed."})
}

const requiredRoles = [ config.role.Builder ]
module.exports = 
{
	data: new ContextMenuCommandBuilder()
		.setName('Conclude (Auto)')
		.setType(ApplicationCommandType.Message)
		.setDefaultPermission(false),
	execute: execute,
	whitelistRoles: requiredRoles,
	build:config.DEV
};