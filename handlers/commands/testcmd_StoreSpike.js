///
/// THROWAWAY (stage 1a spike): /storespike, DEV only. Delete before merging; paste its results into the PR.
///
/// Checks utilities/awards/store.js against real Discord:
///   /storespike          posts a spike message with award.json, then one store.write on it:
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
const { SlashCommandBuilder,
		ActionRowBuilder,
		AttachmentBuilder,
		ButtonBuilder,
		ButtonStyle,
		MessageFlags,
		PermissionsBitField } = require('discord.js');
const store = require('../../utilities/awards/store.js');

const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const ephemeral = { flags: MessageFlags.Ephemeral };

/// Buttons on the spike message
function spikeButtons()
{
	return [new ActionRowBuilder().addComponents(
		new ButtonBuilder().setCustomId('storespike.read').setLabel('Read').setEmoji('🔄').setStyle(ButtonStyle.Primary),
		new ButtonBuilder().setCustomId('storespike.edit').setLabel('Edit via interaction').setEmoji('✏️').setStyle(ButtonStyle.Secondary),
		new ButtonBuilder().setCustomId('storespike.remove').setLabel('Remove award.json').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
		new ButtonBuilder().setCustomId('storespike.create').setLabel('New award.json').setEmoji('➕').setStyle(ButtonStyle.Success),
	)];
}

/// What the spike message shows: a summary of the award it holds
function spikeView(award, note)
{
	return {
		content: `**Store spike** · status \`${award.status}\` · edits ${award.edits} · ${note}`,
		components: spikeButtons(),
	};
}

/// Number of award.json attachments on a message
function awardCount(message)
{
	return message.attachments.filter(att => att.name === store.FILE).size;
}

function pass(ok)
{
	return ok ? '✅ PASS' : '❌ FAIL';
}

/// /storespike: create, write once, check the swap and the old URL
async function execute(interaction)
{
	await interaction.deferReply(ephemeral);
	const lines = [];
	try
	{
		const award = { schemaVersion: 1, id: null, type: 'scene', status: 'pending', edits: 0, createdAt: Date.now() };
		const message = await store.create(interaction.channel, award, spikeView(award, 'created'));
		const staleUrl = message.attachments.find(att => att.name === store.FILE)?.url;
		lines.push(`Created ${message.url} with ${awardCount(message)} award.json`);

		const read1 = await store.read(message);
		read1.status = 'approved';
		read1.edits++;
		await store.write(message, read1, spikeView(read1, 'written by message.edit'));

		const fresh = await store.refresh(message);
		const read2 = await store.read(fresh);
		const count = awardCount(fresh);
		lines.push(`**[1] message.edit swap:** ${count} award.json, status \`${read2.status}\`, ` +
				   `id matches: ${read2.id === message.id} → ${pass(count === 1 && read2.status === 'approved')}`);

		const res = await fetch(staleUrl);
		lines.push(`**[3] old URL after the swap:** HTTP ${res.status} (informational: the store never reuses URLs)`);

		lines.push('', 'Next: press ✏️ for check [4]. Then restart the bot and press 🔄 for check [2].');
	}
	catch (err)
	{
		console.error('storespike failed', err);
		lines.push(`❌ **Spike failed:** \`${err.code ?? err.name}\` ${err.message}`);
	}
	await interaction.editReply({ content: lines.join('\n') });
}

/// 🔄 Read: from interaction.message (fresh), e.g. after a restart
async function readButton(interaction)
{
	try
	{
		const award = await store.read(interaction.message);
		const ok = award.id === interaction.message.id;
		await interaction.reply({ content: `**[2] read from interaction.message:** status \`${award.status}\`, ` +
										   `edits ${award.edits}, id matches: ${ok} → ${pass(ok)}`, ...ephemeral });
	}
	catch (err)
	{
		console.error('storespike read failed', err);
		await interaction.reply({ content: `❌ **[2] read failed:** \`${err.code ?? err.name}\` ${err.message}`, ...ephemeral });
	}
}

/// ✏️ Edit via interaction: swap award.json with deferUpdate + editReply instead of message.edit
async function editButton(interaction)
{
	await interaction.deferUpdate();
	try
	{
		const award = await store.read(interaction.message);
		award.edits++;
		const file = new AttachmentBuilder(Buffer.from(JSON.stringify(award, null, 2)), { name: store.FILE });
		await interaction.editReply({ ...spikeView(award, 'written by interaction.editReply'), attachments: [], files: [file] });

		const fresh = await store.refresh(interaction.message);
		const again = await store.read(fresh);
		const count = awardCount(fresh);
		await interaction.followUp({ content: `**[4] interaction.editReply swap:** ${count} award.json, edits ${again.edits} ` +
											  `→ ${pass(count === 1 && again.edits === award.edits)}`, ...ephemeral });
	}
	catch (err)
	{
		console.error('storespike edit failed', err);
		await interaction.followUp({ content: `❌ **[4] edit failed:** \`${err.code ?? err.name}\` ${err.message}`, ...ephemeral });
	}
}

/// 🗑️ Remove award.json: store.remove drops the attachment but keeps the message and its text
async function removeButton(interaction)
{
	await interaction.deferUpdate();
	try
	{
		await store.remove(interaction.message, { content: `${interaction.message.content} · award.json removed` });
		const fresh = await store.refresh(interaction.message);
		const count = awardCount(fresh);
		await interaction.followUp({ content: `**[5] store.remove:** ${count} award.json left, hasAward: ${store.hasAward(fresh)}, ` +
											  `message kept → ${pass(count === 0 && !!fresh.content)}`, ...ephemeral });
	}
	catch (err)
	{
		console.error('storespike remove failed', err);
		await interaction.followUp({ content: `❌ **[5] remove failed:** \`${err.code ?? err.name}\` ${err.message}`, ...ephemeral });
	}
}

/// ➕ New award.json: store.write a brand-new award onto the message (replacing any existing one)
async function createButton(interaction)
{
	await interaction.deferUpdate();
	try
	{
		const award = { schemaVersion: 1, id: null, type: 'scene', status: 'pending', edits: 0, createdAt: Date.now() };
		await store.write(interaction.message, award, spikeView(award, 'new award.json'));
		const fresh = await store.refresh(interaction.message);
		const again = await store.read(fresh);
		const count = awardCount(fresh);
		const ok = count === 1 && again.createdAt === award.createdAt && again.id === fresh.id;
		await interaction.followUp({ content: `**[6] new award.json:** ${count} award.json, status \`${again.status}\`, ` +
											  `fresh data: ${again.createdAt === award.createdAt} → ${pass(ok)}`, ...ephemeral });
	}
	catch (err)
	{
		console.error('storespike create failed', err);
		await interaction.followUp({ content: `❌ **[6] create failed:** \`${err.code ?? err.name}\` ${err.message}`, ...ephemeral });
	}
}

async function button(interaction)
{
	switch (interaction.customId)
	{
		case 'storespike.read':		return readButton(interaction);
		case 'storespike.edit':		return editButton(interaction);
		case 'storespike.remove':	return removeButton(interaction);
		case 'storespike.create':	return createButton(interaction);
	}
}

const data = new SlashCommandBuilder()
	.setName('storespike')
	.setDescription('DEV: test the award.json store against Discord (stage 1a spike)');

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
