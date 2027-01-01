///
/// Counts the races, classes and genders in the PC and NPC profiles, and gives the counts to whoever runs the command, as a file.
/// It reads the two profile channels and changes nothing. The files are only attached to the reply, which nobody else sees.
///
const { SlashCommandBuilder, PermissionsBitField, MessageFlags } = require('discord.js')
const mod     = process.env.mod || "";
const config  = require(`../../config/${mod}_config.json`);
const Profile = require(`../../utilities/profileUtils.js`)
const PieChart = require(`../../utilities/pieChart.js`)

/// What is counted if nothing in the lists below fits, and what the smallest counts are merged into
const UNKNOWN = "other/unknown"
const TYPES   = ["PC","NPC"]

/// What to look for in each field: what it is counted as, and how players write it. One profile can be counted as several, such as
/// a multiclass
const fieldOptions =
{
	"race":
	{
		"aarakocra":/aara(cock|koc)ra/ig,
		"aasimar":/(aasimi?ar|assimar)/ig,
		"autognome":/autognome/ig,
		"bugbear":/bugbear/ig,
		"centaur":/centaur/ig,
		"changeling":/change?ling/ig,
		"custom lineage":/custom ?(?:line?age|race)?/ig,
		"dhampir":/(dhampir|dampire|dhampire|drampire)/ig,
		"dragonborn":/dragonborn/ig,
		"dwarf":/(dwarf|duergar)/ig,
		"elf":/(elf|eladrin|\b[^\-]elf\b|shadar\-? ?kai|elven|drow)/ig,
		"fairy":/fairy/ig,
		"firbolg":/firbolg/ig,
		"genasi":/(genasi|gensai)/ig,
		"gith":/gith.*/ig,
		"gnome":/gnome/ig,
		"goblin":/(goblii?n|gobb?o)/ig,
		"goliath":/goliath/ig,
		"grung":/grung/ig,
		"hadozee":/hadozee/ig,
		"half\-elf":/half\-? ?.*(elf|elven)/ig,
		"half\-orc":/half\-? ?orc/ig,
		"halfling":/halfling/ig,
		"harengon":/(rabbitfolk|haren?gon|herengon)/ig,
		"hexblood":/hexblood/ig,
		"hobgoblin":/hobgoblin/ig,
		"human":/(human|hooman)/ig,
		"kalashtar":/(kalashtar|kalashstar)/ig,
		"kenku":/kenku/ig,
		"kobold":/kobold/ig,
		"leonin":/leonin/ig,
		"lizardfolk":/lizard\-?folk/ig,
		"loxodon":/loxodon/ig,
		"minotaur":/min(otaur|otuar|itour|ator)/ig,
		"orc":/or[ck]/ig,
		"owlin":/owlin/ig,
		"plasmoid":/plasmoid/ig,
		"reborn":/reborn/ig,
		"satyr":/satyr/ig,
		"shifter":/shifter/ig,
		"tabaxi":/tabaxi/ig,
		"tiefling":/tiefling/ig,
		"tortle":/tortle/ig,
		"triton":/triton/ig,
		"warforged":/warforged/ig,
		"yuan-ti":/(yuan-? ?ti|pure ?\-?blood)/ig,
	},
	"class":
	{
		"artificer":/\b(arti?(fie?cer)?|alchemist|battle ?smith)\b/ig,
		"barbarian":/\b(barb(arian)?|zealot)\b/ig,
		"bard":/\b(bard)(lock)?\b/ig,
		"bloodhunter":/\bblood\-? ?hunter\b/ig,
		"cleric":/\b(cleric|priest)\b/ig,
		"druid":/\b((arch)?druid|circle)\b/ig,
		"fighter":/\b(fighter|battlemaster|echo|knight|echoknight|psi\-? ?warrior)\b/ig,
		"monk":/\b(monk|drunken)\b/ig,
		"paladin":/\b(pal|sorc)?(a?din|idan)\b/ig,
		"ranger":/\b(ranger|gloomstalker|drake ?warden)\b/ig,
		"rogue":/\b(rogue|rouge|arcane trickster|inquisitive|thief|swashbuckler)\b/ig,
		"sorcerer":/\b(sorc?(eror|erer|lock|e?r?eress)?|wild Magic)\b/ig,
		"warlock":/\b((sor|war|bard)?lock|hex.*)\b/ig,
		"wizard":/\b(wiz(ard)?|bladesinger)\b/ig
	},
	"gender":
	{
		"female":/\b(?:cis|demi|trans)?(feminine|femal[es]|fem|femme|f|woman|girl|she|her|mtf)s?\b/ig,
		"male":/\b(?:cis|demi|trans)?(male|m|he|him|ftm|masc|man)s?\b/ig,
		"femboy":/\bfem-?boy\b/ig,
		"nonbinary":/\b(agender|non\-? ?binary|none|they|them|none?|nope|n|enby\/a)\b/ig,
		"intersex":/\b(futa(?:nari)?|inter(?:sex)?|herm.*)\b/ig,
		"fluid":/\b((?:gender)?\-? ?fluid|any|all|changes?|changing|pangender|varies|ooze|yes|omni|\?+)\b/ig
	}
}
/// Names that have another one in them. Who is the first isn't counted as the second too
const CONTAINS = { "half-elf":"elf", "half-orc":"orc", "hobgoblin":"goblin" }

