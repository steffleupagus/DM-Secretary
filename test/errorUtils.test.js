/// describeError tests: the text must name what failed, not just repeat a builder's "Received one or more errors".
const test = require('node:test');
const assert = require('node:assert/strict');
const { EmbedBuilder } = require('discord.js');

const { describeError } = require('../utilities/errorUtils.js');

/// Run fn and return what it throws
function caught(fn)
{
	try { fn(); }
	catch (err) { return err; }
	throw new Error('Expected it to throw');
}

test('a builder error names the field, the value and its length', () => {
	// The real validator, so that a discord.js update that changes its errors shows up here
	const err = caught(() => new EmbedBuilder().addFields([{ name: 'Data', value: 'x'.repeat(1025) }]));
	const text = describeError(err);
	// Which field: the first one's value
	assert.match(text, /0\.value: /);
	// Why: the length, without the whole value
	assert.match(text, /\(1025 characters\)/);
	assert.ok(!text.includes('x'.repeat(200)));
	// Where: this file, not the library's
	assert.match(text, /errorUtils\.test\.js:\d+/);
	assert.ok(!text.includes('node_modules'));
});

test('a plain error is not repeated', () => {
	const lines = describeError(new Error('Broken')).split('\n');
	assert.equal(lines.filter(line => line.includes('Broken')).length, 1);
});

test('strings and empty values can be thrown too', () => {
	// EmbedPaginator throws strings, which have no message or stack
	assert.equal(describeError('Too large'), 'Too large');
	assert.equal(describeError(undefined), 'undefined');
});

test('the text always fits in a message and in a code block', () => {
	const text = describeError(new Error('```' + 'y'.repeat(5000)));
	assert.ok(text.length <= 1500);
	assert.ok(!text.includes('```'));
});
