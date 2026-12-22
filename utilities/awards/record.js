///
/// What an award looks like: one finished session, who took part, and what each character earned.
/// Two functions build empty ones for the other files to fill in, and one checks a whole award. An award is plain data, so it
/// can be saved as JSON (see store.js).
/// For a duel: types/duel/award.js builds the award and adds both characters, then types/duel/calc.js fills in the amounts.
///
const { STATUS } = require('./constants.js');

/// Which layout an award has. Goes up when a change would make older files unreadable, so that those can be recognized
const VERSION = 1;

///
/// A new award with nobody in it yet.
///   type      the kind of session: 'duel'
///   sources   the channels it was read from: [{ channel, start }], both ids. `start` is the message it begins at.
///             types/duel/award.js adds where a duel's roleplay and transcript are
///
function createAward({ type, sources = [] })
{
	return {
		version: VERSION,
		type,
		status: STATUS.PENDING,		// Waiting for a DM
		loggedAt: Date.now(),		// When the session was closed (ms, the real time). The daily cap goes by its day
		sources,
		meta: {},					// Extras that only some types have (duels: the number of rounds, who was left out, and draw: true for a draw)
		participants: [],			// From createParticipant
	};
}

///
/// One character in an award. The rewards start at 0, and types/duel/calc.js fills them in.
///   user, char, level   the player's Discord id, the character's name and level
///   hp, maxHp           what the character had left at the end, and at most
///   rp                  how much the player wrote: { posts, length }, or null if that wasn't read
///
function createParticipant({ user, char, level, hp, maxHp = null, rp = null })
{
	return {
		// Who they are and what was read about them, kept as given
		user, char, level, hp, maxHp, rp,
		// Not known yet when a character is added: setWinner in types/duel/award.js sets `win`, and calc.js sets the rest
		win: null,					// true or false once the winner is known
		mult: 0,					// The exp as a part of the character's limit (see rules/exp.js)
		// `calc` is the calculated amount. Later ones go next to it: `override`, set by hand (edit.js), and `applied`, what
		// was given after the daily limit (approval.js). Each is missing until there is one.
		// Built new for every character, so that paying one can't change another
		reward: { xp: { calc: 0 }, gp: { calc: 0 } },
	};
}

/// What a character gets of one kind ('xp' or 'gp') before the daily limit: the amount set by hand, or else the calculated one
function effective(p, kind)
{
	const { calc, override } = p.reward[kind];
	return override ?? calc;
}

///
/// Check an award before it is saved, and after it is read. A file can be damaged, or come from another version of the bot,
/// and a wrong value would otherwise only show as a wrong payment.
/// → the same award. Throws an error that lists everything wrong with it
///
function checkAward(award)
{
	const problems = [];
	// Note a problem unless the value is right
	const expect = (isRight, what, value) => { if (!isRight) problems.push(`${what} is ${JSON.stringify(value)}`); };
	// JSON has no NaN and turns it into null, so this catches both
	const isAmount = (value) => Number.isFinite(value) && value >= 0;

	expect(award.version === VERSION, 'version', award.version);
	expect(Object.values(STATUS).includes(award.status), 'status', award.status);
	expect(isAmount(award.loggedAt), 'loggedAt', award.loggedAt);
	expect(Array.isArray(award.participants), 'participants', award.participants);
	for (const p of award.participants ?? [])
	{
		expect(p.user && p.char, 'user and char', [p.user, p.char]);
		expect(isAmount(p.level), `${p.char}: level`, p.level);
		// null is fine: nobody knows who won yet
		expect([true, false, null].includes(p.win), `${p.char}: win`, p.win);
		expect(isAmount(p.mult), `${p.char}: mult`, p.mult);
		for (const kind of ['xp', 'gp'])
		{
			const { calc, override } = p.reward?.[kind] ?? {};
			expect(isAmount(calc), `${p.char}: reward.${kind}`, calc);
			expect(override === undefined || isAmount(override), `${p.char}: reward.${kind}.override`, override);
		}
	}
	// The note (notes.js), which is also a rejection's reason: { user, text, at }, alone in its list. Missing while there is none
	if (award.comments !== undefined)
	{
		expect(Array.isArray(award.comments), 'comments', award.comments);
		const comments = Array.isArray(award.comments) ? award.comments : [];
		for (const c of comments)
			expect(c?.user && typeof c.text === 'string' && isAmount(c.at), 'a comment', c);
		// Only one note
		expect(comments.length <= 1, 'notes', award.comments);
	}
	// What was changed by hand, oldest first (edit.js): { user, at, field, from, to, reason }. Missing while nothing was
	if (award.corrections !== undefined)
	{
		expect(Array.isArray(award.corrections), 'corrections', award.corrections);
		for (const c of Array.isArray(award.corrections) ? award.corrections : [])
			expect(c?.user && c.field && typeof c.reason === 'string' && isAmount(c.at), 'a correction', c);
	}

	if (problems.length > 0)
		throw new Error(`This award can't be used:\n${problems.join('\n')}`);
	return award;
}

module.exports = { createAward, createParticipant, effective, checkAward };
