///
/// Duel type definition (plan §4.1): how the pipeline reads, checks, scores and ends a duel. 1v1 only until D4b.
///
/// A duel has two channels. The initiative is in the mechanics channel, which is the award's source and where the
/// command is run; the roleplay is in its paired RP channel, which is saved as the source's `roleplay`.
///
/// Options in ctx.args:
///   message   a message in the duel to close, when it was picked from the message menu. Without it: the latest duel
///   startId   the id of the duel's initiative post, for a duel that was already closed (shadow mode)
///   winner    { user, char } of the winner, if that is already settled (shadow mode: the old flow's winner)
/// Kept in ctx.raw:
///   rpChannel, activeInit   from resolveSource
///   duel, rp, leftOut       what Avrae logged, the RP per player, and the combatants that aren't characters
///
const { ButtonStyle } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../../../config/${mod}_config.json`);
const { TYPE, TEXT, RP } = require('../../constants.js');
const { AwardError } = require('../../errors.js');
const { createParticipant } = require('../../record.js');
const { duelGoldCap } = require('../../rules/gold.js');
const { askWinner } = require('../../prompts.js');
const issues = require('../../issues.js');
const render = require('../../render.js');
const parse = require('./parse.js');
const { calculate, steps, poolShare } = require('./calc.js');
const ChanUtils = require('../../../channelUtils.js');
const LevelUtils = require('../../../levelUtils.js');
const MsgUtils = require('../../../messageUtils.js');
const Prompt = require('../../../promptUtils.js');

/// A scene break. The next /duel searches back to this one, so it can't find the same duel again (messageUtils.BreakRegex).
const BREAK = '``` ```';

// ── Helpers ─────────────────────────────────────────────────────────────

/// An error the players can fix themselves: they are told, and no debug report is sent. `details` is added to the text.
function refusal(code, details = [])
{
	return new AwardError(code, { cancel: true, userMessage: [TEXT.ERROR[code], ...details].join('\n') });
}

/// True if problems should become warnings for the DMs instead of stopping the run: nobody is there to fix them (auto),
/// or a moderator closes the duel anyway (force)
function lenient(ctx)
{
	return ctx.auto || ctx.force;
}

// ── Closing ─────────────────────────────────────────────────────────────

/// Only a duel's mechanics channel will do, and its initiative must have ended
async function resolveSource(ctx, channel)
{
	const pair = ChanUtils.getDuelChannelPair(channel);
	if (!pair)
		throw refusal('WRONG_CHANNEL');
	if (pair.RP === channel.id)
		throw refusal('DUEL_RP_CHANNEL');
	const rpChannel = channel.guild.channels.resolve(pair.RP);
	// The pair comes from the config, so this is ours to fix, not the players'
	if (!rpChannel)
		throw new AwardError('UNKNOWN', { cause: { error: 'Duel RP channel not found', channel: pair.RP } });

	// Avrae keeps the initiative pinned while it runs
	const activeInit = (await channel.messages.fetchPinned()).size > 0;
	if (activeInit && !lenient(ctx))
		throw refusal('DUEL_ACTIVE');
	ctx.raw = { rpChannel, activeInit };
}

/// Read the initiative log and the roleplay
async function gather(ctx)
{
	const [source] = ctx.sources;
	const { rpChannel } = ctx.raw;
	const { startId } = ctx.args;
	const message = ctx.args.message ?? (startId ? await source.channel.messages.fetch(startId) : null);

	const duel = await parse.getDuelData(source.channel, message);
	if (!duel)
		throw refusal('DUEL_NONE');
	const rp = await MsgUtils.getRoleplayData(rpChannel, message);
	if (!rp && !lenient(ctx))
		throw refusal('DUEL_NO_RP');

	Object.assign(ctx.raw, { duel, rp });
	Object.assign(source, { start: duel.startId, roleplay: rpChannel.id });
	ctx.award.meta.rounds = Number(duel.rounds);
	// Where the RP starts, for the link in sourceFields
	if (rp?.startId)
		ctx.award.meta.rpStart = rp.startId;
	return `${Object.keys(duel.characters).length} combatant(s), ${duel.rounds} round(s)`;
}

/// Combatants with a level on record are the characters. The rest are companions, summons and monsters.
async function identify(ctx)
{
	const { duel, rp } = ctx.raw;
	const { participants } = ctx.award;
	ctx.raw.leftOut = [];
	for (const c of Object.values(duel.characters))
	{
		// The player is unknown (0) if the character never had a turn; getLevelData then goes by name alone
		const data = await LevelUtils.getLevelData({ name: c.name, user: c.user });
		if (!data?.user || !data.level)
		{
			ctx.raw.leftOut.push(c.name);
			continue;
		}
		// A duel doesn't earn by days of RP, so they aren't counted
		const { posts = 0, length = 0 } = rp?.[data.user] ?? {};
		participants.push(createParticipant(TYPE.DUEL, {
			user: data.user, char: c.name, level: data.level, team: participants.length,
			hp: { cur: Number(c.hp), max: Number(c.hpMax) }, rp: { posts, length, days: 0 },
		}));
	}

	// Nobody can approve a duel the maths doesn't cover, so this stops even a forced or automatic close
	const players = new Set(participants.map(p => p.user));
	if (participants.length !== 2 || players.size !== 2)
		throw refusal('DUEL_PARTICIPANTS', [
			`**Characters**: ${participants.map(p => `${p.char} (${p.level}, <@${p.user}>)`).join(' / ') || 'None'}`,
			`**Not set up**: ${ctx.raw.leftOut.join(' / ') || 'None'}`,
			'*If your level is wrong or missing, you may need to run `!setup`.*',
		]);
}

/// Note what DMs should know, and refuse a duel with too little RP
function validate(ctx)
{
	const { award, raw } = ctx;
	if (raw.activeInit)
		issues.add(award, 'SOURCE.ACTIVE_INIT');
	if (raw.leftOut.length)
		issues.add(award, 'DUEL.INVALID_CHARS', { names: raw.leftOut });
	for (const { user, char, level } of award.participants)
		if (!duelGoldCap(level))
			issues.add(award, 'AWARD.NO_REWARD_TABLE', { user, char, level });

	// DEV has no minimums, so that a test duel needs no real RP
	const short = !config.FEATURES.RP_MINIMUM ? []
		: award.participants.filter(p => p.rp.length < RP.MIN.CHARS || p.rp.posts < RP.MIN.POSTS);
	if (short.length && !lenient(ctx))
		throw refusal('RP_INSUFFICIENT', short.map(p => `<@${p.user}>: ||*${p.rp.length} characters, ${p.rp.posts} post(s)*||`));
	for (const { user, char, rp } of short)
		issues.add(award, 'RP.INSUFFICIENT', { user, char, posts: rp.posts, length: rp.length });
}

/// The winner is whoever is still standing, unless it was settled before (args.winner). If both or neither are standing,
/// ask; with nobody to ask, a DM has to decide.
async function outcome(ctx)
{
	const { award } = ctx;
	const standing = award.participants.filter(p => p.hp.cur > 0);
	const known = ctx.args.winner;
	let winner = known ? award.participants.find(p => p.user === known.user && p.char === known.char)
		: standing.length === 1 ? standing[0] : null;
	if (!winner && (ctx.auto || !ctx.interaction))
	{
		issues.add(award, 'DUEL.OUTCOME_UNRESOLVED');
		return 'unresolved';
	}
	if (!winner)
	{
		const answer = await askWinner(ctx);
		winner = answer.p;
		issues.add(award, 'DUEL.INVALID_OUTCOME', { user: answer.user });
	}
	for (const p of award.participants)
		p.win = p === winner;
	// Winner first, in every view
	award.participants.sort((a, b) => b.win - a.win);
	return `${winner.char} won`;
}

///
/// After the award is posted: the transcript and a scene break in the mechanics channel, then the summary and the
/// button for the next duel in the RP channel (the pipeline has already put the summary in the mechanics channel).
/// Each part is tried even if another fails. The break matters most: without it the duel could be processed again.
///
async function closeSource(ctx, source)
{
	const { rpChannel, duel } = ctx.raw;
	const failed = [];
	const attempt = async (part, run) =>
	{
		try { await run(); }
		catch (err) { failed.push({ part, error: err?.message ?? String(err) }); }
	};

	await attempt('transcript', async () =>
	{
		const sent = [];
		for (const embed of parse.generateTranscriptFromData(duel) ?? [])
			sent.push(await source.channel.send({ embeds: [embed] }));
		if (!sent.length)
			return;
		// The DM post went out before the transcript existed. The pipeline's final save sends ctx.view, so adding the
		// link there needs no extra edit. Only the last page names the channels.
		for (const award of [ctx.award, ctx.preview])
			award.sources.find(s => s.channel === source.channel.id).transcript = sent[0].id;
		ctx.view.embeds = [render.dmPages(ctx.preview, definition.render).at(-1)];
	});
	await attempt('scene break', () => source.channel.send({ content: BREAK }));
	await attempt('summary', async () =>
	{
		for (const embed of render.playerPages(ctx.preview, definition.render))
			ctx.award.messages.player.push({ channel: rpChannel.id, id: (await rpChannel.send({ embeds: [embed] })).id });
	});
	// This message is the RP channel's own scene break. cmd_EndDuel starts the next duel from the button.
	await attempt('duel button', () => rpChannel.send({ content: BREAK, components: [Prompt.createButtonRow([
		{ style: ButtonStyle.Secondary, emoji: config.emoji.duel, label: 'Start New Duel', custom_id: 'duel.startDuel' },
	])] }));

	if (failed.length)
		throw new AwardError('UNKNOWN', { cause: { failed } });
}

// ── Views ───────────────────────────────────────────────────────────────

/// Links to the RP channel and the transcript. The view itself already lists the mechanics channel.
function sourceFields(award)
{
	const [source] = award.sources;
	const fields = [];
	if (source?.roleplay)
	{
		const start = award.meta.rpStart;
		fields.push({ name: 'Roleplay', value: `<#${source.roleplay}>${start ? ` · [Start](${render.link(source.roleplay, start)})` : ''}` });
	}
	if (source?.transcript)
		fields.push({ name: 'Transcript', value: `[Link](${render.link(source.channel, source.transcript)})` });
	return fields;
}

/// The definition. Named, because closeSource needs its own render hooks.
const definition = {
	type: TYPE.DUEL,
	command: 'duel',
	// Paired channels (§12) are for scenes and tables. A duel's RP channel comes from its own pair instead.
	sources: () => [],
	resolveSource, gather, identify, validate, outcome, calculate, steps, closeSource,
	// A Level 20 duelist just earns; nothing can be moved to another character (§16.3)
	reassignable: () => false,
	render: { sourceFields, poolShare },
};

module.exports = definition;
