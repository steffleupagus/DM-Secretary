/// Player confirmation: every participant confirms the summary (or any one cancels) before it goes to the DMs.
/// Staff can answer for everyone. With no answer the summary is confirmed automatically when time runs out.
/// Skipped for auto-close (adapter.confirmRequired returns false) and for headless runs.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const mod = process.env.mod || '';
const config = require(`../../config/${mod}_config.json`);
const Render = require('./render.js');
const { AwardCancelled, uiId, isStaff } = require('./ui.js');

const CONFIRM_TIME = 60 * 1000;
const CANCEL_TEXT = `Cancelled. If your level or character is wrong:\n- Go to <#${config.chan.xpSpam}> and run \`!xp\` (or \`!setup\`)\n- Come back and run the command again.`;

function buttons(counts) {
	const { tu: yes, td: no } = config.emoji;
	const label = (text, n) => n ? `${text} x ${n}` : text;
	return [new ActionRowBuilder().addComponents(
		new ButtonBuilder().setCustomId(uiId('yes')).setEmoji(yes).setLabel(label('Approve', counts.yes)).setStyle(ButtonStyle.Success),
		new ButtonBuilder().setCustomId(uiId('no')).setEmoji(no).setLabel('Cancel').setStyle(ButtonStyle.Danger),
	)];
}

/// Ask the players to confirm. Returns true, or throws AwardCancelled.
async function confirmPlayers(session, ctx, adapter) {
	const required = adapter.confirmRequired ? adapter.confirmRequired(session) : !session.auto;
	if (!required || !ctx.ui.interactive) return true;

	const interaction = ctx.ui.interaction;
	const players = [...new Set(session.participants.filter(p => p.kind !== 'skip').map(p => p.user))];
	// An ephemeral reply is only visible to whoever ran the command
	const users = ctx.ephemeral ? [ctx.ui.user] : players;
	const embeds = Render.playerEmbeds(session, adapter, { pending: false });
	const { tu: yes, td: no } = config.emoji;
	embeds[0].setDescription(`Review the information below.\n\`${yes} Approve\` if it looks correct.\n\`${no} Cancel\` if anything looks wrong.\n-# Confirms automatically in ${CONFIRM_TIME / 1000} seconds.`);

	const counts = { yes: 0 };
	const message = await interaction.editReply({ content: Render.pings(users), embeds, components: buttons(counts) });

	const result = await new Promise((resolve) => {
		const confirmed = new Set();
		const collector = message.createMessageComponentCollector({ time: CONFIRM_TIME });
		collector.on('collect', async (i) => {
			const staff = isStaff(i.member);
			if (!users.includes(i.user.id) && !staff) {
				await i.reply({ content: 'This confirmation is not for you.', ephemeral: true }).catch(() => {});
				return;
			}
			const answer = i.customId === uiId('no') ? 'no' : 'yes';
			if (answer === 'no') { await i.deferUpdate().catch(() => {}); collector.stop('cancelled'); return resolve({ ok: false, by: i.user.id }); }
			if (!confirmed.has(i.user.id)) { confirmed.add(i.user.id); counts.yes += 1; }
			await i.update({ components: buttons(counts) }).catch(() => {});
			if (staff || users.every(u => confirmed.has(u))) { collector.stop('confirmed'); resolve({ ok: true, by: i.user.id }); }
		});
		collector.on('end', (_, reason) => { if (reason === 'time') resolve({ ok: true, by: null, timeout: true }); });
	});

	await interaction.editReply({ content: '', components: [] }).catch(() => {});
	if (!result.ok) throw new AwardCancelled(CANCEL_TEXT, { by: result.by });
	return true;
}

module.exports = {
	CONFIRM_TIME,
	confirmPlayers,
};
