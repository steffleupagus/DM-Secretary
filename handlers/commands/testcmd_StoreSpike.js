///
/// Test command: /storespike, DEV only. Kept for the components v2 planning stage (10a in plan_approvalPipeline.md).
///
/// Checks utilities/awards/store.js against real Discord, with the message drawn either way:
///   format:embed   a standard embed; Discord shows the award.json upload by itself
///   format:v2      components v2; a file component has to reference award.json, and may be the only place it appears
///
///   /storespike          posts a spike message with award.json, then one store.write on it:
///                        [0] where does award.json show up: message.attachments, a file component, or both?
///                        [1] does one message.edit({attachments:[], files}) swap award.json cleanly?
///                        [3] does an old (saved) URL still download after the swap? (informational only)
///   🔄 Read  (button)    reads award.json from interaction.message. Press it after a bot restart:
///                        [2] does a freshly fetched URL work after a restart?
///   ✏️ Edit via interaction (button)
///                        swaps award.json with deferUpdate + interaction.editReply instead of message.edit:
///                        [4] does editReply behave the same (one award.json, new content)?
///   🗑️ Remove award.json (button)
///                        store.remove: [5] does the message keep its text but lose award.json?
///   ➕ New award.json (button)
///                        store.write with a brand-new award: [6] one award.json again, readable, with the new data?
///
/// ⚠️ PARTIAL means Discord did the right thing, but store.read couldn't find the file in message.attachments
/// and the spike had to read it through the file component. The store would need changing to support that format.
///
const { SlashCommandBuilder,
		ActionRowBuilder,
		ButtonBuilder,
		ButtonStyle,
		ComponentType,
		ContainerBuilder,
		EmbedBuilder,
		FileBuilder,
		MessageFlags,
		PermissionsBitField } = require('discord.js');
const store = require('../../utilities/awards/store.js');

const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const ephemeral = { flags: MessageFlags.Ephemeral };

/// The ways the spike message can be drawn: the values of the command's `format` option
const FORMAT = { EMBED: 'embed', V2: 'v2' };

/// Accent colour of the spike message, the same in both formats
const COLOR = 0x0099ff;

/// The format a spike message was posted in. Read from its flags, so buttons still work after a restart.
function formatOf(message)
{
	return message.flags.has(MessageFlags.IsComponentsV2) ? FORMAT.V2 : FORMAT.EMBED;
}

/// The button row on the spike message
function spikeButtons()
{
	return new ActionRowBuilder().addComponents(
		new ButtonBuilder().setCustomId('storespike.read').setLabel('Read').setEmoji('🔄').setStyle(ButtonStyle.Primary),
		new ButtonBuilder().setCustomId('storespike.edit').setLabel('Edit via interaction').setEmoji('✏️').setStyle(ButtonStyle.Secondary),
		new ButtonBuilder().setCustomId('storespike.remove').setLabel('Remove award.json').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
		new ButtonBuilder().setCustomId('storespike.create').setLabel('New award.json').setEmoji('➕').setStyle(ButtonStyle.Success),
	);
}

/// A new sample award. createdAt tells one award apart from another.
function newAward()
{
	return { schemaVersion: 1, id: null, type: 'scene', status: 'pending', edits: 0, createdAt: Date.now() };
}

/// One-line summary of an award, shown on the spike message
function summary(award, note)
{
	return `Status \`${award.status}\` · edits ${award.edits} · ${note}`;
}

