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
const { ISSUE, ISSUE_STYLE } = require(`../../utilities/awards/constants.js`);
const Utils = require(`../../utilities/utilFuncs.js`);
const tupperSchema = require(`../../database/tupperSchema.js`);

/// The note about an unclear name on a scene's approval post. Its texts are used here too, so that both always say the same
const NAME_NOTE = ISSUE.PART.LOW_MATCH;
/// Which note a name gets when a scene is closed and nobody answers, in the order they are listed: what has to be looked at comes first.
/// UNSURE and PARTIAL are without the name that follows them on the post. An NPC always has a note, and SURE has none
const CLOSING = { UNSURE: 'Unsure match', ONLY: NAME_NOTE.text({ isOnly: true }), NPC: NAME_NOTE.text({}), PARTIAL: 'Partial Match', SURE: 'Without a note' };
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
/// Who a name becomes when a scene is closed and nobody answers, by the same rules as closing itself (participants/nameMatch.js), and which note
/// the approval post then has about it, as findCharacterIssues in types/scene/award.js gives it.
/// @characters: The player's characters: [{ name, level }]. There is at least one
/// → { result, text, note }
///     result   one of CLOSING
///     text     who it is, and how alike the names are
///     note     the note as on the post, or null if there is none
///
function getClosingResult(name, characters)
{
	const { match, isSure, isPartial, other, ranked } = matchCharacter(name, characters);
	const percent = ({ rating }) => `${Math.round(rating * 100)}%`;
	if (!match)
		return { result: CLOSING.NPC, text: `NPC (closest: \`${ranked[0].name}\`, ${percent(ranked[0])})`, note: NAME_NOTE.text({}) };

	const text = `\`${match.name}\` (${percent(match)})`;
	if (isPartial)
		return { result: CLOSING.PARTIAL, text, note: ISSUE.PART.PARTIAL_MATCH.text({ names: [name] }) };
	if (isSure)
		return { result: CLOSING.SURE, text, note: null };
	// Any name becomes a player's only character, so the note says that instead of the name
	const isOnly = characters.length === 1;
	return { result: isOnly ? CLOSING.ONLY : CLOSING.UNSURE, text, note: NAME_NOTE.text({ isOnly, names: [name], others: [other] }) };
}

/// A title, and a line with how many names there are of each result
function countResults(tupperData)
{
	const counts = Object.values(CLOSING).map(result => `- ${result}: ${tupperData.filter(t => t.closing.result === result).length}`);
	return ['When a scene is closed and nobody answers:', ...counts].join('\n');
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

		value += `\n-# **Closest match**: ${t.closest.name} (${Math.round(t.closest.rating * 100).toFixed(2)}%)`
		// The note looks as it does on the approval post
		const note = t.closing.note ? `${ISSUE_STYLE.PERSONAL.NOTE}${t.closing.note}\n` : '';
		value = `**Closing a scene**: ${t.closing.text}\n${note}${value}`.slice(0, EMBED_MAX.FIELD_LENGTH)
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

		const closestMatch = charUtils.findClosestMatch(tupper, userId);
		const closest = closestMatch.match ?? closestMatch.matches?.[0]

		return {
			tupper,
			userId,
			match,
			candidates,
			closest,
			closing: getClosingResult(tupper, charUtils.getCharacters(userId))
		};
	})


	return tupperData;
}

/// The names for the file, in the order of CLOSING. → [{ tupper, userId, closing, note, closestMatch }]
///   closing        who the name becomes when a scene is closed and nobody answers
///   note           the note about it on the approval post, or null if there is none
///   closestMatch   the closest character by findClosestMatch in charUtils.js, which everything else uses. That one goes by 15%
function ListTupperData(tupperData)
{
	const describeClosest = ({ name, rating }) =>
	{
		const percent = `${Math.round(rating * 100)}%`;
		return rating >= 0.15 ? `\`${name}\` (${percent})` : `No match (closest: \`${name}\`, ${percent})`;
	};
	return [...tupperData].sort(compareResults).map(({ tupper, userId, closing, closest }) =>
		({ tupper, userId, closing: closing.text, note: closing.note, closestMatch: describeClosest(closest) }));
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
