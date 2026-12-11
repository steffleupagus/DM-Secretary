/// Duel adapter: Avrae initiative + RP channel → participants, teams, outcome and rewards.
/// Gathering and validation moved from the Committed refactor's funcsDuel.js (_verifyChannel, _fetchLevelData,
/// _collateData, _verifyParticipation, _promptWinners, transcript); rewards come from rules/duel.js.
///
/// Session shape for duels:
///   participants[].extra = { hpCur, hpMax, xpCap, team, win }   (team = index in typeData.teams; win = 1, 0 or null)
///   typeData = { rounds, startDate, matchup, teams: [[userIds]], outcome: { victors: [team], defeats: [team] } | null }
///   urls.source = the initiative summary that opened the duel

const { ButtonStyle, EmbedBuilder, MessageFlags } = require('discord.js');
const mod = process.env.mod || '';
const config = require(`../../../../config/${mod}_config.json`);
const ChanUtils = require('../../../channelUtils.js');
const MsgUtils = require('../../../messageUtils.js');
const LevelUtils = require('../../../levelUtils.js');
const Prompt = require('../../../promptUtils.js');
const Embed = require('../../../EmbedPaginator.js');
const Warnings = require('../../warnings.js');
const Render = require('../../render.js');
const { AwardCancelled, uiId, isStaff } = require('../../ui.js');
const { getDuelExpCap, precise } = require('../../rules/exp.js');
const { calculateDuel, SHARE } = require('../../rules/duel.js');
const Parse = require('./parse.js');
const Teams = require('./teams.js');
const { autoDetectOutcome, applyOutcome } = require('./outcome.js');

const MIN_CHARS = config.DEV ? 0 : 750;
const MIN_POSTS = config.DEV ? 0 : 3;
const SCENE_BREAK = "``` ```";
const CONTACT = `*If you need help, contact a <@&${config.role.Helper}>.*`;

const ERROR = {
	WRONG_CHANNEL:	`Cannot process duels in this channel.`,
	NO_RP_CHAN:		(chan) => `**No roleplay found**\n*No roleplay channel found. (<#${chan}>)*\n${CONTACT}`,
	NO_MECH_CHAN:	(chan) => `**No duel found**\n*No mechanics thread found. (<#${chan}>)*\n${CONTACT}`,
	IN_RP_CHAN:		(chan) => `**No duel found**\n*Run this command in the mechanics thread (<#${chan}>)*`,
	ACTIVE_DUEL:	`**Duel active**\nEnd the duel with \`!i end\` and run this command again.\n${CONTACT}`,
	NO_DUEL_DATA:	`**No duel found**\nThe most recent duel may have already been processed.\n${CONTACT}`,
	NO_RP_DATA:		`**No roleplay found**\nThere is no RP for the current duel.\n${CONTACT}`,
	PARTICIPATE:	`Could not confirm enough participation to process this duel.\n*If your level is incorrect or your character is missing, you may need to run \`!setup\` in <#${config.chan.xpSpam}>*\n${CONTACT}`,
	NO_OUTCOME:		`Could not determine the duel outcome. Select the winner(s), or Cancel.`,
	SELECT_WIN:		`Select the winner(s), or Cancel.`,
	CANCELLED:		`Command cancelled.\n${CONTACT}`,
	ABORTED:		`Duel aborted.`,
};

/*=====================*\
|*  SESSION ⇄ DUELDATA  *|
\*=====================*/

/// Why two shapes: the moved Committed code (teams.js, outcome.js) works on its own `duelData`
/// ({ chars, players, teams, errors }), while what gets stored is the shared session shape. Rather than
/// rewrite that code, these two functions convert between them; resolve and the DM edits call
/// toDuelData → run the Committed logic → fromDuelData.
/// Rebuild the Committed duelData shape from the session (chars, players, teams, errors)
function toDuelData(session) {
	const chars = session.participants.filter(p => p.kind !== 'skip').map(p => ({
		char: p.char, user: p.user, level: p.level ?? 0,
		xpCap: p.extra?.xpCap ?? getDuelExpCap(p.level ?? 0),
		hpCur: p.extra?.hpCur ?? 0, hpMax: p.extra?.hpMax ?? 0,
		...(p.extra?.win != null ? { win: p.extra.win } : {}),
	}));
	const players = [...new Set(chars.map(c => c.user))].map(user => ({
		user, chars: chars.filter(c => c.user === user).map(c => c.char),
		rp: session.participants.find(p => p.user === user)?.rp ?? { posts: 0, length: 0 },
	}));
	// Carry the manual-grouping flag over, so an outcome-only edit doesn't drop that warning
	const errors = Warnings.has(session, 'MANUAL_GROUP') ? { MANUAL_GROUP: true } : {};
	const duelData = { chars, players, errors, rounds: session.typeData.rounds,
					   teams: session.typeData.teams?.length ? session.typeData.teams.map(t => [...t]) : null };
	if (duelData.teams) {
		Teams.aggregateTeams(duelData);
		// Restore each team's victory from the characters
		duelData.teams.forEach(t => t.win = chars.filter(c => t.users.includes(c.user)).every(c => c.win === 1));
	}
	return duelData;
}

