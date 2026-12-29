const { ContextMenuCommandBuilder, MessageFlags } = require('discord.js')
const { ApplicationCommandType } = require(`../../utilities/enums.js`)
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`)

///
/// Close the scene that the clicked message is in, as if its thread was archived, to try that in DEV. A scene can be closed again and
/// again this way. It also works in a channel that belongs to a player
///
async function execute(interaction)
{
	//Answer privately first: closing can take longer than Discord waits for an answer
	await interaction.deferReply({flags:MessageFlags.Ephemeral})

	const client = interaction.client;
	const messageId = interaction.targetId;
	const channel = interaction.channel;
	const message = await channel?.messages.fetch(messageId);

	const command = `scene${config.DEV ? "dev" : ""}`
	await client.commands.get(command).autoClose(message, true)
	await interaction.editReply({content:"Scene closed."})
}

const requiredRoles = [ config.role.Builder ]
module.exports = 
{
	data: new ContextMenuCommandBuilder()
		.setName('Conclude Scene (Auto)')
		.setType(ApplicationCommandType.Message)
		.setDefaultPermission(false),
	execute: execute,
	whitelistRoles: requiredRoles,
	build:config.DEV
};