/// What NPCs can be besides those
const npcFieldOptions = {
	"race":
	{
		"celestial":/(angel|celestial|solar)/ig,
		"dragon":/(dragon\b|(great)? ?wyrm)/ig,
		"dryad":/dryad/ig,
		"fiend":/(arcanaloth|fiend|devil(?!.*tiefling)|demon|daemon|demoness|demonic|hell\-? ?hound|goristro|rakshasa)/ig,
		"succubus":/succubus/ig,
		"illithid":/(mind flayer|illithid)/ig,
		"mimic":/mimic/ig,
		"drider":/drider/ig,
		"eldritch":/eldritch/ig,
		"aberration":/aberration/ig,
		"fey":/\b(fae|fey|fairy|pixie)\b/ig,
		"ooze":/(ooze|slime)/ig,
		"spirit":/spirit/ig,
		"ghost":/ghost/ig,
		"lich":/lich/ig,
		"lamia":/lamia/ig,
		"medusa":/(medusa|gorgon)/ig,
		"kitsune":/kitsune/ig,
		"gnoll":/gnoll/ig,
		"were-":/\b(were\-?.*)/ig,
		"harpy":/harpy/ig,
		"insectoid":/\b(moth|bee|thri\-kreen)/ig,
		"kemonomimi":/kemonomimi/ig
	}
}

/// Run the slash command
async function execute(interaction)
{
	await interaction.deferReply({flags:MessageFlags.Ephemeral})
	const group       = interaction.options.getString('group');
	const field       = interaction.options.getString('field');
	const mergeLimit  = interaction.options.getInteger('mergelimit') ?? 4;
	const logProfiles = interaction.options.getBoolean('logprofiles') ?? true;
	const logUnknown  = interaction.options.getBoolean('logunknown') ?? false;
	const pieCharts   = interaction.options.getBoolean('piecharts') ?? false;
	const sliceLimit  = interaction.options.getInteger('slices') ?? undefined;
	const refresh     = interaction.options.getBoolean('refresh') ?? false;

	const { profiles, unnamed, time } = await Profile.fetchProfiles(interaction.guild, { refresh });
	const types   = group ? [group] : TYPES;
	const counted = profiles.filter(profile => types.includes(profile.type));
	const { demographics, unknown } = countDemographics(counted, mergeLimit, types, field ? [field] : Object.keys(fieldOptions));

	const files = [Profile.makeFile("demographics.json", logUnknown ? {...demographics, unknown} : demographics)];
	if (logProfiles) files.push(Profile.makeFile("profiles.json", {profiles, unnamed}));

	//If a chart can't be drawn, the counts are still given
	let content = `Counted ${counted.length} profiles, read ${time}`;
	try
	{
		if (pieCharts) files.push(...makePieCharts(demographics, sliceLimit));
	}
	catch (err)
	{
		console.error(err);
		content += `\nThe pie charts failed: ${err.message.split("\n")[0]}`;
	}
	await interaction.editReply({ content, files })
}

