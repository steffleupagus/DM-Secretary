///
/// Asks players a question while a session is being closed.
///
/// Everything goes through the interaction (the command someone ran) instead of straight to the channel, because only an
/// interaction can send something private. If the command's reply is private, its questions are too: nobody but the person who
/// ran it can see them, so nobody else is asked.
///
const { ButtonStyle, MessageFlags } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { EDIT, LAYOUT, STAGE, THUMB } = require('./constants.js');
const Prompt = require('../promptUtils.js');
const Utils = require('../utilFuncs.js');

/// Who may answer besides the players, when a question is public
const ANSWER_ROLES = [config.role.Staff, config.role.Moderator];

/// How a ping starts. DEV breaks it on purpose, so that testing never pings anyone
const PING = config.DEV ? '<-' : '<@';

/// Say in the command's reply what the bot is doing. It is only for show, so a failure is logged and nothing stops.
/// @stage: One of STAGE
async function showProgress(interaction, stage)
{
	await interaction.editReply({ content: stage }).catch(console.error);
}

/// A character's HP left, and the same with the player in front, for an embed's field
const describeHP = ({ hp, maxHp }) => `HP: <\`${hp}\`/\`${maxHp}\`>`;
const describePlayer = (character) => `<@${character.user}> · ${describeHP(character)}`;

///
/// Post a question under the command's reply.
/// @interaction: The command, already deferred. Its reply decides whether the question is private
/// @players: Ids of the players who should answer
/// @embed: The question
/// @components: Optionally, the rows of menus or buttons below it
/// → { message, users }: the posted question, and the ids of the people who may answer it. `message` has the parts of a
///   Discord message that promptUtils.js uses. Its edit and delete go through the interaction too, because a private
///   message can't be changed any other way
///
async function postQuestion(interaction, players, embed, components = [])
{
	const isPrivate = interaction.ephemeral === true;
	// A private question is only seen by whoever ran the command. This is always a new list, because promptUtils sorts it
	const users = isPrivate ? [interaction.user.id] : [...new Set(players)];

	// Discord turns the first follow-up into the command's reply, as long as that still says "thinking…". Filling in the
	// reply first keeps the two apart, so that the question pings people and can be removed on its own
	await showProgress(interaction, STAGE.ANSWER);
	const sent = await interaction.followUp({
		embeds: [embed],
		components,
		// Pinging someone who is already looking at it has no use
		...(!isPrivate && { content: users.map(id => `${PING}${id}>`).join(' ') }),
		...(isPrivate && { flags: MessageFlags.Ephemeral }),
	});

	const message = {
		id: sent.id,
		createMessageComponentCollector: (options) => sent.createMessageComponentCollector(options),
		awaitMessageComponent: (options) => sent.awaitMessageComponent(options),
		edit: (changes) => interaction.editReply({ ...changes, message: sent.id }),
		// The question has been answered by now, so failing to tidy it up must not stop the duel from closing
		delete: () => interaction.deleteReply(sent.id).catch(console.error),
	};
	return { message, users };
}

///
/// Decides which clicks on a question count as an answer, and responds to each click.
/// @users: Ids of the people who may answer. Staff and Moderators always may
/// → a function that Discord.js runs for every click. Only one that gives true counts
///
function buildAnswerFilter(users)
{
	return (choice) =>
	{
		const mayAnswer = users.includes(choice.user.id) || Utils.hasAnyRole(choice.member, ANSWER_ROLES);
		// Discord shows an error for a choice that gets no response, so outsiders are told why nothing happened
		const response = mayAnswer ? choice.deferUpdate()
			: choice.reply({ content: 'Only the players in this duel and staff can answer this.', flags: MessageFlags.Ephemeral });
		response.catch(console.error);
		return mayAnswer;
	};
}

