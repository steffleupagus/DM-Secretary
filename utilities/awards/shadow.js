///
/// Shadow mode: after the live bot has closed a duel, work the same duel out with the new code and post how the two compare
/// in the debug channel. It only watches. Players and DMs see nothing, and nothing is saved or paid.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { THUMB } = require('./constants.js');
const { Refusal } = require('./errors.js');
const { reportFault, toFile } = require('./report.js');
const { readDuel } = require('./types/duel/read.js');
const { calculate } = require('./types/duel/calc.js');

/// How each result is shown, with the icons of the live duel posts. null means the new code couldn't tell who won
const RESULT = {
	true: { icon: config.emoji.crown, text: 'won' },
	false: { icon: config.emoji.skull, text: 'lost' },
	null: { icon: null, text: 'unknown' },
};

///
/// Compare one duel. Never throws, because the live bot's result stands whatever happens here.
/// Works in three steps: read the duel's messages, work out the exp and gold, then post the comparison. If one breaks,
/// the error post says which step it was.
/// @client: The Discord client
/// @closed: The duel as funcsDuel.js sent it to the DMs: { channel, id, link, winner, loser }
///
async function shadowDuel(client, closed)
{
	// Kept outside the try, so that an error post can say how far it got and attach the award if there is one
	let award = null, step = 'read';
	try
	{
		// What the live bot decided, winner first
		const old = [fromLive(closed.winner, true), fromLive(closed.loser, false)];
		const channel = await client.channels.fetch(closed.channel);
		// Read the duel again from its messages. The live winner is only used if the HP can't decide
		award = await readDuel({ channel, startId: closed.id, knownWinner: old[0] });
		step = 'score';
		// Fill in each character's exp and gold
		calculate(award);
		step = 'post';
		// Compare the two, and post the result
		await post(client, closed, { ...compare(old, award), award });
	}
	catch (error)
	{
		// The live bot accepted this duel, so a refusal is a difference, not a fault
		if (error instanceof Refusal)
			return postRefusal(client, closed, error);
		// Anything else means that something broke
		await reportFault(error, { client, type: 'duel', channel: closed.channel, step, award });
	}
}

/// One side of the live bot's result, in the same terms as an award's participants. Its exp is before the daily limit, because
/// the live bot only applies that once a DM approves.
function fromLive({ uid, char, level, xp }, win)
{
	return { user: uid, char, level, win, xp: xp.xp };
}

///
/// Compare who took part, their level, who won, and the exp. Gold is only shown, because the live bot has none.
/// Goes through the live bot's characters first, then adds any that only the new code found, so nobody is left out.
/// Each character's field is named like "✅ 👑 Alder (5)": whether everything matched, the result, and the level.
/// @old: The live bot's two characters, from fromLive
/// → { same, fields }: whether everything matched, and an embed field for each character
///
function compare(old, award)
{
	// The same character means the same player and the same name
	const isSame = (a, b) => a.user === b.user && a.char === b.char;
	const fields = [];
	let same = true;
	// Add one character to the post, with a tick or a warning. One mismatch makes the whole duel "different"
	const add = (matches, { char, level, win }, lines) =>
	{
		same = same && matches;
		// The result is left out if nobody knows it
		const icons = [matches ? config.emoji.yes : config.emoji.warn, RESULT[win]?.icon].filter(Boolean);
		fields.push({ name: `${icons.join(' ')} ${char} (${level})`, value: lines.join('\n') });
	};

	for (const before of old)
	{
		// Find the same character in the new result
		const after = award.participants.find(p => isSame(p, before));
		if (!after)
		{
			add(false, before, ['Only in the live result']);
			continue;
		}
		// One line for each value: shown once if it matches, and for both sides if it differs
		const line = (label, a, b) => a === b ? `${label}: \`${a}\`` : `${label}: \`${a}\` live, \`${b}\` new`;
		const exp = after.reward.xp.calc;
		// The field's name already has the live level and result, so they only get a line if the new ones differ
		const lines = [];
		if (before.level !== after.level)
			lines.push(line('Level', before.level, after.level));
		if (before.win !== after.win)
			lines.push(line('Result', RESULT[before.win].text, RESULT[after.win].text));
		const matches = lines.length === 0 && before.xp === exp;
		add(matches, before, [...lines, line('Exp', before.xp, exp), `Gold: \`${after.reward.gp.calc}\` (new)`]);
	}
	// Characters that only the new code found
	for (const after of award.participants.filter(p => !old.some(before => isSame(p, before))))
		add(false, after, ['Only in the new result']);
	return { same, fields };
}

/// Post the comparison, with the award attached if there is something to look into.
/// Refusals are posted through here too. Faults are not: those go through reportFault.
async function post(client, closed, { same, fields, award })
{
	const channel = await client.channels.fetch(config.debug.duel);
	await channel.send({
		embeds: [{
			title: `Duel shadow: ${same ? 'no differences' : 'different'}`,
			thumbnail: { url: THUMB.DUEL },
			description: `<#${closed.channel}> · [Approval post](${closed.link})`,
			fields,
		}],
		files: same || !award ? [] : [toFile(award)],
		allowedMentions: { parse: [] },		// Names are for reading: never ping anyone
	});
}

/// Post that the new code turned down a duel the live bot accepted. If that fails too, report it.
async function postRefusal(client, closed, { code, message })
{
	// There is no award to compare, so the reason takes the place of the characters
	const fields = [{ name: `${config.emoji.warn} Refused: ${code}`, value: message }];
	try { await post(client, closed, { same: false, fields, award: null }); }
	catch (error) { await reportFault(error, { client, type: 'duel', channel: closed.channel, step: 'post' }); }
}

module.exports = { shadowDuel, compare };
