///
/// /awardecho (DEV only): run the award pipeline on made-up characters (utilities/awards/types/_echo.js).
/// Always a dry run: it posts to the scene debug channel, pings nobody, and leaves this channel as it is. The buttons on
/// that post do work: they use the DEV daily-cap records and the debug XP log, and RPP payments are only logged.
/// Options try out several pages, automatic closing, stepping through the stages, and stopping or failing in one.
///
const { SlashCommandBuilder, MessageFlags, PermissionsBitField } = require('discord.js');
const Awards = require('../../utilities/awards/index.js');
const { STAGES } = require('../../utilities/awards/pipeline.js');
const { CLOSURE } = require('../../utilities/awards/constants.js');

const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);

/// Every stage as a choice for stop_at and fail_at
const stageChoices = STAGES.map(key => ({ name: key, value: key }));

const data = new SlashCommandBuilder()
	.setName('awardecho')
	.setDescription('DEV: test the award pipeline with made-up characters')
	.addIntegerOption(o => o.setName('characters').setDescription('How many characters (default 3)').setMinValue(1).setMaxValue(60))
	.addBooleanOption(o => o.setName('auto').setDescription('Act as if the thread was archived (no confirmation)'))
	.addBooleanOption(o => o.setName('step').setDescription('Wait for a click before each stage'))
	.addStringOption(o => o.setName('stop_at').setDescription('Stop before this stage').addChoices(...stageChoices))
	.addStringOption(o => o.setName('fail_at').setDescription('Fail in this stage, to test the error report').addChoices(...stageChoices));

async function execute(interaction)
{
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const auto = interaction.options.getBoolean('auto') ?? false;
	await Awards.close('_echo', {
		interaction,
		dryRun: true,
		auto,
		// Otherwise the pipeline works the mode out from the interaction
		mode: auto ? CLOSURE.ARCHIVE : undefined,
		args: { characters: interaction.options.getInteger('characters') ?? undefined },
		debug: {
			step: interaction.options.getBoolean('step') ?? false,
			stopAt: interaction.options.getString('stop_at'),
			failAt: interaction.options.getString('fail_at'),
		},
	});
}

/// Every button on the test award
async function button(interaction)
{
	// The pipeline's own questions (Next / Stop, the confirmation) are replies to /awardecho, so their clicks can arrive
	// here too. They are already being waited for, and Discord accepts only one response per click.
	if (!interaction.customId.startsWith('awardecho.'))
		return;
	await Awards.handleComponent('_echo', interaction);
}

module.exports =
{
	data: data,
	whitelistRoles: [ config.role.Builder ],
	userPermissions: [ PermissionsBitField.Flags.SendMessages ],
	execute: execute,
	button: button,

	build: config.DEV
};
