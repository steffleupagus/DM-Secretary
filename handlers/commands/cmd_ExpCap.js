const { SlashCommandBuilder,
		EmbedBuilder, ButtonStyle,
		PermissionsBitField } = require('discord.js')
const { SortOrder } = require(`../../utilities/enums.js`)
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const Utils = require(`../../utilities/utilFuncs.js`)
const Prompt = require(`../../utilities/promptUtils.js`)
const expUtils = require(`../../utilities/expUtils.js`)
const charUtils = require(`../../utilities/charUtils.js`)
const levelUtils = require(`../../utilities/levelUtils.js`)
const Daily = require(`../../database/dailyExpSchema.js`)
const Level = require(`../../database/levelSchema.js`)
const util = require('util')
const staffRoles = [ config.role.Staff, config.role.Moderator ];

const typeEmoji = {"duel":"⚔️","scene":config.emoji.xp}

/// What Staff can reset, by the option's value in the menu: its text, and the types it gives the cap back for. A choice is only offered when
/// each of its types has exp to reset
const resetChoices = {
	duel:  {label:"Duels",  types:["duel"]},
	scene: {label:"Scenes", types:["scene"]},
	both:  {label:"Both",   types:["duel", "scene"]},
}

/// The most characters shown, and listed in the menus. Discord allows 25 fields in an embed and 25 options in a menu. The view needs one
/// field for its help text, and the menus one option for Cancel
const MAX_CHARS = 24

/// The last option of the character menus. It is also the option's value, as no character can be called this
const CANCEL = "❌ Cancel"

async function cleanup()
{
	const currentDate = new Date();
	const daily = await Daily.find()
	const expired = await Daily.find({reset: { $lte: currentDate } })
	const unexpired = await Daily.find({reset: { $gt: currentDate } })
	console.log("Expired:" + expired.length)
}

async function execute(interaction) {
	await interaction.deferReply({ephemeral:true})
	const member = interaction.member;
	const staff = Utils.hasAnyRole(member, staffRoles)
	const userArg = interaction.options.getUser('user') || interaction.user
	const targetUser = (staff && userArg) ? userArg : interaction.user
	const user = targetUser?.id
	await updateEmbed(interaction, user, staff)
}

async function getChars(user) {
	const chars = await Level.find({user})

	keys = { "level":SortOrder.DESC, "char":SortOrder.ASC };
	chars.sort((a,b)=>{ return Utils.priorityCompare(a, b, keys) })

	//chars.sort((a,b) => {}); //Sort by descending level: ((a,b) => b.level - a.level);
	return chars;
}

///
/// Each character's exp against the daily caps.
/// @ago: How many days back to look (Staff's day buttons). 0 is today. Only the cap record keeps past days, so on those
///       the old cap (dailyExp) isn't read
///
async function getExpData(user, chars = null, ago = 0) {
	const currentDate = new Date();

	if (!chars) chars = await getChars(user)
	const daily = ago === 0 ? await Daily.find({user, reset:{$gt:currentDate}}) : []

	//Consolidate it into a single data structure
	const data = {};
	chars.forEach(char => {
		data[char.name] = {name:char.name, level:char.level, xp:{}}
	})
	daily.forEach(exp => {
		if (data[exp.name])
		{
			const xp = {exp:exp.exp, cap:exp.cap, reset:(exp.reset / 1000)}
			data[exp.name].xp[exp.type] = xp
		}
	})

	// Types that are counted in the cap record instead of dailyExp are read there
	await addCapRecordExp(user, data, ago)

	return data;
}

/// Whether a type's daily cap is kept in the cap record, which also keeps past days. The others are in dailyExp. Scenes only use the
/// record when they have an award file, so when the setting is "on"
function usesCapRecord(type) {
	return type === "duel" || (type === "scene" && config.FEATURES.AWARDS.SCENE === "on")
}

///
/// Put each character's exp for a day from the cap record (utilities/awards/capTracker.js) in place of dailyExp's, for every type in it.
/// The record keeps the share of the exp limit used, so it is shown as exp at the character's level now. All its types reset together,
/// which the view shows once (buildDayView), so they have no reset of their own here
/// @ago: How many days back. 0 is today
///
async function addCapRecordExp(user, data, ago = 0) {
	// Loaded here, so that a problem in the new code can't stop /expcap from loading
	const { createLedger } = require(`../../utilities/awards/capTracker.js`)
	const { CAP } = require(`../../utilities/awards/constants.js`)
	const { roundToStep } = require(`../../utilities/awards/rules/round.js`)
	const time = require(`../../utilities/awards/time.js`)

	// A time on that day. The cap's clock has a fixed offset, so every day is exactly one DAY_MS long
	const onDay = Date.now() - ago * time.DAY_MS
	for (const type of Object.keys(typeEmoji).filter(usesCapRecord))
	{
		// What one character can earn at each level, and what the exp is rounded to. Duels give whole exp
		const { EXP, DAY_MULT, ROUND_TO = 1 } = CAP[type.toUpperCase()]
		const used = await createLedger().getCharCapUsed(user, type, time.getDayKey(onDay))
		Object.values(data).forEach(char => {
			const limit = EXP[char.level] ?? 0
			const mult = used[char.name] ?? 0
			if (mult > 0)
				char.xp[type] = {exp:roundToStep(mult * limit, ROUND_TO), cap:limit * DAY_MULT}
			else
				delete char.xp[type]
		})
	}
}

