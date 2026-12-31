const {
	SlashCommandBuilder,
	EmbedBuilder,
	MessageFlags,
	PermissionsBitField,
} = require("discord.js");

const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const Embed = require(`../../utilities/EmbedPaginator.js`);
const charUtils = require(`../../utilities/charUtils.js`);
const charMatch = require(`../../utilities/charMatchUtils.js`);
const { matchCharacter } = require(`../../utilities/awards/participants/nameMatch.js`);
const Utils = require(`../../utilities/utilFuncs.js`);
const tupperSchema = require(`../../database/tupperSchema.js`);

/// What can become of a name when a scene is closed and nobody answers, in the order they are listed: what has to be looked at comes first
const CLOSING = { NOTE: 'with a note', NPC: 'NPC', SURE: 'sure' };
/// The most that Discord allows in an embed, with some room to spare
const EMBED_MAX = { FIELDS: 25, FIELD_LENGTH: 1024, NAME_LENGTH: 256, TOTAL_LENGTH: 5900 };

const staffRoles = [ config.role.Staff, config.role.Moderator, config.role.Builder ];

///
/// Shows one player's names in an embed, or with the file option puts them in a file. The file covers every player, unless a user is picked.
/// Only staffRoles can make it, because it has names and ids of other players
///
async function execute(interaction) {
	const ephemeral = {flags: MessageFlags.Ephemeral}
	await interaction.deferReply({...ephemeral})

	const member = interaction.member;
	const staff = Utils.hasAnyRole(member, staffRoles)
	const pickedUser = interaction.options.getUser('user')
	const makeFile = interaction.options.getBoolean('file') ?? false
	if (makeFile && !staff)
		return await interaction.editReply("Only Staff, Moderators and Builders can make the file.");

	// Without a player, nameMatchTest covers everyone
	const user = pickedUser?.id ?? (makeFile ? null : interaction.user.id)
	const tupperData = await nameMatchTest(user);
	// The file is attached. It has real names, so it isn't saved in the project's folder
	if (makeFile)
		await interaction.editReply({ content: countResults(tupperData), files: [{ name: 'names.json', attachment: Buffer.from(JSON.stringify(ListTupperData(tupperData), null, 2)) }] });
	else
	{
		const embed = GenerateEmbed(tupperData);
		await interaction.followUp({embeds:[embed]});
	}
}

///
/// Who a name becomes when a scene is closed and nobody answers, by the same rules as closing itself (participants/nameMatch.js).
/// @characters: The player's characters: [{ name, level }]. There is at least one
/// → { result, text }: one of CLOSING, and the same with who it is and how alike the names are. A player's only character is marked, because any name becomes them
///
function getClosingResult(name, characters)
{
	const { match, isSure, ranked } = matchCharacter(name, characters);
	const percent = ({ rating }) => `${Math.round(rating * 100)}%`;
	if (!match)
		return { result: CLOSING.NPC, text: `NPC (closest: \`${ranked[0].name}\`, ${percent(ranked[0])})` };

	const result = isSure ? CLOSING.SURE : CLOSING.NOTE;
	const only = !isSure && characters.length === 1 ? ', only character' : '';
	return { result, text: `\`${match.name}\` (${percent(match)}${only})${isSure ? '' : `, ${CLOSING.NOTE}`}` };
}

/// One line with how many names there are of each result
function countResults(tupperData)
{
	const counts = Object.values(CLOSING).map(result => `${tupperData.filter(t => t.closing.result === result).length} ${result}`);
	return `When a scene is closed and nobody answers: ${counts.join(', ')}`;
}

/// Sorts names by what becomes of them, in the order of CLOSING
const compareResults = (a, b) => Object.values(CLOSING).indexOf(a.closing.result) - Object.values(CLOSING).indexOf(b.closing.result);

function GenerateEmbed(tupperData)
{
	const counts = countResults(tupperData);
	tupperData.sort(function (a, b) {
		return compareResults(a, b) || (b.match?.rating - a.match?.rating) ||
				(b.candidates?.[0]?.rating - a.candidates?.[0]?.rating);
	})
	tupperData = tupperData.slice(0, EMBED_MAX.FIELDS);
  
	const embed = new EmbedBuilder()
	embed.setTitle("Tupper Matches")
	embed.setDescription(counts)
	const fields = tupperData.map( t => {
		// As it was posted, because closing a scene goes by that
		const name = t.tupper.slice(0, EMBED_MAX.NAME_LENGTH);
		let value = "**No match**";
		if (t.match && t.match.partial)
			value = `- ${t.match.target} (Partial Match: ${t.match.partial})`
		else if (t.match)
			value = `- ${t.match.target} (Match: ${Math.round(t.match.rating * 100).toFixed(2)}%)`
		else if (t.candidates.length > 0)
			value = "**No match** (*NPC*) | Candidates:\n" +
					t.candidates.map( c => `-# - ${c.target} (${Math.round(c.rating * 100).toFixed(2)}%)`).join("\n")

		value += `\n-# **Old method**: ${t.oldBest.name} (${Math.round(t.oldBest.rating * 100).toFixed(2)}%)`
		value = `**Closing a scene**: ${t.closing.text}\n${value}`.slice(0, EMBED_MAX.FIELD_LENGTH)
		return {name, value}
	})

	// Leave out what doesn't fit
	let length = counts.length;
	const fitting = fields.filter(({ name, value }) => (length += name.length + value.length) <= EMBED_MAX.TOTAL_LENGTH);
	embed.addFields(fitting)
	return embed
}

