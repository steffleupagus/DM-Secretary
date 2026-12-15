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
/// @ago: How many days back to look (Staff's day buttons). 0 is today. Only the new cap record keeps past days, so on those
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

	// Duels approved with an award file are counted in the new cap record instead of dailyExp, so they are read there
	if (fromRecord("duel"))
		await addDuelsFromRecord(user, data, ago)

	return data;
}

/// Whether a type's daily cap is kept in the new cap record, which also keeps past days. The others are in dailyExp
function fromRecord(type) {
	return type === "duel" && config.FEATURES.AWARDS.DUEL === "on"
}

///
/// Put each character's duel exp for a day from the new cap record (utilities/awards/ledger.js) in place of dailyExp's.
/// The record keeps the share of the day's cap used, so it is shown as exp at the character's level now
/// @ago: How many days back. 0 is today
///
async function addDuelsFromRecord(user, data, ago = 0) {
	// Loaded here, so that a problem in the new code can't stop /expcap from loading
	const { createLedger } = require(`../../utilities/awards/ledger.js`)
	const { CAP } = require(`../../utilities/awards/constants.js`)
	const time = require(`../../utilities/awards/time.js`)

	// A time on that day. The cap's clock has a fixed offset, so every day is exactly one DAY_MS long
	const onDay = Date.now() - ago * time.DAY_MS
	const used = await createLedger().usedOnDay(user, "duel", time.dayKey(onDay))
	// In seconds, for Discord's countdown
	const reset = Math.floor(time.nextReset(onDay) / 1000)
	Object.values(data).forEach(char => {
		const limit = CAP.DUEL.EXP[char.level] ?? 0
		const mult = used[char.name] ?? 0
		if (mult > 0)
			char.xp.duel = {exp:Math.round(mult * limit), cap:limit * CAP.DUEL.DAY_MULT, reset}
		else
			delete char.xp.duel
	})
}

///
/// Give a character their full duel cap back for today in the new cap record. Today's entries are kept but no longer count,
/// so that an approved duel can still be undone
///
async function forgiveDuels(user, char) {
	const { createLedger } = require(`../../utilities/awards/ledger.js`)
	await createLedger().forgive(user, char)
}

///
/// Show the view.
/// @subcmd: "delete" or "reset" adds the menu to pick a character for it
/// @ago: Which day to show, in days back (Staff's day buttons). 0 is today
///
async function updateEmbed(interaction, user, staff = false, subcmd = null, ago = 0)
{
	// Get character / level and daily exp data
	const chars = await getChars(user)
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
			//Past days are only kept for types in the new cap record
			const kept = ago === 0 || fromRecord(type)
			type = `${typeEmoji[type]} \`${type}\``
			//A lock beside the amount once the day's cap is reached
			const lock = xp && xp.cap > 0 && xp.exp >= xp.cap ? " 🔒" : ""
			if (xp)
				xp = `- ${type} - [\`${xp.exp}\` / \`${xp.cap}\`]${lock}\n`+
					 `  -#  - \`Reset\`: <t:${xp.reset}:F> (<t:${xp.reset}:R>)`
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
	fields.push({name:"** **", value:`-# If a character is missing, run the \`!setup\` command in  <#${config.chan.xpSpam}>\n-# If a level is incorrect, run the \!xp\` command in <#${config.chan.xpSpam}>.\n-# If any of these characters are not a valid PC, you can click the \`❌ Remove\` button.\n-# If you need further help, contact a <@&${config.role.Helper}> or <@&${config.role.Staff}> member.`})

	//Generate components
	const prefix = `${data.name}.`
	const components = []
	const buttons = [{style:ButtonStyle.Secondary, emoji:"❌", label:"Remove", custom_id:`${prefix}delete`}]
	if (staff)
		buttons.push({style:ButtonStyle.Secondary, emoji:"⏰", label:"Reset Daily Exp ", custom_id:`${prefix}reset`});
	const buttonRow = Prompt.createButtonRow(buttons)
	components.push(buttonRow)

	if (null != subcmd)
	{
		const select = Prompt.createSelectRow(`${prefix}${subcmd}char`,options,1,1,`Select a character to ${subcmd}`)
		components.push(select)
	}

	const embed = new EmbedBuilder().setTitle("Character Exp Details").addFields(fields)
									.setFooter({text:user})

	//Staff can step through the days the new cap record keeps, and see which day is shown. Nothing is kept with it off
	if (staff && fromRecord("duel"))
	{
		const day = dayView(ago, prefix)
		embed.setDescription(day.description)
		components.push(day.row)
	}
	await interaction.editReply({embeds:[embed], components})
}