/// Write teams, outcome and win flags back to the session, and turn duel flags into warnings
function fromDuelData(session, duelData) {
	for (const p of session.participants) {
		const c = duelData.chars.find(x => x.char === p.char && x.user === p.user);
		if (!c) continue;
		p.extra = { ...p.extra, team: c.team ?? null, win: c.win ?? null };
	}
	if (duelData.teams) {
		session.typeData.teams = duelData.teams.map(t => t.users);
		session.typeData.matchup = Teams.matchup(duelData);
	}
	if (duelData.outcome) session.typeData.outcome = duelData.outcome;
	if (duelData.errors?.USER_GROUP) Warnings.add(session, 'USER_GROUP');
	if (duelData.errors?.MANUAL_GROUP) Warnings.add(session, 'MANUAL_GROUP');
	else Warnings.clear(session, 'MANUAL_GROUP');
	return session;
}

/*==========*\
|*  STAGES  *|
\*==========*/

/// Before the stages (pipeline locks what this returns).
/// Verify the channel is a duel mechanics channel and find its RP channel
async function channels(session, ctx) {
	const channel = ctx.channel;
	const pair = ChanUtils.getDuelChannelPair(channel);
	if (!pair) throw new AwardCancelled(ERROR.WRONG_CHANNEL);
	const rpChan = ctx.guild.channels.resolve(pair.RP);
	const mechChan = ctx.guild.channels.resolve(pair.MECHANICS);
	if (!rpChan) throw new AwardCancelled(ERROR.NO_RP_CHAN(pair.RP));
	if (!mechChan) throw new AwardCancelled(ERROR.NO_MECH_CHAN(pair.MECHANICS));
	if (pair.RP == channel.id) throw new AwardCancelled(ERROR.IN_RP_CHAN(pair.MECHANICS));

	ctx.work.rpChan = rpChan;
	ctx.work.mechChan = mechChan;
	session.channel = mechChan.id;
	session.channels = [mechChan.id];
	return { lock: [mechChan.id] };
}

/// Whether a message is pinned (an active initiative stays pinned until `!i end`)
async function isPinned(channel, id) {
	try {
		if (channel.messages.fetchPins) {	// discord.js 14.19+
			const pins = await channel.messages.fetchPins();
			return !!pins?.items?.some(pin => pin.message?.id === id);
		}
		const pins = await channel.messages.fetchPinned();
		return pins.has(id);
	}
	catch { return false; }
}

/// Stage 1, gather (old: _getDuelData + getRoleplayData).
/// Read the duel from the mechanics channel and the RP from the RP channel
async function gather(session, ctx) {
	const { rpChan, mechChan } = ctx.work;
	const force = !!ctx.message;
	const skipRP = force || config.DEV;

	const duelData = await Parse.getDuelData(mechChan, ctx.message);
	if (!duelData) throw new AwardCancelled(ERROR.NO_DUEL_DATA);
	if (await isPinned(mechChan, duelData.message)) throw new AwardCancelled(ERROR.ACTIVE_DUEL);

	const rpData = rpChan ? await MsgUtils.getRoleplayData(rpChan, ctx.message) : null;
	if (!rpData && !skipRP && !session.auto) throw new AwardCancelled(ERROR.NO_RP_DATA);

	ctx.work.events = duelData.events;		// Only for the transcript; never saved in session.json
	ctx.work.parsed = duelData;
	ctx.work.rpData = rpData;
	session.sourceMessage = duelData.message;
	session.typeData = { rounds: Number(duelData.rounds) || 0, startDate: duelData.startDate, matchup: null,
						 teams: duelData.teams ?? [], outcome: null };
	session.urls = { roleplay: rpData?.start ?? duelData.urls.duel, source: duelData.urls.duel, transcript: null };
}

