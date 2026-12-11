/// Store tests (stage 1a): award.json round-trip on a stub message, the expired-URL retry, and pointer helpers.
/// No Discord connection: the message, channel and client are stubs, and fetch is mocked per test.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');

const store = require('../../utilities/awards/store.js');

// Fake but valid-looking Discord ids (snowflakes are 17-20 digits)
const CHANNEL_ID = '111111111111111111';
const MESSAGE_ID = '222222222222222222';

///
/// Stub CDN + message. Each attachment gets a new URL, like Discord's signed URLs. `cdn.expire(url)` makes a URL
/// answer 403 until the message is refetched, which issues new URLs for its attachments.
///
function makeCdn()
{
	const files = new Map();	// url → { status, body }
	let next = 0;				// Counter that makes every URL unique
	return {
		files,
		// Store a file body under a brand-new URL and return the URL
		put(body) { const url = `https://cdn.test/${++next}/award.json`; files.set(url, { status: 200, body }); return url; },
		// Make a URL answer 403, like an expired signed URL
		expire(url) { files.get(url).status = 403; },
		// Make a URL answer any other status (e.g. 500)
		fail(url, status) { files.get(url).status = status; },
		// Stands in for global fetch: returns a minimal Response with ok, status and json()
		async fetch(url)
		{
			// Unknown URLs answer 404, like a deleted file
			const file = files.get(String(url)) ?? { status: 404 };
			return { ok: file.status === 200, status: file.status, json: async () => JSON.parse(file.body) };
		},
	};
}

/// A fake discord.js Message: holds attachments, records each edit, and refetches with new URLs
function makeMessage(cdn, id = MESSAGE_ID)
{
	const message = {
		id,
		channelId: CHANNEL_ID,
		attachments: new Collection(),	// Same type discord.js uses, so store's .find works unchanged
		// Test bookkeeping: the current content/embeds/components, every edit payload, and how often it was refetched
		view: {},
		edits: [],
		fetches: 0,
		// Apply a send/edit payload the way Discord would: attachments filter, files add, the rest replaces the view
		apply(payload)
		{
			// Split the payload into the file parts and everything else (content, embeds, components)
			const { files, attachments, ...view } = payload;
			if (attachments)	// Keep only the listed attachments, like Discord
			{
				const keep = new Set(attachments.map(a => a.id ?? a));
				message.attachments = message.attachments.filter((_, key) => keep.has(key));
			}
			// Each new file is uploaded to the fake CDN and gets its own URL
			for (const file of files ?? [])
			{
				const url = cdn.put(file.attachment.toString());
				message.attachments.set(url, { id: url, name: file.name, url });
			}
			// Whatever else was sent replaces those parts of the view
			Object.assign(message.view, view);
		},
		// message.edit: record the payload for assertions, then apply it
		async edit(payload) { message.edits.push(payload); message.apply(payload); return message; },
		// message.fetch(true): the same files come back under new signed URLs
		async fetch(force)
		{
			// The store must always bypass the cache, or it would get the same expired URLs back
			assert.equal(force, true, 'refresh must bypass the cache');
			message.fetches++;
			// Re-upload each existing file body under a new URL, keeping its name
			const old = [...message.attachments.values()];
			message.attachments = new Collection();
			for (const att of old)
			{
				const url = cdn.put(cdn.files.get(att.url).body);
				message.attachments.set(url, { ...att, id: url, url });
			}
			return message;
		},
	};
	return message;
}

/// A fake channel whose send() creates a fake message from the payload
function makeChannel(cdn)
{
	return {
		sent: [],	// Every send payload, for assertions
		async send(payload) { const msg = makeMessage(cdn); msg.apply(payload); this.sent.push(payload); return msg; },
	};
}

/// A small award; the store doesn't validate (parse is a hook), so a partial one is enough
function sampleAward()
{
	return { schemaVersion: 1, id: null, type: 'scene', status: 'pending', participants: [{ user: 'u1', mult: 1.5 }] };
}

/// Per-test setup: a fresh CDN, with global fetch mocked to it (node:test restores it after the test)
function setup(t)
{
	const cdn = makeCdn();
	t.mock.method(globalThis, 'fetch', cdn.fetch);
	return cdn;
}

