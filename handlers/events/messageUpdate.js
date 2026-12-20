const { runHandlers } = require(`../../utilities/messageHandlers.js`)
async function execute(client, oldMessage, newMessage)
{
	await runHandlers(client, newMessage, "Update", [oldMessage, newMessage]);
}

module.exports = {
	name: 'messageUpdate',
	execute: execute
};