/// The spike message's view in the given format, ready to pass to store.create/write/remove.
/// hasFile: whether the message will hold award.json (false only when removing it)
function spikeView(format, text, hasFile = true)
{
	if (format === FORMAT.EMBED)
	{
		return {
			embeds: [new EmbedBuilder().setColor(COLOR).setTitle('Store spike').setDescription(text)],
			components: [spikeButtons()],
		};
	}

	// v2 messages can't have content or embeds, so all the text goes in the container
	const container = new ContainerBuilder().setAccentColor(COLOR)
		.addTextDisplayComponents(t => t.setContent(`## Store spike\n${text}`));
	// The component must match the upload: leaving it in after a remove would point at a missing file
	if (hasFile)
		container.addFileComponents(new FileBuilder().setURL(`attachment://${store.FILE}`));
	container.addActionRowComponents(spikeButtons());
	// The flag goes on every send and edit, since it is what makes Discord accept v2 components
	return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

/// URLs of the award.json file components in a message (always empty in embed format)
function componentUrls(message)
{
	// Walk the raw JSON, because file components can be nested inside containers
	const walk = (component) => [component, ...(component.components ?? []).flatMap(walk)];
	return message.components.map(component => component.toJSON()).flatMap(walk)
		.filter(component => component.type === ComponentType.File)
		.map(component => component.file.url)
		// Compare the path only: signed URLs end in a query string
		.filter(url => new URL(url).pathname.endsWith(`/${store.FILE}`));
}

/// How many award.json files a message has in each place Discord can list them
function countAwards(message)
{
	return {
		attachments: message.attachments.filter(att => att.name === store.FILE).size,
		components: componentUrls(message).length,
	};
}

/// The counts as text, for the reports
function describeCounts(counts)
{
	return `${counts.attachments} in attachments, ${counts.components} in file components`;
}

/// True if the message has exactly one award.json, counted the way it was read.
/// v2 also needs exactly one file component, so a leftover or missing one fails the check.
function hasOne(message, viaStore)
{
	const counts = countAwards(message);
	const attachmentsOk = !viaStore || counts.attachments === 1;
	const componentsOk = formatOf(message) === FORMAT.EMBED || counts.components === 1;
	return attachmentsOk && componentsOk;
}

/// Read the award with store.read. If the store can't find the file, read it through the file component instead,
/// so the remaining checks can still run. Returns { award, viaStore }.
async function readAward(message)
{
	try
	{
		return { award: await store.read(message), viaStore: true };
	}
	catch (err)
	{
		// Only "no award.json in attachments" has a fallback; any other error is a real failure
		const [url] = componentUrls(message);
		if (err.code !== 'STORE_NO_DATA' || !url)
			throw err;
		const res = await fetch(url);
		if (!res.ok)
			throw new Error(`file component URL returned HTTP ${res.status}`);
		// Same rule as store.read: the real message id wins over the stored one
		return { award: { ...await res.json(), id: message.id }, viaStore: false };
	}
}

/// The verdict on a check. viaStore = false marks a pass that needed the file component fallback.
function verdict(ok, viaStore = true)
{
	if (!ok) return '❌ FAIL';
	return viaStore ? '✅ PASS' : '⚠️ PARTIAL (store.read could not find it; read from the file component)';
}

/// An error as text: the store's code if it has one, and the message
function describeError(err)
{
	return `\`${err.code ?? err.name}\` ${err.message}`;
}

/// /storespike: create, write once, check the swap and the old URL
async function execute(interaction)
{
	await interaction.deferReply(ephemeral);
	const format = interaction.options.getString('format', true);
	const lines = [`Format: **${format}**`];
	try
	{
		// Post the message with its first award.json
		const award = newAward();
		const message = await store.create(interaction.channel, award, spikeView(format, summary(award, 'created')));
		lines.push(`Created ${message.url}`);

		// [0] store.read depends on message.attachments, so report where the file really is.
		// Refetch first: the buttons and the pipeline see fetched messages, not the reply to the send.
		const created = await store.refresh(message);
		// Keep the first URL to try again after the swap
		const staleUrl = created.attachments.find(att => att.name === store.FILE)?.url ?? componentUrls(created)[0];
		const counts = countAwards(created);
		lines.push(`**[0] where award.json is:** ${describeCounts(counts)} → ${verdict(counts.attachments === 1)}`);

		// [1] Change the award and swap the file with one message.edit
		const { award: changed } = await readAward(created);
		changed.status = 'approved';
		changed.edits++;
		await store.write(created, changed, spikeView(format, summary(changed, 'written by message.edit')));

		// Read it back from a fresh copy, so this checks what Discord stored
		const fresh = await store.refresh(created);
		const { award: again, viaStore } = await readAward(fresh);
		const ok = hasOne(fresh, viaStore) && again.status === 'approved' && again.edits === changed.edits;
		lines.push(`**[1] message.edit swap:** ${describeCounts(countAwards(fresh))}, status \`${again.status}\` → ${verdict(ok, viaStore)}`);

		// [3] Informational: no verdict, since the store never reuses a saved URL
		const res = await fetch(staleUrl);
		lines.push(`**[3] old URL after the swap:** HTTP ${res.status} (informational: the store never reuses URLs)`);

		lines.push('', 'Next: press ✏️ for check [4], 🗑️ for [5] and ➕ for [6]. Then restart the bot and press 🔄 for [2].');
	}
	catch (err)
	{
		console.error('storespike failed', err);
		lines.push(`❌ **Spike failed:** ${describeError(err)}`);
	}
	await interaction.editReply({ content: lines.join('\n') });
}

/// 🔄 Read: from interaction.message (fresh), e.g. after a restart. Returns the report line.
async function readButton(interaction)
{
	const { award, viaStore } = await readAward(interaction.message);
	// The id always matches after a read, so check the stored fields and the file count instead
	const ok = hasOne(interaction.message, viaStore) && !!award.status && Number.isInteger(award.edits);
	return `**[2] read from interaction.message:** status \`${award.status}\`, edits ${award.edits} → ${verdict(ok, viaStore)}`;
}

/// ✏️ Edit via interaction: swap award.json with editReply instead of message.edit. Returns the report line.
async function editButton(interaction)
{
	const { award } = await readAward(interaction.message);
	award.edits++;
	// The same payload store.write sends, but through the interaction
	await interaction.editReply({ ...spikeView(formatOf(interaction.message), summary(award, 'written by interaction.editReply')),
								  attachments: [], files: [store.toFile(award)] });

	// Read it back from a fresh copy: one file, holding the new edit count
	const fresh = await store.refresh(interaction.message);
	const { award: again, viaStore } = await readAward(fresh);
	const ok = hasOne(fresh, viaStore) && again.edits === award.edits;
	return `**[4] interaction.editReply swap:** ${describeCounts(countAwards(fresh))}, edits ${again.edits} → ${verdict(ok, viaStore)}`;
}

/// 🗑️ Remove award.json: store.remove drops the file but keeps the message and its text. Returns the report line.
async function removeButton(interaction)
{
	const format = formatOf(interaction.message);
	await store.remove(interaction.message, spikeView(format, 'award.json removed', false));

	// The file must be gone from both places, with the message still showing its embed or container
	const fresh = await store.refresh(interaction.message);
	const counts = countAwards(fresh);
	const kept = format === FORMAT.V2 ? fresh.components.length > 0 : fresh.embeds.length === 1;
	const ok = counts.attachments === 0 && counts.components === 0 && kept;
	return `**[5] store.remove:** ${describeCounts(counts)}, message kept: ${kept} → ${verdict(ok)}`;
}

/// ➕ New award.json: store.write a new award onto the message, replacing any existing one. Returns the report line.
async function createButton(interaction)
{
	const award = newAward();
	await store.write(interaction.message, award, spikeView(formatOf(interaction.message), summary(award, 'new award.json')));

	// Matching createdAt proves this is the new file, not the one it replaced
	const fresh = await store.refresh(interaction.message);
	const { award: again, viaStore } = await readAward(fresh);
	const isNew = again.createdAt === award.createdAt;
	return `**[6] new award.json:** ${describeCounts(countAwards(fresh))}, fresh data: ${isNew} → ` +
		   verdict(hasOne(fresh, viaStore) && isNew, viaStore);
}

/// The check each button runs, keyed by customId
const CHECKS = {
	'storespike.read':		readButton,
	'storespike.edit':		editButton,
	'storespike.remove':	removeButton,
	'storespike.create':	createButton,
};

/// Run the pressed button's check and report the result privately
async function button(interaction)
{
	const check = CHECKS[interaction.customId];
	if (!check) return;

	// Acknowledge first: the downloads and refetches can take longer than Discord's 3 second limit
	await interaction.deferUpdate();
	let content;
	try
	{
		content = await check(interaction);
	}
	catch (err)
	{
		console.error(`${interaction.customId} failed`, err);
		content = `❌ **${interaction.customId} failed:** ${describeError(err)}`;
	}
	await interaction.followUp({ content, ...ephemeral });
}

/// The slash command definition
const data = new SlashCommandBuilder()
	.setName('storespike')
	.setDescription('DEV: test the award.json store against Discord')
	.addStringOption(o => o.setName('format').setDescription('How to draw the message that holds award.json').setRequired(true)
		.addChoices({ name: 'Standard embed', value: FORMAT.EMBED },
					{ name: 'Components v2', value: FORMAT.V2 }));

/// Builder role only, and only built in DEV
module.exports =
{
	data: data,
	whitelistRoles: [
		config.role.Builder
	],
	userPermissions: [ PermissionsBitField.Flags.SendMessages ],
	execute: execute,
	button: button,

	build: config.DEV
};
