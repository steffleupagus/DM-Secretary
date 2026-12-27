///
/// Days for the daily cap. A day ends at midnight on the cap's clock: UTC moved by TIME.OFFSET, which is 0 now, so midnight UTC. It is a
/// fixed offset, so the host's time zone can't move the reset. This is the only file that works days out.
///
/// The award code keeps real times, in milliseconds. funcsDuel.js keeps times moved onto its own server clock instead (logDate, from
/// Utils.getDate), so fromServerClock and toServerClock turn one into the other where the two meet. On Replit that clock is
/// 6 hours behind UTC, so the time in a duel post's footer can be on another date than its cap day.
///
const { LEDGER, TIME } = require('./constants.js');
const Utils = require('../utilFuncs.js');

/// One day in milliseconds, for counting whole days between two dates
const DAY_MS = 24 * 60 * 60 * 1000;

/// Throw unless a time is in milliseconds, because a time in seconds would silently give a day in 1970
function requireMilliseconds(ms)
{
	// Any time in milliseconds since 2001 is at least 1e12. One in seconds is about 1.7e9 today
	if (!Number.isFinite(ms) || ms < 1e12)
		throw new TypeError(`Expected a time in milliseconds, got ${ms}`);
	return ms;
}

/// A real time moved onto funcsDuel.js's server clock: its date and hours read the server's time of day
function toServerClock(ms)
{
	return Utils.getDate(requireMilliseconds(ms)).getTime();
}

/// A time on funcsDuel.js's server clock back to the real time, for times it made (logDate)
function fromServerClock(serverMs)
{
	// How far the server clock is from the real time. It is the same all day, except when the clocks change
	return serverMs - (toServerClock(serverMs) - serverMs);
}

///
/// The day a real time falls on, on the cap's clock, as 'YYYY-MM-DD'. The cap record keeps its usage under these
///
function getDayKey(ms = Date.now())
{
	// Moved by the offset, the UTC date is the cap clock's date, whatever the host's time zone
	const d = new Date(requireMilliseconds(ms) + TIME.OFFSET);
	const pad = (n) => String(n).padStart(2, '0');
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

///
/// When the cap resets after a real time: the next midnight on the cap's clock, as a real time
///
function getNextCapReset(ms = Date.now())
{
	const [y, m, d] = getDayKey(ms).split('-').map(Number);
	// The next midnight on the cap's clock. A day past the end of the month rolls over, so the 31st + 1 is the 1st
	return Date.UTC(y, m - 1, d + 1) - TIME.OFFSET;
}

///
/// Until when players can choose who gets the exp of an NPC or a Level 20: the reset at which the day of their session is LEDGER.DAYS_KEPT days old. The
/// nightly clean-up would clear the day then
/// @closedAt: When the session was closed (ms), however late it was approved
///
function getChoiceDeadline(closedAt)
{
	// The next reset makes the day 1 day old
	return getNextCapReset(closedAt) + (LEDGER.DAYS_KEPT - 1) * DAY_MS;
}

///
/// How many days old a day is: 0 for today, 1 for yesterday. A day in the future is less than 0
///
function getCapDayAge(key, now = Date.now())
{
	// Both days as midnight UTC, where every day is exactly as long
	const utc = (k) => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); };
	return Math.round((utc(getDayKey(now)) - utc(key)) / DAY_MS);
}

///
/// A cap day ('YYYY-MM-DD') as read in DEV's Day Back reply, such as "Dec 14". Written out as text rather than a Discord timestamp, which
/// would show the date in each player's own time zone, and so the day before for some of them
///
function formatCapDay(key)
{
	const [y, m, d] = key.split('-').map(Number);
	// Read in UTC, where Date.UTC puts the day, so the host's time zone can't change it
	return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

module.exports = { DAY_MS, getDayKey, formatCapDay, getNextCapReset, getChoiceDeadline, getCapDayAge, toServerClock, fromServerClock };
