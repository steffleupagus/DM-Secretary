const path = require('path');
const { SlashCommandBuilder,
		EmbedBuilder,
		MessageFlags,
		PermissionsBitField,

		AttachmentBuilder,
		ContainerBuilder,
		FileBuilder,
		SectionBuilder,
		TextDisplayBuilder,
		UserSelectMenuBuilder,

		ButtonStyle } = require('discord.js')
const Prompt = require(`../../utilities/promptUtils.js`)

const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const ephemeral = {flags:MessageFlags.Ephemeral};

/// The sample JSON files the demos attach, from the data/ folder
const SAMPLE = { DUEL: 'duelData.json', SCENE: 'sceneData.json' };

/// Build the upload for a sample JSON file
function jsonAttachment(name)
{
	// Resolve from this file, so it works whatever folder the bot was started in
	return new AttachmentBuilder(path.join(__dirname, '../../data', name), { name });
}

/// Build the v2 component that displays an uploaded file. Components v2 messages don't show
/// attachments on their own: the upload stays hidden unless a component references it by name.
function fileComponent(name)
{
	return new FileBuilder().setURL(`attachment://${name}`);
}

function getSelectRow() {
	const id = "demo.locations"
	const label = "●▬▬▬▬▬ 𝕷𝖔𝖈𝖆𝖙𝖎𝖔𝖓𝖘 ▬▬▬▬▬●"
	let options = ["City Square","Administrative District","Entertainment District","Colosseum","Silver Thorn Brothel","Residential Quarter","Ample Ogre Inn","Manticore's Dream Tavern","Veluthe Oro Gardens","Mercantile Quarter","Cyu'unt Restaurant","Sewer","Slum","City Dock","Outside Blessed Gate","Outside Cursed Gate","Wilderness","Arcanum Tower","Temple District","Den of Iniquity","Gladiators Guard Barracks"];
	for (let i=0; i < options.length; ++i)
	{
		options[i] = Prompt.createSelectOption(	`Label: ${options[i]}`, 
												`Desc: Description for ${options[i]}`,
												options[i]);
	}
	const row = Prompt.createSelectRow("demo.select", options, 0, 3, label)
	return row;
}
function getButtonRow() {
	const options = [
		{style:ButtonStyle.Primary, emoji:"☑️", custom_id:"demo.bluecheck"},
		{style:ButtonStyle.Success, emoji:"✅", custom_id:"demo.greencheck"},
		{style:ButtonStyle.Danger, emoji:"❌", custom_id:"demo.redx"},
		{style:ButtonStyle.Secondary, emoji:"✖️", custom_id:"demo.grayx"},
		{style:ButtonStyle.Secondary, emoji:"🔒", custom_id:"demo.locked", disabled:true}
	]
	const row = Prompt.createButtonRow(options)
	return row;
}
/// Demo: an embed with buttons, a select menu and a JSON attachment
async function TestComponentEmbed(interaction) {
	let embed = new EmbedBuilder();
		embed.setTitle("Interaction Demo");
		embed.setDescription("Demo buttons & select box");
	const buttons = getButtonRow()
	const select = getSelectRow()

	// Embed messages show uploads by themselves, so no file component is needed here
	const file = jsonAttachment(SAMPLE.SCENE);

	const rows = [buttons,select]
	await interaction.reply({embeds:[embed], files:[file], components: rows, ...ephemeral})
}
/// Demo: a modal with one text input, echoed back once submitted
async function TestModal(interaction) {
	// A unique id, so a submit from an earlier, cancelled modal can be told apart from this one
	const id = `demo.modal.${interaction.id}`;
	const submitted = await Prompt.promptModal(interaction, "Modal Demo", id);
	// Nothing to answer if it timed out, or if the submit belongs to another modal
	if (submitted?.customId !== id) return;

	await submitted.reply({content:`Modal input: ${submitted.fields.getTextInputValue("input")}`,
							...ephemeral})
}

