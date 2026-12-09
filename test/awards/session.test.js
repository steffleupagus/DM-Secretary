/// Tests for utilities/awards/session.js: the award session record, its status changes, and saving it as a
/// session.json attachment on the DM approval message. Discord is faked with an in-memory message.
///
/// Run with `npm test`. Each `test(...)` block is one scenario; `assert` lines are the expected results.

const test = require('node:test');
const assert = require('node:assert/strict');

const Session = require('../../utilities/awards/session.js');

/// A stand-in for a discord.js Message that keeps its attachments in memory.
/// - message.edit({ attachments, files }) works like Discord's: `attachments` is the list to keep, `files` are added
/// - channel.send(payload) "posts" the message
/// - fetchJson(url) downloads an attachment, standing in for fetching its Discord CDN link
/// - message.edits counts how many times the message was edited
function fakeMessage(id = '111') {
	const blobs = new Map();	// Attachment URL → file contents
	let next = 0;
	const message = {
		id,
		url: `https://discord.com/channels/1/2/${id}`,
		attachments: new Map(),
		edits: 0,
		async fetch() { return message; },
		async edit({ attachments, files = [] }) {
			++message.edits;
			if (attachments) message.attachments = new Map(attachments.map(a => [a.id, a]));
			for (const file of files) {
				const url = `mem://${id}/${++next}`;
				blobs.set(url, file.attachment.toString());
				message.attachments.set(`a${next}`, { id: `a${next}`, name: file.name, url });
			}
			return message;
		},
	};
	const fetchJson = async (url) => JSON.parse(blobs.get(url));
	const channel = { async send(payload) { await message.edit(payload); return message; } };
	return { message, channel, fetchJson };
}

const at = 1765200000;	// A fixed time (Unix seconds) so results don't depend on the clock

// A new session has the expected starting shape, and its first history entry records who started it
test('a new session starts gathering, with history and Unix-second times', () => {
	const session = Session.createSession({ type: 'duel', channel: 'c1', startedBy: 'u1', at });
	assert.equal(session.status, 'gathering');
	assert.equal(session.schemaVersion, Session.SCHEMA_VERSION);
	assert.equal(session.version, 0, 'not saved yet');
	assert.deepEqual(session.channels, ['c1'], 'a single channel becomes a group of one');
	assert.equal(session.loggedAt, at);
	assert.deepEqual(session.history, [{ at, by: 'u1', action: 'create', from: null, to: 'gathering' }]);
	assert.throws(() => Session.createSession({ type: 'quest' }), { code: 'BAD_TYPE' }, 'only duel, scene and table');
});

// Walks a session through approve → undo → reject → undo; each move adds a history entry,
// and moves the plan doesn't allow are refused
test('status transitions follow the plan and are recorded', () => {
	const session = Session.createSession({ type: 'scene', at });
	for (const to of ['awaiting_players', 'awaiting_dm', 'approved', 'awaiting_dm', 'rejected', 'awaiting_dm'])
		Session.transition(session, to, 'dm', { at });
	assert.equal(session.status, 'awaiting_dm');
	assert.equal(session.history.length, 7, 'the create entry plus six moves');
	assert.deepEqual(session.history[3], { at, by: 'dm', action: 'status', from: 'awaiting_dm', to: 'approved' });

	assert.throws(() => Session.transition(session, 'gathering'), { code: 'BAD_TRANSITION' }, 'can\'t go back to gathering');
	assert.throws(() => Session.transition(session, 'done'), { code: 'BAD_STATUS' }, 'not a status at all');
	Session.transition(session, 'cancelled');
	assert.throws(() => Session.transition(session, 'awaiting_dm'), { code: 'BAD_TRANSITION' }, 'cancelled is final');
});

// Normally players confirm before the DMs see it. An auto-closed session (thread archived) has nobody
// to ask, so only it may jump straight from gathering to the DMs.
test('only an auto-closed session skips player confirmation', () => {
	const manual = Session.createSession({ type: 'scene', at });
	assert.throws(() => Session.transition(manual, 'awaiting_dm'), { code: 'BAD_TRANSITION' });
	const auto = Session.createSession({ type: 'scene', trigger: 'archive', auto: true, at });
	Session.transition(auto, 'awaiting_dm');
	assert.equal(auto.status, 'awaiting_dm');
});

