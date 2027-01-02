///
/// What an award looks like: one finished session, who took part, and what each character earned.
/// Three functions build empty ones for the other files to fill in, and one checks a whole award. An award is plain data, so it
/// can be saved as JSON (see awardFile.js).
/// For a duel: types/duel/award.js builds the award and adds both characters, then types/duel/calc.js fills in the amounts.
/// For a scene: types/scene/award.js does all of that, with the amounts from types/scene/calc.js.
///
const { LEVEL, STATUS } = require('./constants.js');

/// Which layout an award has. Goes up when a change would make older files unreadable, so that those can be recognized
const VERSION = 1;

/// The kinds of session an award can be for, and what their characters can earn: exp, gold (gp) or RPP
const REWARDS = { duel: ['xp', 'gp'], scene: ['xp', 'rpp'] };

///
/// A new award with nobody in it yet.
///   type      the kind of session: 'duel' or 'scene'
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
		participants: [],			// From createDuelCharacter, or createSceneCharacter for a scene
		// The award.js of each type adds:
		//   closure   who closed it, and from where: { mode: 'command' or 'menu', by }. For a scene that closed by itself: { mode: 'archive', by: null }.
		//             A scene can also have guesses, the names that the bot chose a character for (findCharacterIssues in types/scene/award.js),
		//             and mayBeSolo: true if it was closed with one known player at most, whether or not there were unknown ones (updateIssues there)
		//   issues    the warnings and notes for DMs, if there are any: [{ code, data }], see ISSUE in constants.js
	};
}

///
/// One character in a duel's award. The rewards start at 0, and types/duel/calc.js fills them in.
///   user, char, level   the player's Discord id, the character's name and level
///   hp, maxHp           what the character had left at the end, and at most
///   rp                  how much the player wrote: { posts, length }, or null if that wasn't read
///
function createDuelCharacter({ user, char, level, hp, maxHp = null, rp = null })
{
	return {
		// Who they are and what was read about them, kept as given
		user, char, level, hp, maxHp, rp,
		// Not known yet when a character is added: setOutcome in types/duel/award.js sets `win`, and calc.js sets the rest
		win: null,					// true or false once the winner is known
		mult: 0,					// The exp as a part of the character's limit (see rules/exp.js)
		// `calc` is the calculated amount. Later ones go next to it: `override`, set by hand (edit.js), and `applied`, what
		// was given after the daily limit (approval.js). Each is missing until there is one.
		// Built new for every character, so that paying one can't change another
		reward: { xp: { calc: 0 }, gp: { calc: 0 } },
	};
}

///
/// One character in a scene's award. The multiplier and the rewards start at 0, and types/scene/award.js fills them in.
///   user, char   the player's Discord id ('Unknown' if nobody knows who played them) and the character's name
///   names        every name they posted under
///   level        their level, or LEVEL.NPC or LEVEL.SKIP
///   rp           how much was written: { posts, length, days, dates }. dates lists the days, so that two characters can be merged later. days is how
///                many those are. Nothing reads it any more: it is only saved so that the bot's version before Scene 7 can still read the file
///
function createSceneCharacter({ user, char, names, level, rp })
{
	// Approving adds what was given: `applied` to xp, after the daily limit, and `paid` to rpp, for those who got some: an NPC, or a character
	// whose exp didn't fit under that limit. It also adds:
	//   cap        for those who earned exp without a choice: { prevMult, appliedMult }, from countAwardAgainstCap in capTracker.js
	//   reassign   for an NPC or a Level 20, whose player chooses who gets the exp. null while waiting, then what was chosen (types/scene/choices.js):
	//              { char, level, at, by, mult, xp, cap }
	//                char, level   who got it. ASSIGN.KEEP for a Level 20 who kept it. ASSIGN.RPP and level 0 for RPP, which has no xp or cap
	//                at, by        when it was chosen (ms), and by whom. by is null for RPP that nobody chose in time (giveRppToWaiting). If one character got several, `at` says which came first, because a later
	//                              one only adds the difference
	//                mult, xp      what it adds for that character, and the exp that gave after the daily limit
	//                cap           for that character's daily limit, the same as `cap` above
	//              Undo keeps the choice, without mult, xp and cap. A reset by Staff makes it null again
	// Someone who was merged from several names, when the scene was closed or by Edit, also has `parts`: what was written under each name, as rp has it only
	// added up: [{ names, rp }], where rp has no days (mergeSceneCharacters in types/scene/award.js). It is missing for one name, and in files of scenes that were closed before this was kept.
	// Edit adds `original` to an entry it changed: what it was when the scene was closed, for Reset (types/scene/edit.js). Only what can't be found elsewhere:
	//   [{ char, level }]               for one entry, with takesRpp: true if it was an NPC that got RPP without a choice
	//   [{ char, level, names, rp }]    several, if Edit merged them, because the entry itself only has their names and roleplay together
	// After Split Merged, a half that became someone else has who the whole entry was. The other half has none if it is still that
	// Each also has `user` if someone else played it back then, because Change Player changed that
	return { user, char, names, level, rp, mult: 0, reward: { xp: { calc: 0 }, rpp: { calc: 0 } } };
}

