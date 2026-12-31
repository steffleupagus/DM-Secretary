///
/// Asks who took part in a session when the names don't make it clear: which player it was, and which of their characters.
/// Used by roleplay.js. The questions replace the text of the command's reply. closingPrompts.js in the folder above asks a duel's questions.
/// askPlayer is the question who played a name, for /scene (assignUnknownUser) and for Change Player in Edit (approvalPrompts.js).
///
const { ActionRowBuilder, ButtonStyle, ComponentType, EmbedBuilder } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../../config/${mod}_config.json`);
const { ANSWER_TIME, COMMAND_CANCELED, LAYOUT, PLAYER_PROMPT, ROLEPLAY } = require('../constants.js');
const Prompt = require('../../promptUtils.js');

///
/// Ask who played a name, with a menu of the server's members and buttons below it. A bot can't be picked: then it asks again.
/// @name: The name that was played, for the question
/// @id: Makes the ids of the menu and the buttons different from those of other questions. Without a dot, so that no command takes the clicks
/// @buttons: What else can be answered: [{ value, label, emoji }]
/// @show: Shows the question: show({ embeds, components }) → the message it is in
/// @filter: Whether a click counts, for who may answer
/// @time: How long to wait (ms)
/// → { user, by }: the player's id, or { button, by }: the value of the button that was clicked. by is the id of whoever answered. null if nobody did in time
///
async function askPlayer({ name, id, buttons, show, filter, time })
{
	const menuId = `player-${id}`, getButtonId = ({ value }) => `${value}-${id}`;
	const components = [
		new ActionRowBuilder({ components: [{ type: ComponentType.UserSelect, custom_id: menuId, placeholder: PLAYER_PROMPT.PLACEHOLDER }] }),
		Prompt.createButtonRow(buttons.map(button => ({ style: ButtonStyle.Secondary, label: button.label, emoji: button.emoji, custom_id: getButtonId(button) })))];
	const ids = [menuId, ...buttons.map(getButtonId)];

	let warning = '';
	while (true)
	{
		const message = await show({ embeds: [{ description: `${PLAYER_PROMPT.QUESTION(name)}\n${warning}\n${LAYOUT.SPACER}` }], components });
		const choice = await message.awaitMessageComponent({ time, filter: (i) => ids.includes(i.customId) && filter(i) }).catch(() => null);
		if (!choice)
			return null;
		await choice.deferUpdate();
		const by = choice.user.id;
		if (choice.customId !== menuId)
			return { button: buttons.find(button => getButtonId(button) === choice.customId).value, by };
		const user = choice.values[0];
		if (!choice.users.get(user)?.bot)
			return { user, by };
		warning = PLAYER_PROMPT.NO_BOTS;
	}
}

///
/// Ask which player posted under a name. Rarely needed: only when Tupperbox's record of a message can't be found. Anyone who sees the question may answer,
/// because whoever closes the scene may not know. The first answer counts, and the channel is shown who gave it.
/// @interaction: The command that is closing the scene. The question takes the place of its reply's embed
/// @name: The name they posted under
/// Returns: the player's ID, or null if it was skipped or nobody answered. Throws if someone cancels
///
async function assignUnknownUser(interaction, name)
{
	// There can be a question for several names, so the time makes the ids of each different
	const answer = await askPlayer({ name, id: `${interaction.id}-${Date.now()}`, buttons: PLAYER_PROMPT.CLOSING_BUTTONS, time: ANSWER_TIME.MENU,
		show: (view) => interaction.editReply(view), filter: () => true });
	// Only for show: the command's status text stays in the reply
	await interaction.editReply({ embeds: [], components: [] }).catch(console.error);

	if (answer?.button === 'cancel')
		throw new Error(COMMAND_CANCELED);
	await showAnswer(interaction, PLAYER_PROMPT.ANSWERED(name, answer));
	return answer?.user ?? null;
}

///
/// Show the channel for a while what was answered, so that a wrong answer is noticed. Not for a private command: only the one who answered would see it.
/// Never throws, because the scene can be closed without it
///
async function showAnswer(interaction, text)
{
	if (interaction.ephemeral)
		return;
	try
	{
		const message = await interaction.followUp({ embeds: [{ description: text }] });
		// unref: waiting for this must not keep the bot from stopping
		setTimeout(() => message.delete().catch(console.error), PLAYER_PROMPT.ANSWER_SHOWN).unref();
	}
	catch (error)
	{
		console.error(error);
	}
}

///
/// Make the question about which character a name is: the player's characters, what Default picks, and what happens if nobody answers.
/// @charRPData: As for assignUnknownCharacter
/// @showPctMatch: Whether to show how close each name is
/// @npcAssign: Whether the exp of an NPC or a Level 20 is being assigned, which changes the choices
/// @options: As for assignUnknownCharacter
/// Returns: the embed
///
function constructLevelQuery(charRPData, showPctMatch=true, npcAssign=false, options={})
{
	let title  = "Couldn't find an exact match for `"+charRPData.name+"`";
	let desc   = "";
	if (charRPData.char)
	{
		title  = `Updating Character: \`${charRPData.char}\``;
		desc   = `*RP as \`${charRPData.name.split(ROLEPLAY.NAME_SEPARATOR).join("`, `")}\`*\n\n`
	}
	let footer = "Select the character from the drop down.\n";
	if (charRPData.char)
		footer += "❌ Cancel update.\n"
	else
		footer += "❌ Cancel to stop processing the scene.\n"
	if (npcAssign)
		footer += (options.isStaff ? "The player can't choose after this. " : "You can only choose once. ") + "Nothing changes if no selection is made in 30 seconds."
	else
		footer += "☑️ Default will be chosen if no selection is made in 30 seconds."

	if (options.current)
		desc += `Now: ${options.current}\n\n`

	charRPData.matches.forEach(function(match,idx)
	{
		var line = ` • \`${match.name}\` (Level ${match.level})`;
		const pct = match.rating ? ` - ${Math.round(match.rating * 100) || 0}% Match` : null
		if (showPctMatch && pct) line += pct
		if (match.note) line += ` - *${match.note}*`
		desc += line + "\n";
	});
	if (options.canKeep)
		desc += ` • \`Keep\` The ${config.emoji.xp} Exp stays with \`${charRPData.char}\`\n`
	if (npcAssign)
		desc += ` • \`RPP\` Earn bonus ${config.emoji.rpp} RPP instead of ${config.emoji.xp} Exp\n`
	else
	{
		desc += ` • \`NPC\` (No level)\n`
		desc += ` • \`Skip\` - Exclude character from Scene awards\n`
	}
	if (options.canReset)
		desc += npcAssign ? ` • \`Reset\` Take it back, and let the player choose again\n`
						  : ` • \`Reset\` Undo all edits of this character, and forget who the exp was assigned to\n`
	desc += "*If a character is missing from the list, they may not have been `!setup`.*\n" + LAYOUT.SPACER

	let defaultOption = "Will `skip` this character."
	if (options.canKeep)
		defaultOption = `Will \`Keep\` the exp on \`${charRPData.char}\`.`;
	else if (charRPData.match)
	 	defaultOption = `Will choose \`${charRPData.match.name}\``;
	else if (charRPData.matches?.length == 1)
		defaultOption = `Will choose the only registered PC (\`${charRPData.matches?.[0]?.name}\`)`;
	//While a scene is being closed, the character isn't known yet
	else if (charRPData.t || !charRPData.char)
		defaultOption = npcAssign ? "Will give `RPP`." : "Will treat this character as an `NPC`.";
	defaultOption = {name:"`☑️` Default",value:defaultOption}

	var embed = new EmbedBuilder();
	embed.setTitle(title);
	embed.setDescription(desc);
	embed.addFields([defaultOption]);
	embed.setFooter({text:footer});
	return embed;
}

