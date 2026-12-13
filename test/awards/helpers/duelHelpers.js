/// Shared by duelParse.test.js and duel.test.js: the sample duel (data/tests/duelMessages.json) as Discord messages.
/// (`node --test` also runs this file by itself; it has no tests, so it just passes.)
const { Collection } = require('discord.js');

// The same config the parser picks, whichever mode the tests run in
const config = require(`../../../config/${process.env.mod || ''}_config.json`);
const log = require('../../../data/tests/duelMessages.json');

const BOT = '100000000000000009';

/// The link to a message in the sample channel
const urlOf = (id) => `https://discord.com/channels/${log.guild}/${log.channel}/${id}`;

/// A sample message with the parts of a discord.js message that the parser reads
function makeMessage({ id, author, content, embed })
{
	return {
		id, content, url: urlOf(id),
		author: { id: author === 'avrae' ? config.bots.avrae : author },
		channel: { id: log.channel, guild: { id: log.guild } },
		embeds: embed ? [embed] : [],
	};
}

/// The whole sample duel, oldest first
const makeMessages = () => log.messages.map(makeMessage);

/// The line the bot posts after a duel it has processed, which the searches stop at
const sceneBreak = () => makeMessage({ id: '500000000000000099', author: BOT, content: '``` ```' });

/// A channel whose messages.fetch works like Discord's: one message for an id, otherwise a list, newest first, with only the
/// messages before or after an id if one is given
function makeChannel(messages)
{
	return {
		id: log.channel, name: 'mechanics',
		messages: {
			async fetch(query)
			{
				if (typeof query === 'string')
					return messages.find(m => m.id === query);
				const { limit, before, after } = query;
				const found = messages
					.filter(m => (!before || BigInt(m.id) < BigInt(before)) && (!after || BigInt(m.id) > BigInt(after)))
					.reverse().slice(0, limit);
				return new Collection(found.map(m => [m.id, m]));
			},
		},
	};
}

module.exports = { log, urlOf, makeMessage, makeMessages, sceneBreak, makeChannel };