/// Draw a pie chart of everything that was counted: one for each field of the PCs, and of the NPCs. A field that nobody filled in gets none
/// @sliceLimit: How many names get their own slice. undefined for all
function makePieCharts(demographics, sliceLimit)
{
	return Object.entries(demographics).flatMap(([type, fields]) => Object.entries(fields).map(([field, counts]) => (
		{ name: `${type}_${field}.png`, attachment: PieChart.drawPie(`${type} ${field}`, counts, sliceLimit) }))).filter(file => file.attachment);
}

///
/// Count what the profiles say in each field. A profile that doesn't have a field isn't counted there
/// @profiles: From readProfiles in profileUtils.js
/// @mergeLimit: Whatever is counted this often or less is merged into UNKNOWN. 0 merges nothing
/// @types, @fields: Which of TYPES and fieldOptions to count
/// → { demographics, unknown }
///   demographics   the counts: { PC: { race: { elf: 5 }, class, gender }, NPC }
///   unknown        what nothing in the lists fits, by the profile's link: { PC: { race: { link: text } }, NPC }
///
function countDemographics(profiles, mergeLimit, types, fields)
{
	const demographics = {}, unknown = {};
	types.forEach(type =>
	{
		demographics[type] = {};
		unknown[type] = {};
		fields.forEach(field =>
		{
			const options = Object.entries({...fieldOptions[field], ...(type == "NPC" ? npcFieldOptions[field] : {})});
			const counts = {};
			const count = (option) => counts[option] = (counts[option] || 0) + 1;

			profiles.filter(profile => profile.type == type && profile[field]).forEach(profile =>
			{
				const fitting = options.filter(([, regex]) => profile[field].match(regex)).map(([option]) => option);
				const contained = fitting.map(option => CONTAINS[option]);
				fitting.filter(option => !contained.includes(option)).forEach(count);
				if (fitting.length == 0)
				{
					count(UNKNOWN);
					unknown[type][field] = {...unknown[type][field], [profile.url]: profile[field]};
				}
			})
			demographics[type][field] = mergeSmallCounts(counts, mergeLimit);
		})
	})
	return { demographics, unknown };
}

/// Sort counts by name, and merge the small ones into UNKNOWN. @mergeLimit: As for countDemographics
function mergeSmallCounts(counts, mergeLimit)
{
	const merged = {};
	Object.keys(counts).sort().forEach(option =>
	{
		const key = counts[option] <= mergeLimit ? UNKNOWN : option;
		merged[key] = (merged[key] || 0) + counts[option];
	})
	return merged;
}

const data = new SlashCommandBuilder()
	.setName(`demographics${config.DEV ? "dev" : ""}`)
	.setDescription('Parse all the profiles and output demographic data')
	.addStringOption(option => option
		.setName('field').setRequired(false)
		.setDescription('What to count (default all)')
		.addChoices(...Object.keys(fieldOptions).map(field => ({ name: field, value: field })))
	)
	.addStringOption(option => option
		.setName('group').setRequired(false)
		.setDescription('Whose profiles to count (default both)')
		.addChoices(...TYPES.map(type => ({ name: `${type}s`, value: type })))
	)
	.addIntegerOption(option => option
		.setName('mergelimit').setRequired(false)
		.setDescription('Merge items with this count or less into `other/unknown` (default 4, 0 for none)')
	)
	.addBooleanOption(option => option
		.setName('logprofiles').setRequired(false)
		.setDescription('Attach the profiles too (default true)')
	)
	.addBooleanOption(option => option
		.setName('logunknown').setRequired(false)
		.setDescription('List what could not be recognized (default false)')
	)
	.addBooleanOption(option => option
		.setName('piecharts').setRequired(false)
		.setDescription('Attach a pie chart of each field, for PCs and for NPCs (default false)')
	)
	.addIntegerOption(option => option
		.setName('slices').setRequired(false).setMinValue(1)
		.setDescription('How many names get their own slice in a pie chart, the biggest first (default all)')
	)
	.addBooleanOption(option => option
		.setName('refresh').setRequired(false)
		.setDescription('Read the channels again, for new and edited profiles (default false)')
	)

const userPermissions = [	PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages	];
const whitelistRoles  = [	config.role.Builder	];

module.exports =
{
	data: data,
	whitelistRoles: whitelistRoles,
	botPermissions: userPermissions,
	execute: execute,

	build:config.DEV //||config.PRODUCTION
};