/// Stage 2, identify (old: _fetchLevelData + _collateData).
/// Levels and exp caps from the database, then RP per player
async function identify(session, ctx) {
	const { parsed, rpData } = ctx.work;
	for (const c of parsed.chars) {
		const charData = await LevelUtils.getLevelData({ name: c.char, user: c.user });
		c.user = (c.user && c.user != 0) ? String(c.user) : (charData?.user ?? null);
		c.level = charData?.level || Parse.INVALID_LEVEL;
		c.xpCap = getDuelExpCap(c.level) || 0;
	}
	const users = [...new Set(parsed.chars.map(c => c.user).filter(u => u))];
	parsed.players = users.map(user => {
		const { posts = 0, length = 0 } = rpData?.[user] ?? {};
		return { user, chars: parsed.chars.filter(c => c.user === user).map(c => c.char), rp: { posts, length } };
	});
}

/// Stage 3, validate (old: _verifyParticipation, which threw; this returns warnings instead).
/// Check participants: drop NPCs, companions and characters without a level; flag too little RP.
/// An interactive close is cancelled when fewer than two valid players remain; a force- or auto-close carries on with warnings.
function validate(session, ctx) {
	const { parsed } = ctx.work;
	const force = !!ctx.message || session.auto;
	const skipRP = !!ctx.message || config.DEV;
	const uniqueUsers = new Set();

	if (parsed.chars.length < 2) Warnings.add(session, 'CHAR_PARTICIPANTS');
	let validChars = parsed.chars.filter(c => {
		let code = null;
		if (!c.user) code = 'NO_PLAYER';
		else if (c.level <= 0 || c.xpCap <= 0) code = 'NO_LEVEL';
		else if (c.hpMax <= 0) code = 'NO_HITPOINTS';
		if (code) Warnings.add(session, code, { user: c.user, char: c.char });
		else uniqueUsers.add(c.user);
		return !code;
	});

	if (parsed.players.length < 2) Warnings.add(session, 'USER_PARTICIPANTS');
	const validUsers = parsed.players.filter(p => {
		p.chars = p.chars.filter(x => validChars.some(c => c.char === x));
		const enoughRP = p.rp.length >= MIN_CHARS && p.rp.posts >= MIN_POSTS;
		if (!skipRP && !enoughRP) {
			Warnings.add(session, 'NEED_MORE_RP', { user: p.user, detail: `${p.rp.length} chars, ${p.rp.posts} posts` });
			if (!force) return false;	// Auto- and force-closes keep them, flagged
		}
		if (p.chars.length === 0) { Warnings.add(session, 'NO_VALID_CHAR', { user: p.user }); return false; }
		return true;
	});
	const invalid = validChars.filter(c => !validUsers.some(u => u.user === c.user));
	invalid.forEach(c => Warnings.add(session, 'NO_VALID_USER', { user: c.user, char: c.char }));
	validChars = validChars.filter(c => validUsers.some(u => u.user === c.user));

	session.participants = validChars.map(c => ({
		user: c.user, char: c.char, name: c.char, level: c.level, kind: 'pc',
		rp: { ...(validUsers.find(u => u.user === c.user)?.rp ?? { posts: 0, length: 0 }), days: [] },
		extra: { hpCur: c.hpCur, hpMax: c.hpMax, xpCap: c.xpCap, team: null, win: null },
	}));

	const valid = validChars.length >= 2 && validUsers.length >= 2 && uniqueUsers.size >= 2 && invalid.length === 0;
	return { blocking: !valid && !force, message: ERROR.PARTICIPATE };
}

