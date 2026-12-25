const { ApplicationCommandType } = require(`../../utilities/enums.js`)
const { ContextMenuCommandBuilder, MessageFlags } = require('discord.js')
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`)
const Utils = require(`../../utilities/utilFuncs.js`)
const { runHandlerSafely } = require(`../../utilities/messageHandlers.js`)

const requiredRoles = [ config.role.Moderator ];

async function execute(interaction)
{
	const user  = interaction.user;
	const client = interaction.client;
	const messageId = interaction.targetId;
	const channel = interaction.channel;
	const message = await channel?.messages.fetch(messageId);
	const ephemeral = {flags:MessageFlags.Ephemeral}

	if (!message)
		return interaction.reply({ 	content: 'No message found', ...ephemeral });

	if (!message.author.bot)
	{
		const author = await interaction.guild.members.fetch(message.author)
	}

	let reply = `Processing [message](${message.url})\n`
	await interaction.reply({ content: reply, ...ephemeral });

	await Utils.asyncArrayForEach(client.messageHandlers, async (handler) =>
	{
		if (!handler.menu) return;

		const roles = handler.menuRoles;
		if (roles && !Utils.hasAnyRole(interaction.member, roles))
			return;

		// A handler that breaks is named in the reply, and the others still run
		const worked = await runHandlerSafely(handler, message, "Menu", async () =>
		{
			const shouldHandle = await handler.shouldHandle(client, message);
			if (shouldHandle)
			{
				reply += `Matched Handler: ${handler.name}\n`
				// The handler still has to run if the reply can't be updated, for example because it was dismissed
				await interaction.editReply({ content: reply }).catch(console.error);
				// Most handlers do the same as for a new message. Some have their own function for the menu
				const handle = handler.handleMenu ?? handler.handleCreate
				const result = await handle(client, message)
				// Either can return a line that says what it did. Anything else it returns, such as a reaction, isn't for the reply
				if (result && typeof result === 'string')
					reply += `${result}\n`
			}
		});
		if (!worked)
			reply += `⚠️ Handler failed: ${handler.name}\n`
	});
	await interaction.editReply({ content: reply }).catch(console.error);
}

module.exports =
{
	data: new ContextMenuCommandBuilder()
		.setName('Process message')
		.setType(ApplicationCommandType.Message)
		.setDefaultPermission(false),
	whitelistRoles: requiredRoles,
	execute: execute,

	build:config.PRODUCTION || config.DEV
};