/// Compare the names on record with their player's characters. @targetUser: The player's id, or null for every player
async function nameMatchTest(targetUser = null) {
	const tupperLog = await tupperSchema.find();
	let tupperData = tupperLog.map((tup) => {
		return { n: tup.t, u: tup.aId };
	});
	if (targetUser) tupperData = tupperData.filter( t => t.u == targetUser );

	const seen = new Set();
	const tuppers = tupperData.filter((t) => {
		const key = `${t.n}-${t.u}`;
		return seen.has(key) ? false : seen.add(key);
	});
	console.log("Tuppers: " + tuppers.length);
	tupperChars = tuppers.map(t => t.n)
	tupperChars.sort()

	let charData = charUtils.charCache.map(char => {
		return { n: char.name, u: char.user };
	});
	if (targetUser) charData = charData.filter( c => c.u == targetUser );
	const charIDs = [...new Set(charData.map( c => c.u ))];
	console.log("Characters: " + charData.length);

	tupperData = tuppers.filter( t => charIDs.includes(t.u) )
	.map(t => {
		const tupper = t.n;
		const userId = t.u;
		const userChars = charData.filter( c => c.u == t.u ).map( c => c.n );

		//const matches = charMatch.findBestMatch(tupper, charNames);
		const matches = charMatch.findBestMatch(tupper, userChars);
		const match = matches.bestMatch;
		const candidates = matches.rawRatings.map(m => ({target: m.target, rating: m.rating, partial: m.partial}))

		const oldMatch = charUtils.findClosestMatch(tupper, userId);
		const oldBest = oldMatch.match ?? oldMatch.matches?.[0]

		return {
			tupper,
			userId,
			match,
			candidates,
			oldBest,
			closing: getClosingResult(tupper, charUtils.getCharacters(userId))
		};
	})


	return tupperData;
}

/// The names for the file, with one line for each way of matching. → a list, in the order of CLOSING
function ListTupperData(tupperData)
{
	tupperData = [...tupperData].sort(compareResults);
	//tupperData.map( t => {if (t.match?.rating == 1) delete t.candidates} )
	//tupperData.forEach( t => delete t.candidates )
	//tupperData = tupperData.filter( t => t.match != null && (t.match.rating < 1) )
	//tupperData = tupperData.filter( t => t.match != null )

	tupperData = tupperData
	// .filter( t => {
	// 	if (t.match)
	// 		return t.oldBest.name != t.match.target
	// 	else if (t.candidates.length > 0)
	// 		return t.oldBest.name != t.candidates[0].target
	// 	return true
	// })
	.map(t => {
		if (t.match)
		{
			m = t.match?.rating >= charMatch.THRESHOLD.BESTMATCH ? "Match" : "No Match"
			t.newBest = `[${m}] ${t.match.target}\t(${Math.round(t.match.rating * 100).toFixed(2)}%)`;
		}
		else if (t.candidates.length > 0)
		{
			t.match = t.candidates[0]
			m = t.match?.rating >= charMatch.THRESHOLD.BESTMATCH ? "Match" : "No Match"
			t.newBest = `[${m}] ${t.match.target}\t(${Math.round(t.match.rating * 100).toFixed(2)}%)`;
		}
		delete t.match;
		delete t.candidates;
		t.closing = t.closing.text;
		m = t.oldBest?.rating >= 0.15 ? "Match" : "No Match"
		t.oldBest = `[${m}] ${t.oldBest.name}\t(${Math.round(t.oldBest.rating * 100).toFixed(2)}%)`;
		return t
	})

	return tupperData;
}

const data = new SlashCommandBuilder()
	.setName("testnames")
	.setDescription("Test name matching from Tupper log")
	.addUserOption(option => option
		.setName('user')
		.setDescription('Specify a user')
		.setRequired(false)
	)
	.addBooleanOption(option => option
		.setName('file')
		.setDescription('Staff only: get a file, of every player unless you pick a user')
		.setRequired(false)
	)
const userPermissions = [PermissionsBitField.Flags.SendMessages];
module.exports = {
	data: data,
	userPermissions: userPermissions,
	execute: execute,
	build: config.PRODUCTION || config.DEV,
};