/// Every award.json attachment on a message (there should only ever be one)
function awardAttachments(message)
{
	return [...message.attachments.values()].filter(a => a.name === store.FILE);
}

// ── CRUD ────────────────────────────────────────────────────────────────

test('create → read round-trips the award and uses the message id as the award id', async (t) => {
	const cdn = setup(t);
	const channel = makeChannel(cdn);
	const view = { embeds: [{ title: 'Scene' }], components: [] };

	// Create: the view and award.json go out in one send
	const message = await store.create(channel, sampleAward(), view);
	assert.deepEqual(channel.sent[0].embeds, view.embeds, 'view is sent with the file');
	assert.equal(awardAttachments(message).length, 1);

	// Read it back: same data, and the id is the message's id
	const award = await store.read(message);
	assert.equal(award.id, message.id);
	assert.deepEqual(award.participants, sampleAward().participants);
	assert.equal(store.hasAward(message), true);
});

test('write swaps award.json and the view in one edit, leaving exactly one copy', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward(), { embeds: [{ title: 'v1' }] });

	// Change the award and write it back with a new view
	const award = await store.read(message);
	award.status = 'approved';
	await store.write(message, award, { embeds: [{ title: 'v2' }], components: [{ type: 1 }] });

	// Exactly one edit, which drops the old file and attaches the new one together with the new embed
	assert.equal(message.edits.length, 1, 'one edit call');
	const edit = message.edits[0];
	assert.deepEqual(edit.attachments, [], 'old attachment dropped in the same call');
	assert.equal(edit.files.length, 1);
	assert.deepEqual(edit.embeds, [{ title: 'v2' }]);
	assert.equal(awardAttachments(message).length, 1, 'never two award.json files');

	// Reading again returns the changed data
	const again = await store.read(message);
	assert.equal(again.status, 'approved');
	assert.equal(again.id, MESSAGE_ID);
});

test('write stores the real message id in the JSON', async (t) => {
	const cdn = setup(t);
	const message = makeMessage(cdn);
	// Write an award that carries a wrong id
	await store.write(message, { ...sampleAward(), id: 'stale' });
	// Look at the raw uploaded file (not through read, which would fix the id anyway)
	const raw = JSON.parse(cdn.files.get(awardAttachments(message)[0].url).body);
	assert.equal(raw.id, MESSAGE_ID);
});

test('read overrides a stored id with the real message id', async (t) => {
	const cdn = setup(t);
	const message = makeMessage(cdn);
	// Attach a file directly (bypassing write) whose stored id is wrong
	message.apply({ files: [{ name: store.FILE, attachment: Buffer.from(JSON.stringify({ ...sampleAward(), id: '999' })) }] });
	assert.equal((await store.read(message)).id, MESSAGE_ID);
});

test('read runs the parse hook', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward());
	// A parse hook that marks the result, so we can see it ran
	const award = await store.read(message, { parse: (json) => ({ ...json, parsed: true }) });
	assert.equal(award.parsed, true);
});

test('remove drops award.json', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward());
	// Remove the file, passing a view change in the same edit
	await store.remove(message, { components: [] });
	assert.equal(store.hasAward(message), false);
	assert.deepEqual(message.edits[0].components, []);
	// With the file gone, reading is an error
	await assert.rejects(store.read(message), { code: 'STORE_NO_DATA' });
});

// ── Read failures ───────────────────────────────────────────────────────

test('read with no award.json throws STORE_NO_DATA (no legacy reader)', async (t) => {
	setup(t);
	// A message that never had an award attached
	const message = makeMessage(makeCdn());
	await assert.rejects(store.read(message), { code: 'STORE_NO_DATA' });
	assert.equal(store.hasAward(message), false);
});

test('an expired URL is retried once on a refetched message', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward());
	// Expire the current URL; refetching the message will issue a working one
	cdn.expire(awardAttachments(message)[0].url);

	// Read succeeds after exactly one refetch
	const award = await store.read(message);
	assert.equal(message.fetches, 1);
	assert.equal(award.type, 'scene');
});