/// Prompt for the winning team(s). Returns an array of team names, 'draw', or throws AwardCancelled.
/// Headless: keeps the detected victors.
async function promptWinners(duelData, ui, { victors = [], forceSelect = false, edit = false } = {}) {
	const { trophy, skull, scale, play, no } = config.emoji;
	const opts = [], fields = [];
	duelData.teams.forEach((t, i) => {
		const victor = victors.includes(t.team);
		const icon = victor ? trophy : skull;
		const list = t.chars.length > 1 ? ` [${t.chars.map(c => `\`${c}\``).join('|')}]` : ``;
		fields.push({ name: `${t.team}${list}`.slice(0, 256), value: `${Teams.teamToString(t, duelData)}\n-# *Default:* ${icon}`.slice(0, 1024) });
		opts.push(Prompt.createSelectOption(`${icon} ${t.team}`.slice(0, 100), Teams.teamToOption(duelData.chars.filter(c => t.users.includes(c.user))), `t:${i}`));
	});
	const embed = new EmbedBuilder().setTitle("Select the Winner...").setThumbnail(Teams.THUMB).addFields(fields)
		.setDescription(forceSelect ? ERROR.SELECT_WIN : ERROR.NO_OUTCOME);

	const buttons = [];
	if (victors.length > 0) buttons.push({ style: ButtonStyle.Primary, emoji: play, label: "Default", custom_id: uiId("default") });
	if (edit || forceSelect) buttons.push({ style: ButtonStyle.Secondary, emoji: scale, label: "Draw", custom_id: uiId("draw") });
	buttons.push({ style: ButtonStyle.Secondary, emoji: no, label: "Cancel", custom_id: uiId("cancel") });
	if (isStaff(ui.member)) buttons.push({ style: ButtonStyle.Danger, emoji: no, label: "Abort", custom_id: uiId("abort") });

	const components = [];
	if (opts.length > 1) components.push(Prompt.createSelectRow(uiId("winners"), opts.slice(0, 25), 1, Math.min(25, opts.length - 1), "Select winner..."));
	components.push(Prompt.createButtonRow(buttons));

	const users = duelData.players.map(p => p.user);
	const answer = await ui.ask({
		key: 'Duel outcome',
		payload: { content: Render.pings(users), embeds: [embed], components },
		users: ui.user ? [...users, ui.user] : users,
		default: ['default'],
		describe: victors.length ? `detected from remaining HP: ${victors.join(', ')}` : 'no clear outcome',
	});
	const values = answer.values ?? ['default'];
	if (values[0] === 'cancel') throw new AwardCancelled(ERROR.CANCELLED, { by: answer.interaction?.user?.id });
	if (values[0] === 'abort') { const e = new AwardCancelled(ERROR.ABORTED, { by: answer.interaction?.user?.id }); e.abort = true; throw e; }
	if (values[0] === 'draw') return 'draw';
	if (values[0] === 'default') return victors;
	return values.filter(v => v.startsWith('t:')).map(v => duelData.teams[Number(v.slice(2))]?.team).filter(t => t);
}

/// Settle the outcome on duelData, prompting when it isn't clear (or when forced by a DM edit)
async function determineOutcome(session, duelData, ui, { forceSelect = false, edit = false } = {}) {
	const detected = autoDetectOutcome(duelData);
	let victors = detected.victors.map(t => t.team);
	Warnings.clear(session, 'INVALID_OUTCOME');
	if (!detected.valid || forceSelect) {
		const chosen = await promptWinners(duelData, ui, { victors, forceSelect, edit });
		const manual = ui.interactive;
		victors = chosen === 'draw' ? [] : chosen;
		const defeats = duelData.teams.filter(t => !victors.includes(t.team));
		const pool = defeats.reduce((total, t) => total + t.xpCap, 0);
		if (!defeats.length || !pool)
			Warnings.add(session, 'INVALID_OUTCOME');
		else if (manual)
			Warnings.add(session, 'MANUAL_OUTCOME', { detail: chosen === 'draw' ? 'draw' : `victors: ${victors.join(', ')}` });
	}
	applyOutcome(duelData, victors);
	return duelData;
}

/// Stage 4, resolve (old: _groupParticipants + _determineOutcome).
/// Teams, then the outcome
async function resolve(session, ctx) {
	let duelData = toDuelData(session);	// Teams forced by a "Teams" embed in the duel are already in typeData
	duelData = await Teams.groupParticipants(duelData, ctx.ui);
	duelData = await determineOutcome(session, duelData, ctx.ui);
	fromDuelData(session, duelData);
}

