///
/// /awardpreview (DEV only): show what the award embeds look like, using a made-up scene, duel or table.
/// Everything is shown only to you. Nothing is saved, charged or paid, and the database isn't used.
///
const { SlashCommandBuilder, MessageFlags, PermissionsBitField } = require('discord.js');
const { TYPE, MULT, SHARE, CLOSURE, SEVERITY, issueDef } = require('../../utilities/awards/constants.js');
const { createLedger } = require('../../utilities/awards/ledger.js');
const { hybrid } = require('../../utilities/awards/rules/mult.js');
const { unitCap } = require('../../utilities/awards/rules/caps.js');
const { expFromMult, multFromExp, duelParity } = require('../../utilities/awards/rules/exp.js');
const { duelGold } = require('../../utilities/awards/rules/gold.js');
const issues = require('../../utilities/awards/issues.js');
const record = require('../../utilities/awards/record.js');
const time = require('../../utilities/awards/time.js');
const render = require('../../utilities/awards/render.js');

const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const ephemeral = { flags: MessageFlags.Ephemeral };

/// Exp Aria (level 10) has already earned today in each sample, so that her award goes past the daily cap
const ARIA_USED = { scene: 3000, duel: 600, table: 500 };

/// A ledger that remembers nothing, so samples never reach Mongo. It only knows about an award Aria got earlier on the
/// day the sample was closed (`now`).
function sampleLedger(type, now)
{
	const earlier = { awardId: 'earlier', pid: 'Aria', ledger: type, appliedMult: multFromExp(type, 10, ARIA_USED[type]) };
	return createLedger({ store: {
		// A new copy each time, because the ledger edits the records it is given
		forUser: async (user) => [{ user, char: 'Aria', rev: 1, days: { [time.dayKey(now)]: { awards: [{ ...earlier }] } } }],
		put: async () => true,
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

/// Duel sizes to choose from: the number of characters on each team. The first team always wins.
const MATCHUPS = ['1 v 1', '2 v 1', '2 v 2', '3 v 2', '1 v 1 v 1 v 1', '2 v 2 v 2'];

/// Who fills the winning team and the others, in order. Long enough for every matchup above.
const WINNERS = [
	{ char: 'Aria', level: 10, hp: { cur: 23, max: 78 } },
	{ char: 'Bram', level: 5, hp: { cur: 31, max: 44 } },
	{ char: 'Cleo', level: 8, hp: { cur: 12, max: 59 } },
];
const LOSERS = [
	{ char: 'Doran', level: 12, hp: { cur: 0, max: 95 } },
	{ char: 'Edric', level: 8, hp: { cur: 0, max: 48 } },
	{ char: 'Fenna', level: 6, hp: { cur: 0, max: 39 } },
	{ char: 'Garrick', level: 7, hp: { cur: 0, max: 57 } },
];

///
/// Exp for a sample duel, per character. A 1v1 uses the real rule. Larger duels have no rule here yet (stage D4b), so
/// this is the false start's: the losers' caps make up the pool, each side gets a share of it (75%, 25%, or 50% for a
/// winner who was knocked out), split by level and held to the character's own cap. Its special case for losers who
/// knock out stronger winners is left out, because no sample here reaches it.
///
function sampleDuelExp(chars)
{
	if (chars.length === 2)
	{
		const { winner, loser } = duelParity(chars[0].level, chars[1].level);
		return [winner.xp, loser.xp];
	}
	const total = (win) => chars.filter(c => c.win === win).reduce((sum, c) => sum + unitCap(TYPE.DUEL, c.level), 0);
	return chars.map(({ level, win, partial }) =>
	{
		const cap = unitCap(TYPE.DUEL, level);
		const share = partial ? SHARE.PARTIAL : win ? SHARE.VICTOR : SHARE.DEFEAT;
		return Math.min(cap, Math.round(total(false) * share * cap / total(win)));
	});
}

/// Duel: the first team beats everyone else. In a team of winners the last one was knocked out, so the losers have
/// someone to list under "Defeated" too.
function fillDuel(award, user, matchup = MATCHUPS[0])
{
	const queue = { win: [...WINNERS], loss: [...LOSERS] };
	const chars = matchup.split(' v ').flatMap((size, team) =>
		(team === 0 ? queue.win : queue.loss).splice(0, Number(size)).map((c, i) =>
		{
			const partial = team === 0 && i > 0 && i === Number(size) - 1;
			return { ...c, team, win: team === 0, partial, hp: partial ? { ...c.hp, cur: 0 } : c.hp };
		}));
	const xp = sampleDuelExp(chars);
	const gold = duelGold(chars.map(c => ({ ...c, hpCur: c.hp.cur })));
	chars.forEach((c, i) =>
	{
		const p = record.createParticipant(award.type, { ...c, user, mult: multFromExp(award.type, c.level, xp[i]) });
		p.reward.xp.calc = xp[i];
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

/// The `problems` choices: every issue, or only one severity
const PROBLEMS = [
	{ name: 'Everything', value: 'all' },
	{ name: 'Notes', value: SEVERITY.INFO },
	{ name: 'Warnings', value: SEVERITY.WARN },
	{ name: 'Blocking errors (duels only)', value: SEVERITY.BLOCK },
];

///
/// Made-up data for every issue in the catalog, except the ones issues.refresh works out itself (daily cap, NPC and
/// Level 20 choices). Each gets the award and who(n): the { user, char } of the nth character, starting over when
/// there are fewer, so that character-specific issues are spread out.
///
const PROBLEM_DATA = {
	'CLOSE.AUTO': () => ({}),
	'CLOSE.UNINVOLVED': (award, who) => ({ user: who(0).user }),
	'CLOSE.FORCED': () => ({}),
	'SOURCE.PAIR_MISSING': (award) => ({ channel: award.sources[0].channel }),
	'SOURCE.SPLIT': () => ({ count: 2 }),
	'SOURCE.TRUNCATED': (award) => ({ channel: award.sources[0].channel }),
	'SOURCE.LONG_SPAN': () => ({ days: 45 }),
	'SOURCE.ACTIVE_INIT': () => ({}),
	'PART.UNKNOWN_USER': () => ({ name: 'Mysterious Stranger' }),
	'PART.NO_LEVEL': (award, who) => who(2),
	'PART.LOW_MATCH': (award, who) => ({ ...who(0), name: 'Ari of the Vale' }),
	'PART.SOLO': (award, who) => ({ user: who(0).user }),
	'PART.MULTI_CHAR': (award, who) => ({ user: who(0).user, chars: [who(0).char, who(1).char] }),
	'PART.NO_VSHEET': (award, who) => who(1),
	'RP.INSUFFICIENT': (award, who) => ({ ...who(5), posts: 1, length: 120 }),
	'AWARD.AUTO_RPP': (award, who) => who(4),
	'AWARD.PLAYER_ASSIGNED': (award, who) => ({ ...who(3), to: 'Cleo' }),
	'AWARD.NO_REWARD_TABLE': (award, who) => ({ ...who(0), level: award.participants[0].level }),
	'DUEL.OUTCOME_UNRESOLVED': () => ({}),
	'DUEL.INVALID_OUTCOME': (award, who) => ({ user: who(0).user }),
	'DUEL.INVALID_CHARS': () => ({ names: ['Wolf', 'Spiritual Weapon'] }),
	'CHAN.OWNED': () => ({}),
	'LEDGER.WINDOW': () => ({ dayKey: '2026-01-01' }),
};

/// Replace the sample's issues with the chosen ones that can appear on its type. They show the wording and layout;
/// some of them couldn't happen together in a real award.
function fillProblems(award, problems)
{
	award.issues = [];
	const who = (n) =>
	{
		const { user, char } = award.participants[n % award.participants.length];
		return { user, char };
	};
	for (const [code, makeData] of Object.entries(PROBLEM_DATA))
	{
		const { severity, types } = issueDef(code);
		if (types.includes(award.type) && (problems === 'all' || problems === severity))
			issues.add(award, code, makeData(award, who));
	}
	// Two issues also change the rest of the embed. An automatic close has its own title and footer:
	if (award.issues.some(i => i.code === 'CLOSE.AUTO'))
		award.closure.mode = CLOSURE.ARCHIVE;
	// …and without an outcome nobody has won or earned anything yet
	if (award.issues.some(i => i.code === 'DUEL.OUTCOME_UNRESOLVED'))
		for (const p of award.participants)
		{
			p.win = null;
			p.mult = p.reward.xp.calc = p.reward.gp.calc = 0;
		}
}

///
/// Build the sample and render it three ways: [{ label, embeds }].
///   channelId  where the sample says it took place
///   startId    the message it started at, if any
///   matchup    duels only: one of MATCHUPS (default 1 v 1)
///   problems   a PROBLEMS value: show those issues instead of the usual ones, and only the DM message, because
///              players don't see them
///
async function buildViews(type, user, channelId, { startId = null, matchup, problems } = {})
{
	const now = Date.now();
	const award = record.createAward({ type, loggedAt: now, closure: { mode: 'command', by: user, at: now, involved: true } });
	award.sources = [{ channel: channelId, start: startId }];
	({ [TYPE.SCENE]: fillScene, [TYPE.DUEL]: fillDuel, [TYPE.TABLE]: fillTable })[type](award, user, matchup);
	if (problems)
		fillProblems(award, problems);
	award.comments.push({ user, text: 'Example DM note', at: now });

	// Waiting for approval: caps are projected, as in the real pipeline
	const ledger = sampleLedger(type, now);
	const { award: pending } = await ledger.preview(award);
	issues.refresh(pending);
	const dmView = { label: 'DM approval message', embeds: render.dmPages(pending) };
	if (problems)
		return [dmView];

	// The same award after a DM approves it
	const approved = { ...record.clone(award), id: 'sample' };
	await ledger.apply(approved);
	approved.status = 'approved';
	approved.history.push({ action: 'approve', user, at: now });

	return [
		dmView,
		{ label: 'Player summary, posted in their channel while they wait', embeds: render.playerPages(pending) },
		{ label: 'XP log post, after approval', embeds: render.logPosts(approved).flatMap(post => post.embeds) },
	];
}

const data = new SlashCommandBuilder()
	.setName('awardpreview')
	.setDescription('DEV: show example award embeds (DM, player and XP log)')
	.addStringOption(o => o.setName('type').setDescription('What kind of session (default scene)')
		.addChoices(...Object.values(TYPE).map(type => ({ name: type, value: type }))))
	.addStringOption(o => o.setName('matchup').setDescription('Duels: how many characters on each team (default 1 v 1)')
		.addChoices(...MATCHUPS.map(matchup => ({ name: matchup, value: matchup }))))
	.addStringOption(o => o.setName('problems').setDescription('Show sample notes, warnings or errors in the DM message')
		.addChoices(...PROBLEMS));

async function execute(interaction)
{
	await interaction.deferReply(ephemeral);
	const matchup = interaction.options.getString('matchup') ?? undefined;
	const problems = interaction.options.getString('problems') ?? undefined;
	// Only duels have a matchup or blocking errors, so picking either is enough to ask for a duel
	const type = interaction.options.getString('type') ?? (matchup || problems === SEVERITY.BLOCK ? TYPE.DUEL : TYPE.SCENE);
	const views = await buildViews(type, interaction.user.id, interaction.channelId,
								   { startId: interaction.channel?.lastMessageId, matchup, problems });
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
	buildViews, MATCHUPS,		// For test/awards/preview.test.js

	build: config.DEV
};