///
/// Show the view.
/// @subcmd: "delete" adds the menu to pick a character to remove, and "reset" the menus for Staff's reset
/// @ago: Which day to show, in days back (Staff's day buttons). 0 is today
/// @ask: A question about the character that was picked, from askToRemove: { text, row }. The text goes above the characters, and its row
///       has the buttons that answer it
/// @picked: With "reset", the names of the characters picked so far. With any, the menu that asks what to reset is added
///
async function updateEmbed(interaction, user, staff = false, subcmd = null, ago = 0, ask = null, picked = [])
{
	// Get character / level and daily exp data
	const { chars, hidden } = pickShownChars(await getChars(user))
	const expData = await getExpData(user, chars, ago)

	//Generate fields and select options from data
	const fields = []
	const options = []
	chars.forEach(char => {
		const field = {};
		field.name = `${char.name} (${char.level})`
		field.value = []
		const types = Object.keys(typeEmoji);
		types.forEach(type => {
			let xp = expData[char.name].xp[type]
			//Past days are only kept for types in the cap record
			const kept = ago === 0 || usesCapRecord(type)
			type = `${typeEmoji[type]} \`${type}\``
			//A lock beside the amount once the day's cap is reached
			const lock = xp && xp.cap > 0 && xp.exp >= xp.cap ? " 🔒" : ""
			if (xp)
				//Only the old cap has a reset of its own. The cap record's is in the description
				xp = `- ${type} - [\`${xp.exp}\` / \`${xp.cap}\`]${lock}`+
					 (xp.reset ? `\n  -#  - \`Reset\`: <t:${xp.reset}:F> (<t:${xp.reset}:R>)` : "")
			else if (!kept)
				xp = `- ${type} - \`Not kept for past days\``
			else
				xp = `- ${type} - \`No Exp ${ago === 0 ? "Today" : "That Day"}\``

			field.value.push(xp)
		})
		field.value = field.value.join("\n")
		fields.push(field)
		const option = Prompt.createSelectOption(field.name, null, char.name)
		options.push(option)
	})
	//Only said when some characters don't fit
	const more = hidden > 0 ? `-# **${hidden} more not shown.** They appear here as others are removed.\n` : ""
	fields.push({name:"** **", value:`${more}-# If a character is missing, run the \`!setup\` command in  <#${config.chan.xpSpam}>\n-# If a level is incorrect, run the \!xp\` command in <#${config.chan.xpSpam}>.\n-# If any of these characters are not a valid PC, you can click the \`❌ Remove\` button.\n-# If you need further help, contact a <@&${config.role.Helper}> or <@&${config.role.Staff}> member.`})

	//Generate components
	const prefix = `${data.name}.`
	const components = []
	const buttons = [{style:ButtonStyle.Secondary, emoji:"❌", label:"Remove", custom_id:`${prefix}delete`}]
	if (staff)
	{
		//Nothing to click when nobody has exp to reset. A past day doesn't show whether someone has exp today, so there it always works
		const disabled = ago === 0 && !chars.some(({name}) => getResettableTypes(expData[name]).length)
		buttons.push({style:ButtonStyle.Secondary, emoji:"⏰", label:"Reset Daily Exp ", custom_id:`${prefix}reset`, disabled});
	}
	const buttonRow = Prompt.createButtonRow(buttons)
	components.push(buttonRow)

	if (subcmd === "delete")
	{
		options.push(Prompt.createSelectOption(CANCEL, null, CANCEL))
		const select = Prompt.createSelectRow(`${prefix}deletechar`,options,1,1,`Select a character to delete`)
		components.push(select)
	}
	let text = ask?.text
	if (subcmd === "reset" && staff)
	{
		const menus = buildResetMenus(chars, expData, picked)
		components.push(...menus.rows)
		text = menus.text
	}
	if (ask)
		components.push(ask.row)

	const day = buildDayView(ago, prefix)
	const embed = new EmbedBuilder().setTitle("Character Exp Details").addFields(fields)
									.setDescription([text, staff && day.began, day.resets].filter(Boolean).join("\n"))
									.setFooter({text:user})

	//Staff can step through the days the cap record keeps, and see which day is shown
	if (staff)
		components.push(day.row)
	await interaction.editReply({embeds:[embed], components})
}