///
/// Ask who won a duel, with a menu of its characters. If all of them are at 0 HP, it can also be a draw. The first answer counts.
/// @interaction: The command, already deferred
/// @players: Ids of the people who may answer. Staff and Moderators always may
/// @characters: [{ char, user, level, hp, maxHp }], in the order to list them. `user` is the player's id
/// → one of four:
///   { index, by }  the winner's place in @characters, and the id of whoever picked it
///   { draw, by }   draw is true: nobody won. With the id of whoever picked that
///   { aborted }    the id of whoever chose to end the duel without a winner
///   { canceled }   why nobody was picked, in plain words. The duel stays as it was
///
async function askWinner(interaction, players, characters)
{
	// The question and the menu both show each character. The HP is what left the result unclear, so it is included
	const nameOf = ({ char, level }) => `${char.slice(0, 80)} (${level})`;		// Discord allows 100 characters in a menu
	const fields = characters.map(c => ({ name: nameOf(c), value: describePlayer(c) }));
	// A menu only shows plain text, so it can't show the player. The value is the character's place in the list, because a
	// name can be too long or appear twice
	const options = characters.map((c, index) => ({
		label: nameOf(c), description: `HP: <${c.hp}/${c.maxHp}>`, value: String(index),
	}));
	// Someone still standing can't have drawn, so a draw is only offered when everyone is down
	const canDraw = characters.every(({ hp }) => hp <= 0);
	if (canDraw)
		options.push(EDIT.DRAW_OPTION);
	options.push({ label: 'Cancel', description: 'Don\'t close the duel yet', value: 'cancel', emoji: config.emoji.no });
	options.push({ label: 'Abort Duel', description: 'End it with no winner and no exp', value: 'abort', emoji: '🛑' });

	// The menu's id has no dot, so that interactionCreate doesn't take it for a command's button
	const menu = Prompt.createSelectRow('winner', options, 1, 1, 'Pick the winner');
	const { message, users } = await postQuestion(interaction, players, {
		title: 'Who won the duel?',
		thumbnail: { url: THUMB.DUEL },
		description: `The HP left doesn't show it, so please pick the winner${canDraw ? ' or a draw' : ''}.\n${LAYOUT.SPACER}`,
		fields,
		footer: { text: 'Cancels after 30 seconds without an answer.' },
	}, [menu]);

	try
	{
		const choice = await message.awaitMessageComponent({ filter: buildAnswerFilter(users), time: Prompt.Time.Std });
		const [value] = choice.values;
		if (value === 'cancel')
			return { canceled: 'Winner selection was canceled.' };
		if (value === 'abort')
			return { aborted: choice.user.id };
		if (value === EDIT.DRAW_OPTION.value)
			return { draw: true, by: choice.user.id };
		return { index: Number(value), by: choice.user.id };
	}
	catch (error)
	{
		// Discord.js reports running out of time, or someone deleting the question, as an error
		return { canceled: 'Nobody picked a winner in time.' };
	}
	finally
	{
		await message.delete();
	}
}

///
/// Ask whose character someone in a duel is, because several players have one with that name. The first answer counts.
/// @interaction: The command, already deferred
/// @players: Ids of the people who may answer, besides those with the name. Staff and Moderators always may
/// @name: The name in the initiative
/// @candidates: The level records it could be: [{ user, level }]
/// → one of two:
///   { user }       the id of the player, or null if it is a companion or a monster
///   { canceled }   why there is no answer, in plain words. The duel stays as it was
///
async function askDuelPlayer(interaction, players, name, candidates)
{
	// Discord allows 25 options in a menu, and two are for the other answers
	const listed = candidates.slice(0, 23);
	// A menu only shows plain text, so it needs the players' names. Without them, the ids have to do
	const members = await interaction.guild.members.fetch({ user: listed.map(({ user }) => user) }).catch(console.error);
	const options = listed.map(({ user, level }) => ({ label: members?.get(user)?.displayName ?? user, description: `Level ${level}`, value: user }));
	options.push({ label: 'Nobody', description: 'It is a companion or a monster', value: 'nobody', emoji: '🐾' });
	options.push({ label: 'Cancel', description: 'Don\'t close the duel yet', value: 'cancel', emoji: config.emoji.no });

	// The menu's id has no dot, so that interactionCreate doesn't take it for a command's button
	const choice = await askWithComponents(interaction, [...listed.map(({ user }) => user), ...players], {
		title: 'Who played this character?',
		description: `\`${name.slice(0, 80)}\`\n${listed.map(({ user, level }) => `- <@${user}> (${level})`).join('\n')}\n${LAYOUT.SPACER}`,
		thumbnail: { url: THUMB.DUEL },
		footer: { text: 'Cancels after 30 seconds without an answer.' },
	}, Prompt.createSelectRow('player', options, 1, 1, 'Pick the player'));
	if (!choice)
		return { canceled: 'Nobody picked a player in time.' };
	const [value] = choice.values;
	return value === 'cancel' ? { canceled: 'Player selection was canceled.' } : { user: value === 'nobody' ? null : value };
}

/// How askCloseType words each kind of session: the small picture, and what each way to close it does
const CLOSE_TYPE_TEXT =
{
	duel: { thumb: THUMB.DUEL, official: 'posts the transcript and the scene breaks, and sends it to the DMs.',
			test: 'shows the result and transcript only to you. The duel stays open.',
			approval: { label: 'Send Approval', text: 'only sends it to the DMs. Nothing is posted in the channel, so a duel that is going on there isn\'t interrupted. '
				+ 'If this duel was approved before, approving it again gives the exp twice.' } },
	// No scene break, because another scene may be going on in the channel
	scene: { thumb: THUMB.SCENE, official: 'sends it to the DMs. Nothing is posted in the channel.',
			 test: 'shows the result only to you. The scene stays open.',
			 // DEV only: on the live bot, Close Officially already posts nothing in the channel
			 ...(config.DEV && { approval: { label: 'Send Approval', text: 'as a test, but the DMs get the approval post, to try approving.' } }) },
};