///
/// Staff's day buttons, and the line saying which day is shown. Each button's id carries the day it goes to, so the view
/// keeps nothing itself. Only days the new cap record still keeps (LEDGER.DAYS) can be reached
/// @ago: The day shown, in days back. 0 is today
/// → { description, row }
///
function dayView(ago, prefix) {
	// Loaded here, so that a problem in the new code can't stop /expcap from loading
	const { LEDGER } = require(`../../utilities/awards/constants.js`)
	const time = require(`../../utilities/awards/time.js`)

	// When the day began, in seconds for Discord: its reset, one day earlier
	const onDay = Date.now() - ago * time.DAY_MS
	const start = Math.floor((time.nextReset(onDay) - time.DAY_MS) / 1000)
	const oldest = LEDGER.DAYS - 1
	const row = Prompt.createButtonRow([
		{style:ButtonStyle.Secondary, emoji:"⏮️", label:"Prev", custom_id:`${prefix}prev.${ago + 1}`, disabled:ago >= oldest},
		{style:ButtonStyle.Primary, emoji:"🔄", label:"Today", custom_id:`${prefix}today`, disabled:ago === 0},
		//Its id differs from Today's even when both go to today, because Discord needs each id on a post to be different
		{style:ButtonStyle.Secondary, emoji:"⏭️", label:"Next", custom_id:`${prefix}next.${Math.max(ago - 1, 0)}`, disabled:ago === 0},
	])
	return { description:`📅 Showing the day that began <t:${start}:F>`, row }
}

async function handleInteraction(interaction) {
	const member = interaction.member
	const staff = Utils.hasAnyRole(member, staffRoles)

	const customId	= interaction.customId;
	const message	= interaction.message || null;
	const embed		= message?.embeds?.[0] || null;
	let   user		= embed?.footer?.text || "";
	let   char		= null
	if (!message || !embed || !user) return;

	console.log(`Handle: ${customId} for ${user}`)

	await interaction.deferUpdate();

	const prefix = `${data.name}.`
	if (!customId.startsWith(prefix))
		throw new Error("Interaction routed to incorrect command")

	const command = customId.replace(prefix,"");

	//Staff's day buttons: "today", or "prev.N" / "next.N" with the number of days back to show
	const [step, days] = command.split(".")
	if (["today", "prev", "next"].includes(step))
	{
		// Only Staff are shown the buttons, so anyone else just gets today
		const { LEDGER } = require(`../../utilities/awards/constants.js`)
		const ago = staff ? Math.min(Math.max(Number(days) || 0, 0), LEDGER.DAYS - 1) : 0
		await updateEmbed(interaction, user, staff, null, ago)
		return
	}

	switch(command)
	{
		case `deletechar`:
			char = { user, name:interaction.values[0] }
			await levelUtils.PurgeChar(char)
			await updateEmbed(interaction, user, staff)
			charUtils.RefreshCache();
			break;
		case `resetchar`:
			char = { user, name:interaction.values[0] }
			await expUtils.resetDailyExp(char)
			//Duels approved with an award file are in the new cap record too. Done whatever the setting, in case it was on today
			await forgiveDuels(user, char.name)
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