// The full save cycle: post the approval message with session.json, read it back,
// change it, save again, and read the change back
test('post, read and update round-trip through the attachment', async () => {
	const { message, channel, fetchJson } = fakeMessage('900');
	const session = Session.createSession({ type: 'duel', at });
	session.rewards.push({ user: 'u1', char: 'Alpha', kind: 'xp', calculated: 300, override: null, final: 300, calc: { mult: 0.6 } });

	// Posting gives the session its id (the message id) and its first saved version
	await Session.post(channel, session, { content: 'approval' });
	assert.equal(session.id, '900');
	assert.equal(session.version, 1);
	assert.equal(session.messages.dmApproval, message.url);

	// Reading it back gives the same data
	const read = await Session.read(message, { fetchJson });
	assert.equal(read.id, '900');
	assert.deepEqual(read.rewards, session.rewards);
	assert.equal(read.version, 1);

	// A DM adds a comment and it's saved; the old file is replaced, not kept alongside
	read.comments.push({ by: 'dm', at, text: 'Looks right' });
	await Session.update(message, read, { content: 'edited' }, { fetchJson });
	assert.equal(read.version, 2);
	const files = [...message.attachments.values()].filter(a => a.name === Session.FILE_NAME);
	assert.equal(files.length, 1, 'exactly one session.json after an update');
	const again = await Session.read(message, { fetchJson });
	assert.equal(again.version, 2);
	assert.equal(again.comments[0].text, 'Looks right');
});

// The id comes from the message the file is attached to, so the file itself doesn't repeat it
test('the file does not store the message id', async () => {
	const session = { ...Session.createSession({ type: 'duel', at }), id: '42' };
	const stored = JSON.parse(Session.toFile(session).attachment.toString());
	assert.equal('id' in stored, false);
});

// Two handlers read the same version; the first saves. The second's copy is now out of date,
// so its save is refused instead of silently undoing the first one's change.
test('a stale copy cannot overwrite a newer save', async () => {
	const { message, channel, fetchJson } = fakeMessage();
	await Session.post(channel, Session.createSession({ type: 'scene', at }));

	const first = await Session.read(message, { fetchJson });
	const second = await Session.read(message, { fetchJson });
	await Session.update(message, first, {}, { fetchJson });
	await assert.rejects(Session.update(message, second, {}, { fetchJson }), { code: 'VERSION_CONFLICT' });
	assert.equal(second.version, 1, 'a rejected update leaves the version alone');
	assert.equal((await Session.read(message, { fetchJson })).version, 2, 'the first save is what\'s stored');
});

// Inside a button click the bot edits through interaction.editReply instead of message.edit;
// update() accepts that as its `edit` option
test('update can go through interaction.editReply', async () => {
	const { message, channel, fetchJson } = fakeMessage();
	await Session.post(channel, Session.createSession({ type: 'duel', at }));
	const session = await Session.read(message, { fetchJson });
	let used = false;
	await Session.update(message, session, {}, { fetchJson, edit: (payload) => { used = true; return message.edit(payload); } });
	assert.ok(used, 'the given edit function was used');
});

// If Discord rejects the post, the session must not look saved
test('a failed send leaves the version unchanged', async () => {
	const session = Session.createSession({ type: 'duel', at });
	await assert.rejects(Session.post({ send: async () => { throw new Error('Discord down'); } }, session));
	assert.equal(session.version, 0);
});

// A message with no session.json reads as "no session"; remove() takes the file off (for cancelled sessions)
test('read returns null without a file; remove drops the file', async () => {
	const { message, channel, fetchJson } = fakeMessage();
	assert.equal(await Session.read(message, { fetchJson }), null);
	await Session.post(channel, Session.createSession({ type: 'duel', at }));
	await Session.remove(message);
	assert.equal(await Session.read(message, { fetchJson }), null);
});

// Some other JSON file, or a session.json saved by a newer version of the bot, is refused rather than misread
test('files that are not sessions, or are from a newer schema, are refused', () => {
	assert.throws(() => Session.upgrade({ chars: [] }), { code: 'BAD_FILE' });
	assert.throws(() => Session.upgrade({ schemaVersion: Session.SCHEMA_VERSION + 1 }), { code: 'NEWER_SCHEMA' });
});