test('a URL that stays expired throws STORE_READ after one retry', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward());
	cdn.expire(awardAttachments(message)[0].url);
	// Make refetch return the same message with the same (still expired) URL
	t.mock.method(message, 'fetch', async () => { message.fetches++; return message; });

	// It gives up after one retry, reporting the status and ids
	await assert.rejects(store.read(message), { code: 'STORE_READ', cause: { status: 403, channel: CHANNEL_ID, message: MESSAGE_ID } });
	assert.equal(message.fetches, 1);
});

test('a server error is not retried', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward());
	// A 500 isn't an expired URL, so a new URL wouldn't help
	cdn.fail(awardAttachments(message)[0].url, 500);

	await assert.rejects(store.read(message), { code: 'STORE_READ' });
	assert.equal(message.fetches, 0);	// No refetch
});

// ── Pointers ────────────────────────────────────────────────────────────

test('pointer encode/decode round-trips and fits a customId', () => {
	// Encode from a message-like object and decode it back
	const p = store.pointer.encode({ channelId: CHANNEL_ID, id: MESSAGE_ID });
	assert.equal(p, `${CHANNEL_ID}-${MESSAGE_ID}`);
	assert.deepEqual(store.pointer.decode(p), { channelId: CHANNEL_ID, messageId: MESSAGE_ID });

	// Worst case: the longest command name we use and two 20-digit ids must stay within Discord's 100 characters
	const customId = `scenedev.assign:${store.pointer.fromIds('12345678901234567890', '12345678901234567890')}`;
	assert.ok(customId.length <= 100, `${customId.length} chars`);
});

test('pointer.fromCustomId returns the part after the first colon, or null', () => {
	// With a pointer, without one, and with no customId at all
	assert.equal(store.pointer.fromCustomId(`scene.assign:${CHANNEL_ID}-${MESSAGE_ID}`), `${CHANNEL_ID}-${MESSAGE_ID}`);
	assert.equal(store.pointer.fromCustomId('scene.approve'), null);
	assert.equal(store.pointer.fromCustomId(undefined), null);
});

// One test per malformed pointer: empty, not numeric, missing half, extra part, non-numeric channel, null
for (const bad of ['', 'abc', `${CHANNEL_ID}`, `${CHANNEL_ID}-`, `${CHANNEL_ID}-${MESSAGE_ID}-1`, `x-${MESSAGE_ID}`, null])
{
	test(`pointer.decode rejects ${JSON.stringify(bad)}`, () => {
		assert.throws(() => store.pointer.decode(bad), { code: 'STORE_BAD_POINTER' });
	});
}

test('pointer.fromIds rejects non-snowflakes', () => {
	// A missing message id, and a channel id that isn't all digits
	assert.throws(() => store.pointer.fromIds(CHANNEL_ID, undefined), { code: 'STORE_BAD_POINTER' });
	assert.throws(() => store.pointer.fromIds('1-2', MESSAGE_ID), { code: 'STORE_BAD_POINTER' });
});

test('pointer.resolve fetches the message with force so the URL is fresh', async () => {
	// A fake client that knows one channel, which knows one message; it records each message fetch's options
	const calls = [];
	const message = { id: MESSAGE_ID };
	const client = {
		channels: {
			fetch: async (id) => (id === CHANNEL_ID
				? { messages: { fetch: async (opts) => { calls.push(opts); return opts.message === MESSAGE_ID ? message : null; } } }
				: null),
		},
	};

	// Found, and fetched with force: true
	assert.equal(await store.pointer.resolve(client, `${CHANNEL_ID}-${MESSAGE_ID}`), message);
	assert.deepEqual(calls[0], { message: MESSAGE_ID, force: true });

	// Unknown message in a known channel, then an unknown channel: both STORE_NO_MESSAGE
	await assert.rejects(store.pointer.resolve(client, `${CHANNEL_ID}-333333333333333333`), { code: 'STORE_NO_MESSAGE' });
	await assert.rejects(store.pointer.resolve(client, `333333333333333333-${MESSAGE_ID}`), { code: 'STORE_NO_MESSAGE' });
});