/// Stage 5, calculate (old: _calculateExp + _calculateGold; the maths itself is in rules/duel.js).
/// Also re-run after every DM edit, so it must stay pure: no Discord, no DB.
/// Pure: rewards from the pool rules. Keeps DM overrides; the multiplier follows the exp actually awarded.
function calculate(session) {
	const chars = session.participants.filter(p => p.kind === 'pc').map(p => ({
		char: p.char, user: p.user, level: p.level,
		xpCap: p.extra?.xpCap ?? getDuelExpCap(p.level),
		hpCur: p.extra?.hpCur ?? 0, hpMax: p.extra?.hpMax ?? 0, win: p.extra?.win ?? 0,
	}));
	const overrides = new Map(session.rewards.filter(r => r.override != null).map(r => [`${r.user}|${r.char}|${r.kind}`, r.override]));
	const rewards = [];
	calculateDuel(chars).forEach((result, i) => {
		const cap = chars[i].xpCap;
		const xpOverride = overrides.get(`${result.user}|${result.char}|xp`) ?? null;
		const gpOverride = overrides.get(`${result.user}|${result.char}|gp`) ?? null;
		const xp = xpOverride ?? result.xp;
		const mult = cap > 0 ? xp / cap : 0;
		rewards.push({ user: result.user, char: result.char, kind: 'xp', calculated: result.xp, override: xpOverride, final: null,
					   calc: { ...result.calc.xp, mult } });
		rewards.push({ user: result.user, char: result.char, kind: 'gp', calculated: result.gp, override: gpOverride, final: null,
					   calc: { ...result.calc.gp, mult } });
	});
	session.rewards = rewards;
	return session;
}

/*==========*\
|*  SUBMIT  *|
\*==========*/

/// Called by approval.submit just before the DM message is posted (stages 6 and 7 are shared code).
/// Post the transcript (ephemeral when the reply is) and close the duel with a scene break
async function beforeSubmit(session, ctx) {
	const { mechChan } = ctx.work;
	const quiet = ctx.ephemeral && ctx.ui.interactive;
	const send = (payload) => quiet ? ctx.ui.followUp({ ...payload, flags: MessageFlags.Ephemeral }) : mechChan.send(payload);
	const transcript = transcriptEmbeds(ctx.work.events, session);
	if (transcript?.length) {
		const first = await send({ embeds: [transcript[0]] });
		session.urls.transcript = first?.url ?? null;
		for (const embed of transcript.slice(1)) await send({ embeds: [embed] });
	}
	await send({ content: SCENE_BREAK });
	delete ctx.work.events;
}

/// Called by approval.submit right after the DM message is posted (old: _closeScene + resetDuelButton).
/// Post the closing summary in the RP channel and reset the duel button; re-archive an auto-closed thread
async function close(session, ctx, embeds) {
	const { rpChan, mechChan } = ctx.work;
	let url = null;
	if (mechChan.isThread?.() && !(ctx.ephemeral && ctx.ui.interactive)) {
		const posted = await rpChan.send({ embeds });
		url = posted.url;
		await require('../../../funcsDuel.js').resetDuelButton(rpChan);
	}
	if (session.auto && mechChan.isThread?.()) await mechChan.setArchived(true).catch(() => {});
	return url;
}

/// An abort closes the duel without an award
async function onCancel(session, ctx, error) {
	if (!error?.abort || !ctx.work.mechChan) return;
	await ctx.work.mechChan.send(SCENE_BREAK);
	if (ctx.work.rpChan) await require('../../../funcsDuel.js').resetDuelButton(ctx.work.rpChan);
}

/// Transcript embeds from the parsed events (EmbedPaginator)
function transcriptEmbeds(events, session) {
	if (!events?.length) return null;
	const embed = new Embed();
	embed.setTitle("Duel Transcript");
	embed.setDescription(`[[jump](${session.urls.source})] \`Duel Initiative\`${Render.BR}`);
	for (let round = 0; round <= session.typeData.rounds; ++round) {
		const inRound = events.filter(event => event.round == round);
		if (!inRound.length) continue;
		embed.addField(`Round ${round}`, "");
		inRound.forEach(event => {
			let field = `[[jump](${event.msg})] \`${event.event}\``;
			if (event.result) field += `\n- *${event.result}*`;
			embed.extendField(field, `Round ${round} cont.`);
		});
		embed.closeField();
	}
	return embed.embeds();
}

/*==========*\
|*  RENDER  *|
\*==========*/

function teamOf(session, p) { return p.extra?.team ?? null; }