///
/// Ask which of the player's characters a name is. Without an answer, or with nobody to ask, it is the one in match, else the player's
/// only character, else an NPC. An old post's Edit skips it instead of making it an NPC. When exp is assigned, only the Default button picks
/// those, or Keep for a Level 20: no answer is the same as Cancel, because a player can choose only once.
/// @interaction: The command or click to ask through, or null if there is nobody to ask
/// @charRPData: The name, with the characters it could be in matches, and the one that Default picks in match. One in matches can have a note, shown
///   behind it. char is who it is now, and null while a scene is being closed. Then isGuess is set to true if nobody picked, and isOnly
///   too if the player has only one character
/// @npcAssign: Whether the exp of an NPC or a Level 20 is being assigned, which can't be skipped. The NPC button is then called RPP, as that is what it gives
/// @options: For the buttons on a scene's posts:
///   isStaff    only for assigning: whether Staff is asked, who can change it later
///   current    only for assigning: what was chosen before, as text. null if nothing was
///   canKeep    only for assigning: whether there is a Keep button, for a Level 20's own exp
///   canReset   only for assigning: whether there is a Reset button, which takes back the choice
/// Returns: the chosen character, 'npc', 'keep', 'reset', or null for a skip. Throws if someone cancels
///
async function assignUnknownCharacter(interaction, charRPData, npcAssign = false, options = {})
{
	let showPctMatch = true; //!charRPData.char

	//Get the character list
	let charList = []
	let charData = {}
	for(let i = 0; i < charRPData.matches.length; ++i)
	{
		let option = charRPData.matches[i]
		const value = option.name
		const label = `${value} (Level: ${option.level})`
		const match = (showPctMatch && option.rating) ? `(${Math.round(option.rating * 100) || 0}% Match)` : null
		charList.push(Prompt.createSelectOption(label, match, value))
		charData[value] = option
	}

	let response = null;
	if (interaction)
	{
		let buttons = [
					{style:ButtonStyle.Primary,   emoji:"☑️", label:"Default", custom_id:"default"},
					npcAssign ? {style:ButtonStyle.Secondary, emoji:config.emoji.rpp, label:"RPP", custom_id:"npc"}
							  : {style:ButtonStyle.Secondary, emoji:"👥", label:"NPC", custom_id:"npc"},
					{style:ButtonStyle.Secondary, emoji:"⏭️", label:"Skip", custom_id:"skip"},
					{style:ButtonStyle.Secondary, emoji:"❌", label:"Cancel", custom_id:"cancel"},
				  ];
		if (npcAssign) buttons.splice(2,1);
		//After Default. With Reset there are five buttons then, the most that fit in a row
		if (options.canKeep) buttons.splice(1,0,{style:ButtonStyle.Secondary, emoji:config.emoji.xp, label:"Keep", custom_id:"keep"});
		//Before Cancel, which stays last
		if (options.canReset) buttons.splice(-1,0,{style:ButtonStyle.Secondary, emoji:"🔄", label:"Reset", custom_id:"reset"});
		//Create the character selection
		//Discord allows 100 letters, and someone can have several names
		const selectId = (interaction.id + charRPData.name).slice(0, 100)
		const charSelect = Prompt.createSelectRow(selectId, charList, 1, 1, 'Select Character...');
		const buttonRow = Prompt.createButtonRow(buttons);

		//Post the emebed and collect responses
		let userping = interaction.user.id != charRPData.user ? `<@${charRPData.user}>` : ""
		let embed = constructLevelQuery(charRPData, showPctMatch, npcAssign, options)
		//Discord refuses an empty menu. Without characters, there are only the buttons
		let prompt = await interaction.editReply({	content:`${interaction.user}${userping}`,				//.followUp(
													embeds:[embed], components:charList.length ? [charSelect,buttonRow] : [buttonRow] });

		//In DEV, a question from the message menu ends at once and takes the default
		const time = (config.DEV && interaction.isContextMenuCommand()) ? Prompt.Time.Debug : Prompt.Time.Std

		response = await Prompt.collectAllInteractions(prompt, {}, null, time)
								.catch(async error => {
										embed.setDescription(error)
										await prompt.edit({embeds:[embed], components: []});
								  	});
	}

	if (!response && npcAssign)
		throw new Error(COMMAND_CANCELED);
	if (!response || ("default").includes(response))
	{
		//The DMs see that nobody picked (PART.LOW_MATCH)
		if (!charRPData.char)
		{
			charRPData.isGuess = true;
			if (charRPData.matches?.length == 1)
				charRPData.isOnly = true;
		}
		if (options.canKeep)
			return 'keep';
		if (charRPData.match)
			return charRPData.match;
		else if (charRPData.matches?.length == 1)
			return charRPData.matches[0]
		response = (charRPData.t || !charRPData.char) ? 'npc' : 'skip'
	}

	if (response === "reset" || response === "keep")
		return response;
	if (("skip").includes(response))
		return null;
	if (("npc").includes(response))
		return response
	if (("cancel").includes(response))
		throw new Error(COMMAND_CANCELED);

	response = (Array.isArray(response)) ? response[0] : response;
	return charData[response] || null
}

module.exports = { askPlayer, assignUnknownUser, assignUnknownCharacter };
