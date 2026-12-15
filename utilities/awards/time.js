///
/// Days for the daily cap. A day ends at midnight on the bot's server clock, the same clock the old cap and the
/// "Logged at (server time)" footers use (Utils.getDate). This is the only file that works days out.
///
/// The new code keeps real times, in milliseconds. The old duel code keeps times moved onto the server clock instead
/// (logDate), so fromServerClock and toServerClock turn one into the other where the two meet.
///
const Utils = require('../utilFuncs.js');

/// One day in milliseconds, for counting whole days between two dates
const DAY_MS = 24 * 60 * 60 * 1000;

/// Throw unless a time is in milliseconds, because a time in seconds would silently give a day in 1970
function checkMs(ms)
{
	// Any time in milliseconds since 2001 is at least 1e12. One in seconds is about 1.7e9 today
	if (!Number.isFinite(ms) || ms < 1e12)
		throw new TypeError(`Expected a time in milliseconds, got ${ms}`);
	return ms;
}

/// A real time moved onto the server clock: its date and hours read the server's time of day
function toServerClock(ms)
{
	return Utils.getDate(checkMs(ms)).getTime();
}

/// A time on the server clock back to the real time, for times the old duel code made (logDate)
function fromServerClock(serverMs)
{
	// How far the server clock is from the real time. It is the same all day, except when the clocks change
	return serverMs - (toServerClock(serverMs) - serverMs);
}

///
/// The day a real time falls on, on the server clock, as 'YYYY-MM-DD'. The cap record keeps its usage under these
///
function dayKey(ms = Date.now())
{
	const d = new Date(toServerClock(ms));
	const pad = (n) => String(n).padStart(2, '0');
	// The moved time's date reads the server's day, the same way Utils.formatDate reads it
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

///
/// When the cap resets after a real time: the next midnight on the server clock, as a real time
///
function nextReset(ms = Date.now())
{
	const d = new Date(toServerClock(ms));
	// The next midnight on the server clock. A day past the end of the month rolls over, so the 31st + 1 is the 1st
	const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
	return fromServerClock(midnight);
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

module.exports = { dayKey, nextReset, age, toServerClock, fromServerClock };
