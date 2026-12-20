const { runHandlers } = require(`../../utilities/messageHandlers.js`)
async function execute(client, message)
{
	await runHandlers(client, message, "Delete");
}

module.exports = {
	name: 'messageDelete',
	execute: execute
};