///
/// The characters that fit in the view, highest level first, and how many are left out. Players can have old records of characters they
/// replaced, so there can be more than fit. A name that is on record twice is shown once, because Discord refuses a menu with the same
/// option twice. Removing it takes one record away, and the other is then shown
/// → { chars, hidden }
///
function pickShownChars(all) {
	const chars = all.filter((char, i) => all.findIndex(({name}) => name === char.name) === i)
	return { chars:chars.slice(0, MAX_CHARS), hidden:Math.max(chars.length - MAX_CHARS, 0) }
}

///
/// The types that a character has exp for today, so that Staff can reset
/// @data: The character's entry from getExpData, for today
///
function getResettableTypes(data) {
	return Object.keys(typeEmoji).filter(type => data.xp[type]?.exp > 0)
}

///
/// Staff's reset: a menu to pick one or more characters, and once some are picked, a second one that asks what to reset for them. Both leave out
/// what has nothing to reset, because Discord can't disable single options. The first menu stays, with the picked characters marked in it.
/// That is where the answer to the second finds them (getPickedChars), as they wouldn't all fit in its id
/// @picked: The names picked so far
/// → { text, rows }: what to say above the characters, or null, and the menus
///
function buildResetMenus(chars, expData, picked) {
	const prefix = `${data.name}.`
	const cancel = Prompt.createSelectOption(CANCEL, null, CANCEL)
	const resettable = chars.filter(({name}) => getResettableTypes(expData[name]).length)
	if (!resettable.length)
		return { text:"**Nobody has exp to reset today.**", rows:[] }

	//The characters. Several can be picked, and Cancel counts even when others are picked with it
	const options = resettable.map(({name, level}) =>
		({...Prompt.createSelectOption(`${name} (${level})`, null, name), default:picked.includes(name)}))
	options.push(cancel)
	const rows = [Prompt.createSelectRow(`${prefix}resetchar`, options, 1, options.length, "Select characters to reset")]

	//What to reset: each type that at least one of the picked characters has
	const types = resettable.filter(({name}) => picked.includes(name)).flatMap(({name}) => getResettableTypes(expData[name]))
	if (!types.length)
		return { text:null, rows }
	const choices = Object.entries(resetChoices).filter(([, choice]) => choice.types.every(type => types.includes(type)))
		.map(([value, {label}]) => Prompt.createSelectOption(label, null, value))
	rows.push(Prompt.createSelectRow(`${prefix}resettype`, [...choices, cancel], 1, 1, "Select what to reset"))
	return { text:"**What should be reset today for the characters picked below?**", rows }
}

/// The characters picked in the first reset menu: the options that buildResetMenus marked in it on the message
function getPickedChars(message) {
	const menu = message.components.flatMap(row => row.components).find(({customId}) => customId === `${data.name}.resetchar`)
	return menu?.options.filter(option => option.default).map(({value}) => value) ?? []
}

///
/// Ask whether to remove a character, before anything is deleted. The button's id carries the character, so the view keeps
/// nothing itself. The name comes last, because it may have a dot in it
/// → { text, row }: the question and its buttons
///
function askToRemove(char) {
	const prefix = `${data.name}.delete.`
	const buttons = [
		{style:ButtonStyle.Danger, label:"Remove", custom_id:`${prefix}yes.${char}`},
		{style:ButtonStyle.Secondary, label:CANCEL, custom_id:`${prefix}cancel`},
	]
	return { text:`**Remove ${char}?**\n-# To bring them back later, run \`!setup\` on the character.`, row:Prompt.createButtonRow(buttons) }
}

///
/// Give a character today's cap back for some types (Staff's reset), in the old cap and in the cap record. In the record, today's entries
/// stay but no longer count, so that an approved award can still be undone
/// @types: A list of "duel" and "scene"
///
async function resetCharCap(user, name, types) {
	//The old cap is kept under the command's name, which ends in "dev" in DEV
	await expUtils.resetDailyExp({ user, name, type:{$in:types.flatMap(type => [type, `${type}dev`])} })
	//Loaded here, so that a problem in the new code can't stop /expcap from loading
	await require(`../../utilities/awards/capTracker.js`).createLedger().resetDayCap(user, name, types)
}

