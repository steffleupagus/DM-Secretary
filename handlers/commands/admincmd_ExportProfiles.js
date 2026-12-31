///
/// Reads every profile in the two profile channels and gives them to whoever runs the command, as a file. It compares nothing and saves nothing
/// in the database: the file is a list of names to check against, also of players who haven't posted for so long that Tupper's log forgot them.
/// The file has real names, so it is only attached to the reply, which nobody else sees. It must not be put in the project's folder.
///
const { SlashCommandBuilder, MessageFlags, PermissionsBitField } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const MsgUtils = require('../../utilities/messageUtils.js');
const Profile = require('../../utilities/profileUtils.js');

///
/// Read the profiles of one channel. It takes a while, because Discord gives only 100 posts at a time
/// @channel: The channel's id
/// @user: Only read this player's posts. null for everyone's
/// → { profiles, unnamed, count }: as readProfiles in profileUtils.js, and how many posts the channel has
///
async function readChannel(guild, channel, user)
{
	const messages = await MsgUtils.fetchAll(await guild.channels.fetch(channel), { reverseArray: true, userOnly: true });
	return { ...Profile.readProfiles(messages.values(), user), count: messages.size };
}

/// Run the command: read both channels, and answer with the counts and the file
async function execute(interaction)
{
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const user = interaction.options.getUser('user')?.id ?? null;

	const pc = await readChannel(interaction.guild, config.chan.pcProfile, user);
	const npc = await readChannel(interaction.guild, config.chan.npcProfile, user);
	const profiles = [...pc.profiles, ...npc.profiles], unnamed = [...pc.unnamed, ...npc.unnamed];

	const content = [`Read ${pc.count + npc.count} posts:`,
		`- PC profiles: ${pc.profiles.length}`, `- NPC profiles: ${npc.profiles.length}`, `- Posts without a name: ${unnamed.length}`].join('\n');
	const attachment = Buffer.from(JSON.stringify({ profiles, unnamed }, null, 2));
	await interaction.editReply({ content, files: [{ name: 'profiles.json', attachment }] });
}

const data = new SlashCommandBuilder()
	.setName(`exportprofiles${config.DEV ? "dev" : ""}`)
	.setDescription('Get a file with the profiles in both profile channels')
	.addUserOption(option => option
		.setName('user').setRequired(false)
		.setDescription('Only the profiles of this user')
	);

module.exports =
{
	data: data,
	whitelistRoles: [ config.role.Builder ],
	botPermissions: [ PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages ],
	execute: execute,

	build:config.DEV
};
