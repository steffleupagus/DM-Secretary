const normalize = "NFKC";
const badChars  = /[\[\]\(\)\<\>\{\}\|\`\#\.\!\*\_\:\~]/g
const breakRegex = /[`-]{3}\n?(\s*|\u200B*|<\:.*\:[0-9]*>)?\n?[`-]{3}/
const customEmoji = /\<?\:[a-zA-Z0-9]*\:[0-9]*\>?/;
const emojiRegex = /(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/mg
//const nameRegex  = /^[\[\|\|️\•\⊰\*\`\"\'\>\s_]*name[:\]_\-\|\|️\.\*\`\"\'\s\n]*\(?([^\n\`\(\[\]\)]*)\)?/mgi
const nameRegex = /^[\>\[\|\|️\_\*\`\s\️\"]*(?:(?:normal|full|character) )?name(?![a-z])[\"\`\*\_\]\:\s\(]*([^\n]*)$/mig
//\•\⊰
///
/// Make the patterns that find a field of a profile, such as its race. Each takes the rest of the line, also what is in brackets
/// @words: What the field can be called, as part of a pattern
/// Returns: the patterns, in the order to try them. First a line that starts with the word, and then one with the word in a longer label, such as "Race/Class:"
///
const makeFieldRegexes = (words) => [
	new RegExp(`^[\\[|\\uFE0F*\`"'>\\s_]*(?:${words})(?![a-z])[:\\]_\\-|\\uFE0F.*\`"'\\s]*([^\\n]*)`, "mgi"),
	new RegExp(`^[^:\\n]{0,30}\\b(?:${words})\\b[^:\\n]{0,20}:([^\\n]*)`, "mgi")]

const mod = process.env.mod || "";
const config = require(`../config/${mod}_config.json`);
const MsgUtils = require(`./messageUtils.js`);

/// How much of a post is kept as start, to see how it began if its name was read wrong
const START_LENGTH = 200;

///
/// Read the fields of a profile from its cleaned text
/// @message: The post, for its author, id, link and time
/// @content: Its text, cleaned by parseProfile
/// Returns: the fields, each null if it isn't there, or null if this is the template that players copy
///
function parseProfileFields(message, content)
{
	const profile =
	{
		name:null,
		user:message.author.id,
		profileId:message.id,
		url:message.url,
		time:message.createdTimestamp,
		start:content.slice(0, START_LENGTH)
	}
	const fields = {
		"name":[nameRegex],
		"gender":makeFieldRegexes("gender|sex"),
		"race":makeFieldRegexes("race|species"),
		"class":makeFieldRegexes("class(?:es|\\(es\\))?")
	}

	for (const [field,regexes] of Object.entries(fields))
	{
		//The first line that the first fitting pattern finds
		const match = regexes.map(regex => [...content.matchAll(regex)][0]).find(match => match);
		profile[field] = match ? match[1].replace(/[*_`]/g,"").trim() : null;
	}

	//Dummy hack to prevent the template post from getting logged
	if ("1142993266996953218" == message.id || profile.name?.startsWith("Age:"))
		return null
	//Without what is in brackets, such as a level or a nickname
	if (profile.name)
		profile.name = profile.name.replace(/[\(\[\<\{].*?[\}\>\]\)]/g,"").replace(badChars,"").replace(/\s+/g," ").trim();
	return profile	
}

///
/// Take the first line of a post as the name, for a profile that doesn't say which line that is
/// @message, @content: As for parseProfileFields
/// Returns: the name, or null if nothing is left of it, such as for "..." or a post without text
///
function findNameInFirstLine(message, content)
{
	const line = content.split("\n")[0].replace(/.*name(?![a-z])\:?/i,"").trim()
	return parseProfileFields(message, `name: ${line}`)?.name || null
}

///
/// Process the profile message into usable data. The message itself isn't changed
/// @fallback: Whether to take the first line as the name if no line is marked as the name
/// Returns: the profile, without a name if none was found, or null for the template that players copy
///
function parseProfile(message, fallback = true) {
	const pcProfile = message.channel.id == config.chan.pcProfile

	const content = (message.content ?? "").replace(breakRegex,"")
										   .replace(emojiRegex,"")
										   .replace(customEmoji,"")
										   .normalize(normalize).trim();

	//Parse the profile
	const profile = parseProfileFields(message, content);
	if (profile)
	{
		profile.type  = pcProfile ? "PC" : "NPC"

		//If we didn't find a name, try a fallback test.
		if (!profile.name && fallback)
			profile.name = findNameInFirstLine(message, content)
		console.log(`${profile.profileId}: ${profile.name}`)
	}

	//console.log(profile)
	return profile
}

///
/// Read all profiles in one channel. A long profile can be several posts in a row. Only the first has the name, and the links of the others are
/// added to it
/// @messages: The channel's posts, the oldest first
/// @user: Only read this player's posts. null for everyone's
/// Returns: { profiles, unnamed }
///   profiles   the profiles that have a name, from parseProfile. url has a line for each of their posts
///   unnamed    the posts where no name was found and that don't belong to a profile, such as a picture on its own
///
function readProfiles(messages, user = null)
{
	const profiles = [], unnamed = [];
	//The profile that the last post belongs to, or null if it belongs to none. A post by the same player may continue it
	let current = null;
	for (const message of messages)
	{
		if (current?.user != message.author.id)
			current = null;
		if (user && user != message.author.id)
			continue;

		const profile = parseProfile(message, !current);
		if (profile?.name)
		{
			profiles.push(profile);
			current = profile;
		}
		else if (profile && current)
			current.url += "\n" + profile.url;
		else if (profile)
			unnamed.push(profile);
	}
	return { profiles, unnamed };
}

/// What fetchProfiles read last, for everyone. It is only in memory, so it is gone when the bot restarts
let profileCache = null;

///
/// Get the profiles of both profile channels. Reading them takes a while, because Discord gives only 100 posts at a time, so they are kept
/// and given again the next time. What was posted, edited or deleted since then is only seen with refresh
/// @guild: The server
/// @user: Only this player's profiles. null for everyone's
/// @refresh: Read the channels again
/// Returns: { profiles, unnamed, count, time }: as readProfiles, the PC channel first, how many posts the channels have, and when they
///          were read, as text that Discord shows as "5 minutes ago"
///
async function fetchProfiles(guild, { user = null, refresh = false } = {})
{
	//Only kept once both channels are read, so a fault halfway leaves what was there
	if (refresh || !profileCache)
		profileCache = await readChannels(guild);

	const { profiles, unnamed, count, time } = profileCache;
	const isWanted = (profile) => !user || profile.user == user;
	return { profiles: profiles.filter(isWanted), unnamed: unnamed.filter(isWanted), count, time: `<t:${Math.floor(time / 1000)}:R>` };
}

/// Read both profile channels, for fetchProfiles. time is in milliseconds here
async function readChannels(guild)
{
	const time = Date.now(), profiles = [], unnamed = [];
	let count = 0;
	for (const id of [config.chan.pcProfile, config.chan.npcProfile])
	{
		const messages = await MsgUtils.fetchAll(await guild.channels.fetch(id), { reverseArray: true, userOnly: true });
		const found = readProfiles(messages.values());
		profiles.push(...found.profiles);
		unnamed.push(...found.unnamed);
		count += messages.size;
	}
	return { profiles, unnamed, count, time };
}

///
/// Make a file to attach to a reply. These files can have real names and ids, so they are never saved in the project's folder
/// @name: What the file is called
///
const makeFile = (name, content) => ({ name, attachment: Buffer.from(JSON.stringify(content, null, 2)) });

module.exports = {
	parseProfile,
	readProfiles,
	fetchProfiles,
	makeFile
}