/// Demo: a components v2 message with a section and a JSON attachment.
/// update = true edits the existing demo message instead of sending a new one.
async function TestComponentV2(interaction, update = false)
{
	const content = `This text is inside a Text Display component! ` + 
					`You can use **any __markdown__** available inside this component too.`;
	const file = jsonAttachment(SAMPLE.DUEL);

	const exampleTextDisplay = new TextDisplayBuilder().setContent(content);
	const exampleSection = new SectionBuilder()
	.addTextDisplayComponents(
		(textDisplay) => textDisplay.setContent(content),
		(textDisplay) => textDisplay.setContent('Using a section, you may only use up to three Text Display components.'),
		(textDisplay) => textDisplay.setContent('And you can place one button or one thumbnail component next to it!'),
	)
	.setButtonAccessory((button) =>
		button.setCustomId('showContainer').setLabel('Button inside a Section').setStyle(ButtonStyle.Primary),
	);

	const reply = { components: [exampleSection, fileComponent(SAMPLE.DUEL)], files: [file],
					flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral };
	await (update ? interaction.update(reply) : interaction.reply(reply));
}

/// Swap the v2 demo message to its container layout, with a different JSON attachment
async function EditComponentV2(interaction)
{
	const content = `This text is inside a Text Display component! ` + 
	`You can use **any __markdown__** available inside this component too.`;

	const file = jsonAttachment(SAMPLE.SCENE);

	const exampleContainer = new ContainerBuilder()
	.setAccentColor(0x0099ff)
	.addTextDisplayComponents((textDisplay) => textDisplay.setContent(content))
	.addActionRowComponents((actionRow) =>
		actionRow.setComponents(new UserSelectMenuBuilder().setCustomId('exampleSelect').setPlaceholder('Select users')),
	)
	.addSeparatorComponents((separator) => separator)
	.addSectionComponents((section) =>
		section
			.addTextDisplayComponents(
				(textDisplay) => textDisplay.setContent(content),
				(textDisplay) => textDisplay.setContent('And you can place one button or one thumbnail component next to it!'),
			)
			.setButtonAccessory((button) =>
				button.setCustomId('showSimple').setLabel('Button inside a Section').setStyle(ButtonStyle.Primary),
			),
	)
	.addFileComponents(fileComponent(SAMPLE.SCENE));

	await interaction.update({
		components: [exampleContainer],
		files: [file],
		flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
	});
}

/// The features /demo can show, keyed by the value of its `feature` option.
/// Adding an entry here also adds it to the command's choices.
const FEATURES = {
	embed:	{ name: 'Embed + components',	run: TestComponentEmbed },
	v2:		{ name: 'Components v2',		run: TestComponentV2 },
	modal:	{ name: 'Modal',				run: TestModal },
};

/// Run the demo picked in the `feature` option
async function execute(interaction)
{
	// The option is required and limited to the FEATURES keys, so the lookup always succeeds
	await FEATURES[interaction.options.getString('feature', true)].run(interaction);
}

async function button(interaction)
{
	if (interaction.customId == "showContainer")
	{
		return EditComponentV2(interaction)
	}
	else if (interaction.customId == "showSimple")
	{
		return TestComponentV2(interaction, true)
	}

	await interaction.reply({content:`Handling: ${interaction.customId}`,
							...ephemeral})
}

async function select(interaction)
{
	// console.log(interaction)
	await interaction.reply({content:`Handling ${interaction.customId}: ${interaction.values.join(", ")}`,
							...ephemeral})
}

const data = new SlashCommandBuilder()
	.setName('demo')
	.setDescription('Demo Features')
	.addStringOption(o => o.setName('feature').setDescription('Which feature to demo').setRequired(true)
		.addChoices(...Object.entries(FEATURES).map(([value, { name }]) => ({ name, value }))))

const userPermissions = [	PermissionsBitField.Flags.SendMessages	];
module.exports =
{
	data: data,
	whitelistRoles: [
		config.role.Builder
	],
	userPermissions: userPermissions,
	execute: execute,
	button: button,
	select: select,

	build:config.DEV
};