const render = {
	noun: 'Duel',
	thumbnail: Teams.THUMB,
	title: (session) => `${config.emoji.duel} Duel Complete${session.typeData?.matchup ? ` (${session.typeData.matchup})` : ''}`,

	decorateParticipant(p, session, { audience }) {
		const { trophy, skull } = config.emoji;
		const outcome = session.typeData?.outcome;
		const prefix = outcome && p.extra?.win != null ? (p.extra.win ? `${trophy} Victor: ` : `${skull} Defeat: `) : '';
		const lines = [];
		if (audience !== 'log') lines.push(`-# HP: <\`${p.extra?.hpCur ?? '?'}\`/\`${p.extra?.hpMax ?? '?'}\`>`);
		const team = session.participants.filter(o => teamOf(session, o) != null && teamOf(session, o) === teamOf(session, p));
		if (team.length > 1) lines.push(`-# *Team:* ${team.map(o => `\`${o.char}\``).join('|')}`);
		if (audience !== 'log') {
			const downed = session.participants.filter(o => o.extra?.hpMax > 0 && o.extra?.hpCur <= 0 &&
				(p.extra?.win ? teamOf(session, o) !== teamOf(session, p) : o.extra?.win));
			if (downed.length) lines.push(`-# *Defeated:* ${downed.map(o => `\`${o.char}\``).join('|')}`);
		}
		return { prefix, lines };
	},

	/// Breakdown lines for the Calcs view (from the Committed _charExpDetails / _charGoldDetails)
	calcLines(p, reward) {
		const c = reward.calc ?? {};
		const type = c.partial ? 'partial victory' : (p.extra?.win ? 'victor' : 'defeat');
		const pct = (x) => precise(100 * (x ?? 0), 1);
		if (reward.kind === 'xp') return [
			`-# - \`${c.cap}\` (*xp cap*) / \`${c.capTotal}\` (*team cap*) = \`${pct(c.poolPct)}%\` (*pool %*)`,
			`-# - \`${c.totalPool}\` (*exp pool*) × \`${pct(c.xpMult)}%\` (*${type}*) × \`${pct(c.poolPct)}%\` = \`${c.unCapExp}\`${c.unCapExp > reward.calculated ? ` → capped \`${reward.calculated}\`` : ''}xp`,
			`-# - Daily multiplier: \`${precise(c.mult ?? 0, 2)}\``,
		];
		if (reward.kind === 'gp') return [
			`-# - \`${c.cap}\` (*gp cap*) / \`${c.capTotal}\` (*team cap*) = \`${pct(c.poolPct)}%\` (*pool %*)`,
			`-# - \`${c.totalPurse}\` (*purse*) × \`${pct(c.gpMult)}%\` (*${type}*) × \`${pct(c.poolPct)}%\` = \`${c.uncapGold}\`${c.uncapGold > reward.calculated ? ` → capped \`${reward.calculated}\`` : ''}gp`,
		];
		return [];
	},

	extraFields(session, audience) {
		if (audience !== 'dm') return [];
		return [{ name: 'Duel', value: `Rounds: \`${session.typeData?.rounds ?? '?'}\``, inline: true }];
	},

	/// Victors first, then team, level and remaining HP
	sort(list) {
		return list.sort((a, b) =>
			((b.extra?.win ?? 0) - (a.extra?.win ?? 0)) ||
			((a.extra?.team ?? 99) - (b.extra?.team ?? 99)) ||
			((b.level ?? 0) - (a.level ?? 0)) ||
			((b.extra?.hpCur ?? 0) - (a.extra?.hpCur ?? 0)));
	},
};

/*=====================*\
|*  DM EDIT ACTIONS     *|
\*=====================*/

const actions = {
	editTeams: {
		label: 'Teams',
		emoji: config.emoji.group,
		async run(session, ctx) {
			let duelData = toDuelData(session);
			duelData.chars.forEach(c => delete c.win);
			duelData = await Teams.groupParticipants(duelData, ctx.ui, true);
			duelData = await determineOutcome(session, duelData, ctx.ui, { edit: true });
			fromDuelData(session, duelData);
		},
	},
	editOutcome: {
		label: 'Outcome',
		emoji: config.emoji.trophy,
		async run(session, ctx) {
			let duelData = toDuelData(session);
			duelData = await determineOutcome(session, duelData, ctx.ui, { forceSelect: true, edit: true });
			fromDuelData(session, duelData);
		},
	},
};

module.exports = {
	type: 'duel',
	ERROR,
	SHARE,
	confirmRequired: (session) => !session.auto,
	channels,
	gather,
	identify,
	validate,
	resolve,
	calculate,
	beforeSubmit,
	close,
	onCancel,
	render,
	actions,
	// For tests and replays
	toDuelData,
	fromDuelData,
	determineOutcome,
	transcriptEmbeds,
};
