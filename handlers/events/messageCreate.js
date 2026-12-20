const { runHandlers } = require(`../../utilities/messageHandlers.js`)
async function execute(client, message)
{
	if (message.author.bot)
	{
		await runHandlers(client, message, "Create");
		return;
	}

	const prefix = client.config.prefix;
	//If it starts with the command character, process it as command
	if (message.content.startsWith(prefix))//&& message.guild.id == client.config.GUILDID)
	{
		const args = message.content.slice(prefix.length).trim().split(/ +/g);
		const commandName = args.shift().toLowerCase();
		const command = client.commands.get(commandName);
		if (command)
		{
			if (command.hasOwnProperty("build") && !command.build) return;
			const name = command.data.name
			const commands = await message.guild.commands.fetch().catch(console.error);
			const commandId = commands.findKey(cmd=> cmd.name === name);
			const reply = `\`~${commandName}\` is no longer supported. Use </${name}:${commandId}> instead.`;
			await message.reply(reply);
			await message.delete();
		}
		return;
	}

	//Finally, if we're all the way through here, check for RP messages
	await runHandlers(client, message, "Create");
}

module.exports = {
	name: 'messageCreate',
	execute: execute
};