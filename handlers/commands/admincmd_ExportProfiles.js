///
/// Gives every profile in the two profile channels to whoever runs the command, as a file. It compares nothing and saves nothing
/// in the database: the file is a list of names to check against, also of players who haven't posted for so long that Tupper's log forgot them.
/// The file has real names, so it is only attached to the reply, which nobody else sees. It must not be put in the project's folder.
///
const { SlashCommandBuilder, MessageFlags, PermissionsBitField } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);

const Profile = require('../../utilities/profileUtils.js');


/// Run the command: get the profiles, and answer with the counts and the file
async function execute(interaction)
{
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const user = interaction.options.getUser('user')?.id ?? null;

	const refresh = interaction.options.getBoolean('refresh') ?? false;
	const { profiles, unnamed, count, time } = await Profile.fetchProfiles(interaction.guild, { user, refresh });
	const countType = (type) => profiles.filter(profile => profile.type === type).length;
	const content = [`Read ${count} posts ${time}:`,
		`- PC profiles: ${countType('PC')}`, `- NPC profiles: ${countType('NPC')}`, `- Posts without a name: ${unnamed.length}`].join('\n');
	await interaction.editReply({ content, files: [Profile.makeFile('profiles.json', { profiles, unnamed })] });
}

const data = new SlashCommandBuilder()
	.setName(`exportprofiles${config.DEV ? "dev" : ""}`)
	.setDescription('Get a file with the profiles in both profile channels')
	.addUserOption(option => option
		.setName('user').setRequired(false)
		.setDescription('Only the profiles of this user')
	)
	.addBooleanOption(option => option
		.setName('refresh').setRequired(false)
		.setDescription('Read the channels again, for new and edited profiles (default false)')
	);

module.exports =
{
	data: data,
	whitelistRoles: [ config.role.Builder ],
	botPermissions: [ PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages ],
	execute: execute,

	build:config.DEV
};
