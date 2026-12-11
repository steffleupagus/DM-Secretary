///
/// Day boundaries for caps and the ledger (plan §5, §7, §16.7).
/// The cap day resets at the host's local midnight (TIME.ZONE = 'local'). This is the ONLY place that computes it.
/// All timestamps are ms. A day key is 'YYYY-MM-DD' in host-local time.
///

/// Matches a day key and captures year, month and day
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/// Two-digit zero padding for months and days (3 → '03')
function pad(n)
{
	// Left-pad with '0' to two characters
	return String(n).padStart(2, '0');
}

/// Throw unless ts is a ms timestamp (catches luxon/unix seconds passed by mistake)
function assertMs(ts)
{
	// Any real ms timestamp since 2001 is ≥ 1e12; a seconds timestamp today is about 1.7e9
	if (!Number.isFinite(ts) || ts < 1e12)
		throw new TypeError(`Expected a ms timestamp, got ${ts}`);
	return ts;
}

/// Host-local day key of a ms timestamp: 'YYYY-MM-DD'
function dayKey(ts = Date.now())
{
	// getFullYear/getMonth/getDate read the host's local time zone, so the day changes at local midnight
	const d = new Date(assertMs(ts));
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/// 'YYYY-MM-DD' → { y, m (1-12), d }, or throws
function parseKey(key)
{
	// String() so null/undefined fail the match instead of throwing a different error
	const match = DAY_KEY.exec(String(key));
	if (!match)
		throw new TypeError(`Bad day key: ${key}`);
	// Unary + turns the captured strings into numbers
	return { y: +match[1], m: +match[2], d: +match[3] };
}

/// True if key looks like a day key
function isDayKey(key)
{
	// Format check only: '2026-02-31' passes (the ledger only ever stores keys made by dayKey)
	return DAY_KEY.test(String(key));
}

/// ms of the host-local midnight that starts the given day
function dayStart(key)
{
	const { y, m, d } = parseKey(key);
	// new Date(y, monthIndex, d) is local midnight; Date months are 0-based, hence m - 1
	return new Date(y, m - 1, d).getTime();
}

/// ms of the next host-local midnight after ts (the next cap reset). DST-safe: built from calendar fields.
function nextReset(ts = Date.now())
{
	// Day + 1 at 00:00 local. Adding 24 h instead would be wrong on the 23 h and 25 h DST days.
	// Date rolls an out-of-range day over, so the 31st + 1 becomes the 1st of the next month.
	const d = new Date(assertMs(ts));
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

/// Whole calendar days from key a to key b (b − a). Uses UTC on the calendar fields, so DST never skews it.
function daysBetween(a, b)
{
	// Both keys as numbers (throws on a bad key)
	const pa = parseKey(a), pb = parseKey(b);
	// UTC days are always exactly 86 400 000 ms, so the division is exact; round guards float noise
	return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86_400_000);
}

/// The day key n days after key (n may be negative)
function addDays(key, n)
{
	const { y, m, d } = parseKey(key);
	// Do the calendar maths in UTC (no DST), letting Date roll over months and years, then read it back in UTC
	const date = new Date(Date.UTC(y, m - 1, d + n));
	return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/// True if key is within the last `days` days counting today (today = 0 days old). Future keys count as inside.
/// The ledger uses this to decide which close days to keep (TIME.LEDGER_DAYS).
function inWindow(key, days, now = Date.now())
{
	// Age in days of `key` relative to today's key; a future key has a negative age
	return daysBetween(key, dayKey(now)) < days;
}

/// Public surface. pad, assertMs and parseKey stay private.
module.exports = { dayKey, isDayKey, dayStart, nextReset, daysBetween, addDays, inWindow };
