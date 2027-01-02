const ChanUtils = require(`../../utilities/channelUtils.js`)
const Tupper = require(`../../utilities/tupperUtils.js`)
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);

async function execute(client, oldThread, newThread)
{
	if (newThread.archived != oldThread.archived)
	{
		const user = await client?.users?.fetch(config.OWNERID)
		const name = newThread.name;
		const archived = newThread.archived;
		if (archived && name.includes("📌") && config.PRODUCTION)
		{
			newThread.setArchived(false, "Unarchiving pinned thread.");
			if (user)
			{
				const dm = `${name} (${newThread}) has been archived. Unarchiving.`
				await user.send(dm)
				const bump = await newThread.send(".");
				await bump.delete();
			}
		}

		//A duel's mechanics thread closes its duel. Only on the live bot, because DEV is on the same server and both would close it. Nothing happens if the duel is closed already, as when
		//the bot archives the thread again after closing it
		if (archived && config.PRODUCTION && ChanUtils.isDuelMechanicsThread(newThread))
			await client.commands.get(`duel${config.DEV ? "dev" : ""}`)?.autoClose(newThread)

		if (ChanUtils.isRoleplayThread(newThread) && newThread.archived)
		{
			const isExpChannel = await ChanUtils.isRPExpThread(newThread)
			const isTableThread = await ChanUtils.isTableRPThread(newThread)
			const log = `${newThread.name} ${newThread}\narchived: ${newThread.archived}\nExp Thread: ${isExpChannel}\nTable Thread: ${isTableThread}`
			//Only the live bot closes archived scenes. DEV is on the same server, so both would close them. In DEV, "Conclude (Auto)" does it
			if (isExpChannel && config.PRODUCTION)
			{
				const messages = await newThread.messages.fetch({limit:1});
				const message  = messages?.first()
				if ( message && (!message.author.bot || Tupper.isTupperProxyMessage(message)) )
				{
					const commandName = `scene${config.DEV ? "dev" : ""}`
					const command = client.commands.get(commandName);
					//This also archives the thread again, which the bot's posts open
					if (command)
						await command.autoClose(message)
				}
			}
			else if (isTableThread)
			{
				const messages = await newThread.messages.fetch({limit:1});
				const message  = messages?.first()
				if ( message && (!message.author.bot || Tupper.isTupperProxyMessage(message)) )
				{
					const commandName = `table${config.DEV ? "dev" : ""}`
					const command = client.commands.get(commandName);
					if (command && command.autoClose)
					{
						await command.autoClose(newThread, isTableThread)
					}
				}
			}

			if (user && log)
			{
				await user.send(log)
			}
		}
	}
}

module.exports = {
	name: 'threadUpdate',
	execute: execute,
	build:config.PRODUCTION || config.DEV
};