/// What a character gets of one kind (see REWARDS) before the daily limit: the amount set by hand, or else the calculated one
function getRewardBeforeCap(p, kind)
{
	const { calc, override } = p.reward[kind];
	return override ?? calc;
}

/// Whether anyone in a duel's award would get something, before the daily limit. Only exp counts: gold is worked out too, but not paid yet
function hasDuelRewards(award)
{
	return award.participants.some(p => getRewardBeforeCap(p, 'xp') > 0);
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
	// The kind decides what a character must have
	const isScene = award.type === 'scene', rewards = REWARDS[award.type] ?? [];
	expect(rewards.length > 0, 'type', award.type);
	expect(Object.values(STATUS).includes(award.status), 'status', award.status);
	expect(isAmount(award.loggedAt), 'loggedAt', award.loggedAt);
	expect(Array.isArray(award.participants), 'participants', award.participants);
	for (const p of award.participants ?? [])
	{
		expect(p.user && p.char, 'user and char', [p.user, p.char]);
		// Only a scene keeps characters who are left out. An NPC's level counts as 0
		expect(isAmount(p.level) || (isScene && p.level === LEVEL.SKIP), `${p.char}: level`, p.level);
		if (isScene)
		{
			expect(Array.isArray(p.names) && p.names.length > 0, `${p.char}: names`, p.names);
			const { posts, length, dates } = p.rp ?? {};
			expect([posts, length].every(isAmount) && Array.isArray(dates), `${p.char}: rp`, p.rp);
			const hasParts = Array.isArray(p.parts) && p.parts.length > 1 && p.parts.every(part => part?.names?.length > 0 && isAmount(part.rp?.length) && Array.isArray(part.rp.dates));
			expect(p.parts === undefined || hasParts, `${p.char}: parts`, p.parts);
			const isOriginal = (part) => part?.char && Number.isFinite(part.level) && (p.original.length === 1 || (part.names && part.rp));
			expect(p.original === undefined || (Array.isArray(p.original) && p.original.length > 0 && p.original.every(isOriginal)), `${p.char}: original`, p.original);
			// The choice for an NPC or a Level 20: missing if there is none to make, null while waiting, or else complete. Only an approved scene has what it gave
			if (p.reassign !== undefined && p.reassign !== null)
			{
				const { char, level, mult, xp, cap, at, by } = p.reassign;
				const given = level === LEVEL.NPC ? [mult] : [mult, xp, cap?.prevMult, cap?.appliedMult];
				// Only RPP can come without anyone choosing it
				const hasChooser = Boolean(by) || (by === null && level === LEVEL.NPC);
				const isComplete = award.status !== STATUS.APPROVED || given.every(isAmount);
				expect(char && hasChooser && [level, at].every(isAmount) && isComplete, `${p.char}: reassign`, p.reassign);
			}
		}
		// Only a duel has a winner. null is fine: nobody knows who won yet
		else
			expect([true, false, null].includes(p.win), `${p.char}: win`, p.win);
		expect(isAmount(p.mult), `${p.char}: mult`, p.mult);
		for (const kind of rewards)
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
	// The warnings and notes for DMs (issues.js): { code, data }. Missing while there are none
	if (award.issues !== undefined)
	{
		const isIssue = (issue) => typeof issue?.code === 'string' && issue.data !== null && typeof issue.data === 'object';
		expect(Array.isArray(award.issues) && award.issues.every(isIssue), 'issues', award.issues);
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

module.exports = { createAward, createDuelCharacter, createSceneCharacter, getRewardBeforeCap, hasDuelRewards, checkAward };
