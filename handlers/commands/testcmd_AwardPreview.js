///
/// /awardpreview (DEV only): show what the award embeds look like, using a made-up scene, duel or table.
/// Everything is shown only to you. Nothing is saved, charged or paid, and the database isn't used.
///
const { SlashCommandBuilder, MessageFlags, PermissionsBitField } = require('discord.js');
const { TYPE, MULT } = require('../../utilities/awards/constants.js');
const { createLedger } = require('../../utilities/awards/ledger.js');
const { hybrid } = require('../../utilities/awards/rules/mult.js');
const { expFromMult, duelParity } = require('../../utilities/awards/rules/exp.js');
const { duelGold } = require('../../utilities/awards/rules/gold.js');
const issues = require('../../utilities/awards/issues.js');
const record = require('../../utilities/awards/record.js');
const render = require('../../utilities/awards/render.js');

const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const ephemeral = { flags: MessageFlags.Ephemeral };

/// Exp Aria (level 10) has already earned today in each sample, so that her award goes past the daily cap
const ARIA_USED = { scene: 3000, duel: 600, table: 500 };

/// A ledger that remembers nothing, so samples never reach Mongo. Aria's earlier exp comes in the way the old
/// dailyExp records do.
function sampleLedger()
{
	return createLedger({ store: {
		forUser: async () => [],
		put: async () => true,
		legacyExp: async (user, char, type) => char === 'Aria' ? ARIA_USED[type] : 0,
	} });
}

/// Add a character who earned from RP length and days, as scenes and tables do
function addRoleplayer(award, entry)
{
	const p = record.createParticipant(award.type, entry);
	p.mult = hybrid(p.rp.length, p.rp.days, MULT[award.type.toUpperCase()]);
	p.reward.xp.calc = expFromMult(award.type, p.level, p.mult);
	award.participants.push(p);
	return p;
}

/// Scene: one of everything an entry can show
function fillScene(award, user)
{
	// Goes past her cap, and was matched from a different name
	addRoleplayer(award, { user, char: 'Aria', aliases: ['Ari of the Vale'], level: 10, rp: { length: 9000, posts: 7, days: 1 } });
	issues.add(award, 'PART.LOW_MATCH', { user, char: 'Aria', name: 'Ari of the Vale' });
	// A DM raised his mult by hand
	const bram = addRoleplayer(award, { user, char: 'Bram', level: 5, rp: { length: 3000, posts: 4, days: 1 } });
	bram.multOverride = 1;
	bram.reward.xp.calc = expFromMult(award.type, bram.level, bram.multOverride);
	// Two NPCs: one waiting for a choice, one already assigned to another character
	addRoleplayer(award, { user, char: 'Innkeeper', level: 0, npc: true, rp: { length: 4000, posts: 3, days: 1 } });
	const guard = addRoleplayer(award, { user, char: 'Gate Guard', level: 0, npc: true, rp: { length: 5000, posts: 4, days: 1 } });
	guard.reassign = { to: 'Cleo', toLevel: 8, mult: guard.mult };
	guard.reward.xp.calc = expFromMult(award.type, 8, guard.mult);
	// A Level 20 waiting for a choice, and someone who wrote too little
	addRoleplayer(award, { user, char: 'Vex', level: 20, rp: { length: 12000, posts: 9, days: 2 } });
	addRoleplayer(award, { user, char: 'Wren', level: 4, rp: { length: 120, posts: 1, days: 1 } });
	issues.add(award, 'RP.INSUFFICIENT', { user, char: 'Wren', posts: 1, length: 120 });
	// A general warning, shown at the top
	issues.add(award, 'PART.UNKNOWN_USER', { name: 'Mysterious Stranger' });
}

/// Duel: Aria (10) beats Doran (12), with exp and gold from the real rules
function fillDuel(award, user)
{
	const sides = [{ char: 'Aria', level: 10, win: true, hpCur: 23 }, { char: 'Doran', level: 12, win: false, hpCur: 0 }];
	const xp = duelParity(10, 12);
	const gold = duelGold(sides.map(s => ({ ...s, partial: false })));
	sides.forEach(({ char, level, win }, i) =>
	{
		const side = win ? xp.winner : xp.loser;
		const p = record.createParticipant(award.type, { user, char, level, win, mult: side.mult });
		p.reward.xp.calc = side.xp;
		p.reward.gp.calc = gold[i].gp;
		award.participants.push(p);
	});
}

/// Table: gold and loot are invented, because their real values aren't decided yet (§16.11)
function fillTable(award, user)
{
	for (const [char, level, length, gp, lp] of [['Aria', 10, 8000, 50, 6], ['Bram', 5, 5000, 20, 3]])
	{
		const p = addRoleplayer(award, { user, char, level, rp: { length, posts: 6, days: 1 } });
		p.reward.gp.calc = gp;
		p.reward.lp.calc = lp;
	}
}

///
/// Build the sample and render it three ways: [{ label, embeds }].
///   channelId, startId  where the sample says it took place (startId may be null)
///
async function buildViews(type, user, channelId, startId = null)
{
	const now = Date.now();
	const award = record.createAward({ type, loggedAt: now, closure: { mode: 'command', by: user, at: now, involved: true } });
	award.sources = [{ channel: channelId, start: startId }];
	({ [TYPE.SCENE]: fillScene, [TYPE.DUEL]: fillDuel, [TYPE.TABLE]: fillTable })[type](award, user);
	award.comments.push({ user, text: 'Example DM note', at: now });

	// Waiting for approval: caps are projected, as in the real pipeline
	const ledger = sampleLedger();
	const { award: pending } = await ledger.preview(award);
	issues.refresh(pending);
	// The same award after a DM approves it
	const approved = { ...record.clone(award), id: 'sample' };
	await ledger.apply(approved);
	approved.status = 'approved';
	approved.history.push({ action: 'approve', user, at: now });

	return [
		{ label: 'DM approval message', embeds: render.dmPages(pending) },
		{ label: 'Player summary, posted in their channel while they wait', embeds: render.playerPages(pending) },
		{ label: 'XP log post, after approval', embeds: render.logPosts(approved).flatMap(post => post.embeds) },
	];
}

const data = new SlashCommandBuilder()
	.setName('awardpreview')
	.setDescription('DEV: show example award embeds (DM, player and XP log)')
	.addStringOption(o => o.setName('type').setDescription('What kind of session (default scene)')
		.addChoices(...Object.values(TYPE).map(type => ({ name: type, value: type }))));

async function execute(interaction)
{
	await interaction.deferReply(ephemeral);
	const type = interaction.options.getString('type') ?? TYPE.SCENE;
	const views = await buildViews(type, interaction.user.id, interaction.channelId, interaction.channel?.lastMessageId);
	await interaction.editReply({ content: `Example **${type}** award. Nothing was saved or paid.` });
	// One message per embed page, as the real views are posted
	for (const { label, embeds } of views)
		for (const [i, embed] of embeds.entries())
			await interaction.followUp({ content: i ? undefined : `**${label}**`, embeds: [embed], ...ephemeral });
}

module.exports =
{
	data: data,
	whitelistRoles: [ config.role.Builder ],
	userPermissions: [ PermissionsBitField.Flags.SendMessages ],
	execute: execute,
	buildViews,		// For test/awards/preview.test.js

	build: config.DEV
};