///
/// Ask the moderator who concludes a duel or scene from the message menu how to close it. Asked last,
/// right before anything is posted.
/// @interaction: The command, already deferred. Its reply is private, so only the moderator sees the question
/// @type: 'duel' or 'scene'
/// @isClosed: Whether a scene break or another finished duel comes after this duel. Close Officially is then greyed out, because its own scene break
///   would end whatever is there now
/// @isAbort: Whether the duel ends without a winner. There is nothing to approve then
/// → 'official', 'test', 'approval' (only sent to the DMs), or null if it was canceled or there was no answer
///
async function askCloseType(interaction, type = 'duel', { isClosed = false, isAbort = false } = {})
{
	const { thumb, official, test, approval } = CLOSE_TYPE_TEXT[type];
	const canSend = approval && !isAbort;
	// The ids have no dot, so that interactionCreate doesn't take them for a command's buttons
	const buttons = Prompt.createButtonRow([
		{ style: ButtonStyle.Success, emoji: config.emoji.yes, label: 'Close Officially', custom_id: 'official', disabled: isClosed },
		...(canSend ? [{ style: ButtonStyle.Secondary, emoji: '📨', label: approval.label, custom_id: 'approval' }] : []),
		{ style: ButtonStyle.Secondary, emoji: '🧪', label: 'Close as Test', custom_id: 'test' },
		{ style: ButtonStyle.Secondary, emoji: '❌', label: 'Cancel', custom_id: 'cancel' },
	]);
	const choice = await askWithComponents(interaction, [], {
		title: `Close this ${type} for real?`,
		description: `**Close Officially:** ${isClosed ? 'not possible, because a scene break or another duel comes after this one.' : official}`
			+ (canSend ? `\n**${approval.label}:** ${approval.text}` : '')
			+ `\n**Close as Test:** ${test}\n${LAYOUT.SPACER}`,
		thumbnail: { url: thumb },
		footer: { text: 'Cancels after 30 seconds without an answer.' },
	}, buttons);
	return !choice || choice.customId === 'cancel' ? null : choice.customId;
}

///
/// Say why a duel can't be closed, and offer to abort it instead. The first answer counts.
/// @interaction: The command, already deferred. From the message menu its reply is private, so only the moderator is asked
/// @players: Ids of the people who may answer. Staff and Moderators always may
/// @problem: Why it can't be closed, in plain words
/// → the id of whoever chose to abort it, or null. No answer leaves it open
///
async function askAbort(interaction, players, problem)
{
	// The ids have no dot, so that interactionCreate doesn't take them for a command's buttons
	const buttons = Prompt.createButtonRow([
		{ style: ButtonStyle.Danger, emoji: '🛑', label: 'Abort Duel', custom_id: 'abort' },
		{ style: ButtonStyle.Secondary, label: 'Leave Open', custom_id: 'leave' },
	]);
	const choice = await askWithComponents(interaction, players, {
		title: 'This duel can\'t be closed',
		description: `${problem}\n\n**Abort Duel:** ends it with no winner and no exp, and posts the scene breaks, so a new duel can start.\n`
			+ `**Leave Open:** changes nothing, so it can be closed later.\n${LAYOUT.SPACER}`,
		thumbnail: { url: THUMB.DUEL },
		footer: { text: 'Stays open after 30 seconds without an answer.' },
	}, buttons);
	return choice?.customId === 'abort' ? choice.user.id : null;
}

///
/// Ask a question with buttons or a menu, and remove it afterwards. The first answer counts.
/// @interaction, @players, @embed: As for postQuestion
/// @row: The question's row of buttons, or its menu
/// → the click, with its customId, its user, and for a menu its values, or null if there was no answer
///
async function askWithComponents(interaction, players, embed, row)
{
	const { message, users } = await postQuestion(interaction, players, embed, [row]);
	try
	{
		return await message.awaitMessageComponent({ filter: buildAnswerFilter(users), time: Prompt.Time.Std });
	}
	catch (error)
	{
		// Discord.js reports running out of time, or someone deleting the question, as an error
		return null;
	}
	finally
	{
		await message.delete();
	}
}

module.exports = { showProgress, describeHP, describePlayer, postQuestion, askWinner, askDuelPlayer, askCloseType, askAbort };
