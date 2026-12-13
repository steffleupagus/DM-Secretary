///
/// Shadow mode (plan §14): after the old flow has closed a session, work the same session out with the pipeline and post
/// how the two compare in config.debug[type]. Removed with the feature flags (stage Za).
///
/// It only watches: it asks nobody, posts nowhere else and writes nothing to the database. Exp is compared before the
/// daily cap, because the old flow works its cap out only when a DM approves. Gold and the capped amounts have nothing to be
/// compared with, so they are shown for information.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { KIND, EMBED, TEXT } = require('./constants.js');
const { close } = require('./pipeline.js');
const { paginate } = require('./layout.js');
const render = require('./render.js');
const store = require('./store.js');
const types = require('./types/index.js');
const Mutex = require('../mutexUtils.js');

///
/// Compare the old flow's result with the pipeline's award, character by character.
///   old    [{ user, char, level, xp }]: xp before the daily cap
///   award  the pipeline's award with projected caps (ledger.preview)
/// → { same, fields }: same is false if anything differs; fields has an embed field per character
///
function compare(old, award)
{
	const same = (a, b) => a.user === b.user && a.char === b.char;
	let allSame = true;
	const field = (equal, { char, level }, lines) =>
	{
		allSame &&= equal;
		return { name: `${equal ? config.emoji.yes : config.emoji.warn} ${char} (${level})`, value: lines.join('\n') };
	};

	const fields = old.map((o) =>
	{
		const p = award.participants.find(c => same(o, c));
		if (!p)
			return field(false, o, [`Exp: \`${o.xp}\` in the old flow, but not in the new one at all`]);
		const { xp, gp, rpp } = p.reward;
		const lines = [`Exp: \`${o.xp}\` old · \`${xp.calc}\` new`];
		if (p.level !== o.level)
			lines.push(`Level: \`${o.level}\` old · \`${p.level}\` new`);
		if (gp)
			lines.push(`Gold: \`${gp.calc}\``);
		// What today's dailyExp records would leave of it
		lines.push(`After today's cap: \`${xp.applied ?? xp.calc}\` xp · \`${rpp.overflow}\` RPP`);
		return field(o.xp === xp.calc && o.level === p.level, o, lines);
	});
	// Anyone only the pipeline found
	for (const p of award.participants.filter(c => !old.some(o => same(o, c))))
		fields.push(field(false, p, [`Exp: \`${p.reward[KIND.XP].calc}\` in the new flow, but not in the old one at all`]));
	return { same: allSame, fields };
}

///
/// Run the comparison. Call it once the old flow has finished. Never throws: the old flow's result stands whatever happens.
///   name     the registered type (types/index.js)
///   options  as for pipeline.close, plus { old, link }: the old result (see compare) and the old DM message's link
///   deps     replacements for tests, as for pipeline.close
/// → true if everything matched, false if not, null if the comparison itself failed (it has been reported)
///
async function shadow(name, { old, link, ...options }, deps = {})
{
	try
	{
		const { type } = types.get(name);
		const { award, preview, error } = await close(name,
			// `auto` makes sure that nobody is asked anything, and stopping after PREVIEW that nothing is posted
			{ ...options, auto: true, dryRun: true, until: 'PREVIEW' },
			// Locks of its own: with the shared ones, a player starting the next session now would be refused
			{ mutex: new Mutex.constructor(), ...deps });
		// A fault is already in the debug channel, with everything needed to look into it
		if (error && !error.cancel)
			return null;

		// A refusal is a difference too: the old flow accepted this session
		const { same, fields } = error
			? { same: false, fields: [{ name: `${config.emoji.warn} Refused: ${error.code}`, value: error.userMessage }] }
			: compare(old, preview);
		const pages = paginate({
			title: `${TEXT.VIEW.LABEL[type]} shadow: ${same ? 'no differences' : 'different'}`,
			description: `<#${options.channel.id}>${link ? ` · [Approval post](${link})` : ''}`,
			...(!same && { color: EMBED.COLOR.WARN }),
		}, fields);

		const channel = await options.client.channels.fetch(config.debug[type]);
		for (const [i, embed] of pages.entries())
			await channel.send({
				embeds: [embed],
				// The pipeline's data, only when there is something to look into
				files: !same && award && i === pages.length - 1 ? [store.toFile(award)] : [],
				allowedMentions: { parse: [] },
			});
		return same;
	}
	catch (err)
	{
		console.error('Shadow run failed:', err);
		return null;
	}
}

module.exports = { compare, shadow };
