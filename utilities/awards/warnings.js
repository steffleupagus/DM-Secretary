/// Shared warning catalogue: every flag an award can raise for the DMs, whatever its type.
/// A warning in session.warnings is { code, user, char, detail }. Severity decides its effect:
/// - info:  listed
/// - warn:  listed, and the DM message turns the warning colour
/// - block: listed, and Approve stays disabled until a DM fixes the cause with an edit
/// `player` is the text players see; null means players don't see it.

const SEVERITY = Object.freeze({ INFO: 'info', WARN: 'warn', BLOCK: 'block' });

const who = (w) => [w.char ? `\`${w.char}\`` : null, w.user ? `<@${w.user}>` : null].filter(x => x).join(' ');
const withDetail = (text, w) => w.detail ? `${text} (${w.detail})` : text;

const CATALOGUE = Object.freeze({
	AUTO_CLOSED:				{ severity: 'warn',  name: 'Auto-closed',
								  dm: () => `The thread was archived, so no player confirmed. Check the automatic decisions below.`, player: null },
	CLOSED_BY_NON_PARTICIPANT:	{ severity: 'warn',  name: 'Closed by non-participant',
								  dm: (w) => withDetail(`Closed by <@${w.user}>, who has no character in this award`, w), player: null },
	FORCE_CLOSED:				{ severity: 'warn',  name: 'Force-closed',
								  dm: (w) => withDetail(`Closed from the context menu; roleplay checks were skipped`, w), player: null },
	NO_PLAYER:					{ severity: 'warn',  name: 'No player',
								  dm: (w) => `Could not identify the player for \`${w.char}\``, player: null },
	NO_LEVEL:					{ severity: 'warn',  name: 'No level',
								  dm: (w) => `${who(w)} has no level record`,
								  player: (w) => `${who(w)} has no level record. You may need to run \`!setup\`. Companions, summons and shapeshifts can be ignored.` },
	NEED_MORE_RP:				{ severity: 'warn',  name: 'Insufficient RP',
								  dm: (w) => withDetail(`${who(w)}`, w),
								  player: (w) => withDetail(`${who(w)}: roleplay was insufficient. Add more roleplay and run the command again.`, w) },
	SAME_CHAR_TWO_USERS:		{ severity: 'warn',  name: 'Same character, two users',
								  dm: (w) => withDetail(`\`${w.char}\` was posted by more than one user`, w), player: null },
	LOW_MATCH:					{ severity: 'warn',  name: 'Low name match',
								  dm: (w) => withDetail(`${who(w)}`, w), player: null },
	SKIPPED:					{ severity: 'info',  name: 'Skipped',
								  dm: (w) => withDetail(`${who(w)} was skipped`, w), player: null },
	SOLO_SESSION:				{ severity: 'info',  name: 'Solo',
								  dm: () => `Only one player took part`, player: null },
	NOT_ON_ROSTER:				{ severity: 'warn',  name: 'Not on roster',
								  dm: (w) => `${who(w)} is not on the table's roster`, player: null },
	CAP_OVERFLOW:				{ severity: 'info',  name: 'Daily cap',
								  dm: (w) => withDetail(`${who(w)} reached the daily cap`, w), player: null },
	STALE_DAY:					{ severity: 'info',  name: 'Old award',
								  dm: (w) => withDetail(`Logged more than a week before approval, so earlier awards that day may not have been counted`, w), player: null },
	PAIRED_GROUP:				{ severity: 'info',  name: 'Paired channels',
								  dm: (w) => withDetail(`Combined roleplay from paired channels`, w), player: null },
	PAIRED_CHANNEL_MISSING:		{ severity: 'warn',  name: 'Paired channel missing',
								  dm: (w) => withDetail(`A paired channel could not be read`, w), player: null },
	// Duel checks, carried over from the Committed refactor
	USER_GROUP:					{ severity: 'warn',  name: 'Auto group',
								  dm: () => `Characters played by the same user are auto-grouped.`, player: null },
	MANUAL_GROUP:				{ severity: 'warn',  name: 'Manual groups',
								  dm: (w) => withDetail(`Groups manually modified`, w), player: null },
	NO_HITPOINTS:				{ severity: 'warn',  name: 'No HP',
								  dm: (w) => `\`${w.char}\` had no HP value`, player: null },
	NO_VALID_USER:				{ severity: 'warn',  name: 'Invalid player',
								  dm: (w) => `${who(w)} was flagged`, player: null },
	NO_VALID_CHAR:				{ severity: 'warn',  name: 'No character',
								  dm: (w) => `${who(w)} has no valid character in this duel`,
								  player: (w) => `${who(w)} has no valid character in this duel.` },
	USER_PARTICIPANTS:			{ severity: 'warn',  name: 'Participants',
								  dm: () => `Requires two or more players.`, player: () => `Requires two or more players.` },
	CHAR_PARTICIPANTS:			{ severity: 'warn',  name: 'Participants',
								  dm: () => `Requires two or more characters.`, player: () => `Requires two or more characters.` },
	INVALID_CHARS:				{ severity: 'warn',  name: 'Invalid characters',
								  dm: () => `Found invalid characters.`, player: null },
	INVALID_OUTCOME:			{ severity: 'block', name: 'Invalid outcome',
								  dm: (w) => w.detail ?? `Duel ended without a clear conclusion. Set it with Edit > Outcome.`,
								  player: (w) => w.detail ?? `Duel ended without a clear conclusion.` },
	MANUAL_OUTCOME:				{ severity: 'warn',  name: 'Manual outcome',
								  dm: (w) => withDetail(`Outcome set by hand`, w), player: null },
});

function entry(code) {
	const found = CATALOGUE[code];
	if (!found) throw new Error(`Unknown warning code: ${code}`);
	return found;
}

/// Add a warning, unless the same code, user and char is already there (then its detail is updated)
function add(session, code, { user = null, char = null, detail = null } = {}) {
	entry(code);
	const existing = session.warnings.find(w => w.code === code && w.user === user && w.char === char);
	if (existing) existing.detail = detail;
	else session.warnings.push({ code, user, char, detail });
	return session;
}

/// Remove warnings with this code; optionally only those matching `match(w)`
function clear(session, code, match = null) {
	session.warnings = session.warnings.filter(w => w.code !== code || (match && !match(w)));
	return session;
}

function has(session, code) { return session.warnings.some(w => w.code === code); }

function severityOf(code) { return entry(code).severity; }

/// Whether any warning blocks approval
function isBlocked(session) { return session.warnings.some(w => severityOf(w.code) === SEVERITY.BLOCK); }

/// Whether the DM message should use the warning colour
function needsAttention(session) { return session.warnings.some(w => severityOf(w.code) !== SEVERITY.INFO); }

/// Group warnings for display: [{ code, name, severity, lines: [text] }] in catalogue order
/// @audience - 'dm' (everything) or 'player' (only warnings with player text)
function grouped(session, audience = 'dm') {
	const groups = [];
	for (const code of Object.keys(CATALOGUE)) {
		const def = CATALOGUE[code];
		const text = audience === 'player' ? def.player : def.dm;
		if (!text) continue;
		const lines = session.warnings.filter(w => w.code === code).map(w => text(w));
		if (lines.length) groups.push({ code, name: def.name, severity: def.severity, lines: [...new Set(lines)] });
	}
	return groups;
}

module.exports = {
	SEVERITY,
	CATALOGUE,
	add,
	clear,
	has,
	severityOf,
	isBlocked,
	needsAttention,
	grouped,
};
