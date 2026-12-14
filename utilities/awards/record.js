///
/// What an award looks like: one finished session, who took part, and what each character earned.
/// These functions build empty ones for the other files to fill in. An award is plain data, so it can be saved as JSON.
/// For a duel: types/duel/read.js builds the award and adds both characters, then types/duel/calc.js fills in the amounts.
///

///
/// A new award with nobody in it yet.
///   type      the kind of session: 'duel'
///   sources   the channels it was read from: [{ channel, start }], both ids. `start` is the message it begins at
///
function createAward({ type, sources = [] })
{
	return {
		type,
		loggedAt: Date.now(),		// When it was worked out (ms)
		sources,
		meta: {},					// Extras that only some types have (duels: the number of rounds, and who was left out)
		participants: [],			// From createParticipant
	};
}

///
/// One character in an award. The rewards start at 0, and types/duel/calc.js fills them in.
///   user, char, level   the player's Discord id, the character's name and level
///   hp                  what the character had left at the end
///   rp                  how much the player wrote: { posts, length }, or null if that wasn't read
///
function createParticipant({ user, char, level, hp, rp = null })
{
	return {
		// Who they are and what was read about them, kept as given
		user, char, level, hp, rp,
		// Not known yet when a character is added: setWinner in types/duel/read.js sets `win`, and calc.js sets the rest
		win: null,					// true or false once the winner is known
		mult: 0,					// The exp as a part of the character's limit (see rules/exp.js)
		// `calc` is the calculated amount. It has a name of its own because later amounts, like the one left after the
		// daily limit, go next to it.
		// Built new for every character, so that paying one can't change another
		reward: { xp: { calc: 0 }, gp: { calc: 0 } },
	};
}

module.exports = { createAward, createParticipant };
