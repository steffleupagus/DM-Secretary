///
/// Asks players a question while a session is being closed.
///
/// Everything goes through the interaction (the command someone ran) instead of straight to the channel, because only an
/// interaction can send something private. If the command's reply is private, its questions are too: nobody but the person who
/// ran it can see them, so nobody else is asked.
///
const { MessageFlags } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);

/// Shown in the command's reply from the first question until the command is done
const WORKING = 'Working on it…';

/// How a ping starts. DEV breaks it on purpose, so that testing never pings anyone
const PING = config.DEV ? '<-' : '<@';

///
/// Post a question under the command's reply.
/// @interaction: The command, already deferred. Its reply decides whether the question is private
/// @players: Ids of the players who should answer
/// @embed: The question
/// → { message, users }: the posted question, and the ids of the people who may answer it. `message` has the parts of a
///   Discord message that promptUtils.js uses. Its edit and delete go through the interaction too, because a private
///   message can't be changed any other way
///
async function ask(interaction, players, embed)
{
	const isPrivate = interaction.ephemeral === true;
	// A private question is only seen by whoever ran the command. This is always a new list, because promptUtils sorts it
	const users = isPrivate ? [interaction.user.id] : [...new Set(players)];

	// Discord turns the first follow-up into the command's reply, as long as that still says "thinking…". Filling in the
	// reply first keeps the two apart, so that the question pings people and can be removed on its own
	await interaction.editReply({ content: WORKING });
	const sent = await interaction.followUp({
		embeds: [embed],
		// Pinging someone who is already looking at it has no use
		...(!isPrivate && { content: users.map(id => `${PING}${id}>`).join(' ') }),
		...(isPrivate && { flags: MessageFlags.Ephemeral }),
	});

	const message = {
		id: sent.id,
		createMessageComponentCollector: (options) => sent.createMessageComponentCollector(options),
		edit: (changes) => interaction.editReply({ ...changes, message: sent.id }),
		// The question has been answered by now, so failing to tidy it up must not stop the duel from closing
		delete: () => interaction.deleteReply(sent.id).catch(console.error),
	};
	return { message, users };
}

module.exports = { ask };