///
/// The line saying when the caps reset, and for Staff the day buttons and the line saying which day is shown. Each button's id
/// carries the day it goes to, so the view keeps nothing itself. Only days the cap record still keeps (LEDGER.DAYS_KEPT) can be reached
/// @ago: The day shown, in days back. 0 is today
/// → { began, resets, row }: the two lines, and the buttons. resets always comes last, so it ends with the blank line that makes the embed wide
///
function buildDayView(ago, prefix) {
	// Loaded here, so that a problem in the new code can't stop /expcap from loading
	const { LAYOUT, LEDGER } = require(`../../utilities/awards/constants.js`)
	const time = require(`../../utilities/awards/time.js`)

	// When the day began, in seconds for Discord: its reset, one day earlier
	const onDay = Date.now() - ago * time.DAY_MS
	const reset = Math.floor(time.getNextCapReset(onDay) / 1000)
	const start = reset - time.DAY_MS / 1000
	const oldest = LEDGER.DAYS_KEPT - 1
	const row = Prompt.createButtonRow([
		{style:ButtonStyle.Secondary, emoji:"⏮️", label:"Prev", custom_id:`${prefix}prev.${ago + 1}`, disabled:ago >= oldest},
		{style:ButtonStyle.Primary, emoji:"🔄", label:"Today", custom_id:`${prefix}today`, disabled:ago === 0},
		//Its id differs from Today's even when both go to today, because Discord needs each id on a post to be different
		{style:ButtonStyle.Secondary, emoji:"⏭️", label:"Next", custom_id:`${prefix}next.${Math.max(ago - 1, 0)}`, disabled:ago === 0},
	])
	return {
		began:`📅 Showing the day that began <t:${start}:F>`,
		resets:`⏰ Cap Reset <t:${reset}:F> (<t:${reset}:R>)\n${LAYOUT.SPACER}`,
		row,
	}
}

async function handleInteraction(interaction) {
	const member = interaction.member
	const staff = Utils.hasAnyRole(member, staffRoles)

	const customId	= interaction.customId;
	const message	= interaction.message || null;
	const embed		= message?.embeds?.[0] || null;
	let   user		= embed?.footer?.text || "";
	if (!message || !embed || !user) return;

	console.log(`Handle: ${customId} for ${user}`)

	await interaction.deferUpdate();

	const prefix = `${data.name}.`
	if (!customId.startsWith(prefix))
		throw new Error("Interaction routed to incorrect command")

	const command = customId.replace(prefix,"");

	//Staff's day buttons: "today", or "prev.N" / "next.N" with the number of days back to show
	const [step, detail, ...rest] = command.split(".")
	if (["today", "prev", "next"].includes(step))
	{
		// Only Staff are shown the buttons, so anyone else just gets today
		const { LEDGER } = require(`../../utilities/awards/constants.js`)
		const ago = staff ? Math.min(Math.max(Number(detail) || 0, 0), LEDGER.DAYS_KEPT - 1) : 0
		await updateEmbed(interaction, user, staff, null, ago)
		return
	}

	//The answer to whether to remove: "delete.yes.<character>", or "delete.cancel", which only shows the view again
	if (step === "delete" && command !== "delete")
	{
		if (detail === "yes")
			await levelUtils.PurgeChar({ user, name:rest.join(".") })
		await updateEmbed(interaction, user, staff)
		if (detail === "yes")
			charUtils.RefreshCache();
		return
	}

	//Cancel in a menu, also when it is picked together with characters
	if (interaction.values?.includes(CANCEL))
	{
		await updateEmbed(interaction, user, staff)
		return
	}

	switch(command)
	{
		case `deletechar`:
			//A character is picked. Next, ask whether to remove them
			await updateEmbed(interaction, user, staff, null, 0, askToRemove(interaction.values[0]))
			break;
		case `resetchar`:
			//Characters are picked. Next, ask what to reset
			await updateEmbed(interaction, user, staff, "reset", 0, null, interaction.values)
			break;
		case `resettype`:
			//What to reset is picked. The characters are the ones marked in the first menu
			if (staff)
				for (const name of getPickedChars(message))
					await resetCharCap(user, name, resetChoices[interaction.values[0]].types)
			await updateEmbed(interaction, user, staff)
			break;
		default:
			await updateEmbed(interaction, user, staff, command)
	}
}

const data = new SlashCommandBuilder()
	.setName(`expcap${config.DEV ? "dev" : ""}`)
	.setDescription("View your daily exp cap info")
	.addUserOption(option => option
		.setName('user')
		.setDescription('Specify a user (staff only)')
		.setRequired(false)
	)

const userPermissions = [ PermissionsBitField.Flags.SendMessages ];
module.exports =
{
	data: data,
	execute: execute,
	button: handleInteraction,
	select: handleInteraction,

	build:config.PRODUCTION || config.DEV
};
