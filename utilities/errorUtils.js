///
/// Turns a thrown value into text that says what went wrong and where.
/// Needed most for discord.js's builders (embeds, buttons): their validation errors only say "Received one or more errors",
/// and keep the field and the value that failed in a nested `errors` list.
///
const path = require('path');
const util = require('util');

/// The bot's own folder, to pick its files out of a stack trace
const ROOT = path.resolve(__dirname, '..') + path.sep;

/// How much to show, so that the text fits in a Discord message (2000 characters) with room for what goes around it
const MAX = {
	VALUE:	120,	// characters of a rejected value
	REASONS: 8,		// nested errors listed
	FRAMES:	4,		// stack trace lines
	TEXT:	1500	// characters in total
}

/// Shorten text to max characters, ending in "..." if any were cut
function clip(text, max)
{
	return text.length > max ? text.slice(0, max - 3) + '...' : text;
}

/// A rejected value as text. Strings get their full length too, because being too long is the usual reason
function describeValue(value)
{
	const text = clip(util.inspect(value, { depth: 1, breakLength: Infinity, maxStringLength: MAX.VALUE }), MAX.VALUE);
	return typeof value === 'string' ? `${text} (${value.length} characters)` : text;
}

///
/// Every actual reason inside an error, one line each: "0.value: Invalid string length | expected: ... | given: ..."
/// @error: The thrown value. Its `errors` list, if any, holds errors or [property, error] pairs, which can nest further
/// @keys: The properties that led here, outermost first (array positions count from 0)
///
function listReasons(error, keys=[])
{
	const nested = error?.errors;
	if (Array.isArray(nested) && nested.length > 0)
		return nested.flatMap(entry => Array.isArray(entry)
			? listReasons(entry[1], [...keys, String(entry[0])])
			: listReasons(entry, keys));

	// Not everything thrown here is an Error: EmbedPaginator and messageUtils throw plain strings
	let reason = String(error?.message ?? error);
	// Builders word the rule as a string ("expected.length <= 1024"), so it needs no quotes or length
	if (error?.expected !== undefined)
		reason += ` | expected: ${typeof error.expected === 'string' ? error.expected : describeValue(error.expected)}`;
	// `in` rather than a comparison, because an undefined value is itself a common reason
	if (error instanceof Error && 'given' in error)
		reason += ` | given: ${describeValue(error.given)}`;
	return [keys.length > 0 ? `${keys.join('.')}: ${reason}` : reason];
}

/// The bot's own lines of the stack trace, innermost first. Empty for anything thrown without a stack, like a string
function listFrames(error)
{
	return String(error?.stack ?? '').split('\n')
		.filter(line => /^\s*at /.test(line) && line.includes(ROOT) && !line.includes('node_modules'))
		.slice(0, MAX.FRAMES)
		.map(line => line.trim().replace(ROOT, ''));
}

///
/// Describe any thrown value: its message, each nested reason, and where in the bot it happened.
/// Plain text, meant to be shown in a code block.
///
function describeError(error)
{
	const lines = [String(error?.message ?? error)];

	const reasons = listReasons(error);
	// An error with nothing nested is its own only reason. Don't repeat it unless there is more to say
	if (reasons.length > 1 || reasons[0] !== lines[0])
		lines.push(...reasons.slice(0, MAX.REASONS).map(reason => `- ${reason}`));
	if (reasons.length > MAX.REASONS)
		lines.push(`- ...and ${reasons.length - MAX.REASONS} more`);

	lines.push(...listFrames(error));
	// ``` would end the code block early
	return clip(lines.join('\n').replaceAll('```', "'''"), MAX.TEXT);
}

module.exports = { describeError }
