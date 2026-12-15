///
/// Days for the daily cap. A day ends at the host's local midnight, as it does for the old cap today.
/// This is the only file that works days out. Every time is in milliseconds.
///

/// One day in milliseconds, for counting whole days between two dates
const DAY_MS = 24 * 60 * 60 * 1000;

///
/// The day a time falls on, as 'YYYY-MM-DD' in the host's local time. The cap record keeps its usage under these.
/// Throws if the time isn't in milliseconds, because a time in seconds would silently give a day in 1970
///
function dayKey(ms = Date.now())
{
	// Any time in milliseconds since 2001 is at least 1e12. One in seconds is about 1.7e9 today
	if (!Number.isFinite(ms) || ms < 1e12)
		throw new TypeError(`Expected a time in milliseconds, got ${ms}`);
	const d = new Date(ms);
	const pad = (n) => String(n).padStart(2, '0');
	// getFullYear, getMonth and getDate read the host's local time, so the day changes at local midnight
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

///
/// When the cap resets after a time: the next local midnight.
/// Built from the date rather than by adding 24 hours, which would be wrong on the days the clocks change
///
function nextReset(ms = Date.now())
{
	// dayKey checks that the time is in milliseconds
	const [y, m, d] = dayKey(ms).split('-').map(Number);
	// A day past the end of the month rolls over, so the 31st + 1 is the 1st of the next month
	return new Date(y, m - 1, d + 1).getTime();
}

///
/// How many days old a day is: 0 for today, 1 for yesterday. A day in the future is less than 0
///
function age(key, now = Date.now())
{
	// Both days as midnight UTC, where every day is exactly as long, so the clock changes can't skew the count
	const utc = (k) => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); };
	return Math.round((utc(dayKey(now)) - utc(key)) / DAY_MS);
}

module.exports = { dayKey, nextReset, age };
