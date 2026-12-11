/// Store tests (stage 1a): award.json round-trip on a stub message, the expired-URL retry, and pointer helpers.
/// No Discord connection: the message, channel and client are stubs, and fetch is mocked per test.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection } = require('discord.js');

const store = require('../../utilities/awards/store.js');

const CHANNEL_ID = '111111111111111111';
const MESSAGE_ID = '222222222222222222';

///
/// Stub CDN + message. Each attachment gets a new URL, like Discord's signed URLs. `cdn.expire(url)` makes a URL
/// answer 403 until the message is refetched, which issues new URLs for its attachments.
///
function makeCdn()
{
	const files = new Map();	// url → { status, body }
	let next = 0;
	return {
		files,
		put(body) { const url = `https://cdn.test/${++next}/award.json`; files.set(url, { status: 200, body }); return url; },
		expire(url) { files.get(url).status = 403; },
		fail(url, status) { files.get(url).status = status; },
		async fetch(url)
		{
			const file = files.get(String(url)) ?? { status: 404 };
			return { ok: file.status === 200, status: file.status, json: async () => JSON.parse(file.body) };
		},
	};
}

function makeMessage(cdn, id = MESSAGE_ID)
{
	const message = {
		id,
		channelId: CHANNEL_ID,
		attachments: new Collection(),
		view: {},
		edits: [],
		fetches: 0,
		apply(payload)
		{
			const { files, attachments, ...view } = payload;
			if (attachments)	// Keep only the listed attachments, like Discord
			{
				const keep = new Set(attachments.map(a => a.id ?? a));
				message.attachments = message.attachments.filter((_, key) => keep.has(key));
			}
			for (const file of files ?? [])
			{
				const url = cdn.put(file.attachment.toString());
				message.attachments.set(url, { id: url, name: file.name, url });
			}
			Object.assign(message.view, view);
		},
		async edit(payload) { message.edits.push(payload); message.apply(payload); return message; },
		async fetch(force)	// New signed URLs for the same files
		{
			assert.equal(force, true, 'refresh must bypass the cache');
			message.fetches++;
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

function makeChannel(cdn)
{
	return {
		sent: [],
		async send(payload) { const msg = makeMessage(cdn); msg.apply(payload); this.sent.push(payload); return msg; },
	};
}

function sampleAward()
{
	return { schemaVersion: 1, id: null, type: 'scene', status: 'pending', participants: [{ user: 'u1', mult: 1.5 }] };
}

function setup(t)
{
	const cdn = makeCdn();
	t.mock.method(globalThis, 'fetch', cdn.fetch);
	return cdn;
}

function awardAttachments(message)
{
	return [...message.attachments.values()].filter(a => a.name === store.FILE);
}

// ── CRUD ────────────────────────────────────────────────────────────────

test('create → read round-trips the award and uses the message id as the award id', async (t) => {
	const cdn = setup(t);
	const channel = makeChannel(cdn);
	const view = { embeds: [{ title: 'Scene' }], components: [] };

	const message = await store.create(channel, sampleAward(), view);
	assert.deepEqual(channel.sent[0].embeds, view.embeds, 'view is sent with the file');
	assert.equal(awardAttachments(message).length, 1);

	const award = await store.read(message);
	assert.equal(award.id, message.id);
	assert.deepEqual(award.participants, sampleAward().participants);
	assert.equal(store.hasAward(message), true);
});

test('write swaps award.json and the view in one edit, leaving exactly one copy', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward(), { embeds: [{ title: 'v1' }] });

	const award = await store.read(message);
	award.status = 'approved';
	await store.write(message, award, { embeds: [{ title: 'v2' }], components: [{ type: 1 }] });

	assert.equal(message.edits.length, 1, 'one edit call');
	const edit = message.edits[0];
	assert.deepEqual(edit.attachments, [], 'old attachment dropped in the same call');
	assert.equal(edit.files.length, 1);
	assert.deepEqual(edit.embeds, [{ title: 'v2' }]);
	assert.equal(awardAttachments(message).length, 1, 'never two award.json files');

	const again = await store.read(message);
	assert.equal(again.status, 'approved');
	assert.equal(again.id, MESSAGE_ID);
});

test('write stores the real message id in the JSON', async (t) => {
	const cdn = setup(t);
	const message = makeMessage(cdn);
	await store.write(message, { ...sampleAward(), id: 'stale' });
	const raw = JSON.parse(cdn.files.get(awardAttachments(message)[0].url).body);
	assert.equal(raw.id, MESSAGE_ID);
});

test('read overrides a stored id with the real message id', async (t) => {
	const cdn = setup(t);
	const message = makeMessage(cdn);
	message.apply({ files: [{ name: store.FILE, attachment: Buffer.from(JSON.stringify({ ...sampleAward(), id: '999' })) }] });
	assert.equal((await store.read(message)).id, MESSAGE_ID);
});

test('read runs the parse hook', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward());
	const award = await store.read(message, { parse: (json) => ({ ...json, parsed: true }) });
	assert.equal(award.parsed, true);
});

test('remove drops award.json', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward());
	await store.remove(message, { components: [] });
	assert.equal(store.hasAward(message), false);
	assert.deepEqual(message.edits[0].components, []);
	await assert.rejects(store.read(message), { code: 'STORE_NO_DATA' });
});

// ── Read failures ───────────────────────────────────────────────────────

test('read with no award.json throws STORE_NO_DATA (no legacy reader)', async (t) => {
	setup(t);
	const message = makeMessage(makeCdn());
	await assert.rejects(store.read(message), { code: 'STORE_NO_DATA' });
	assert.equal(store.hasAward(message), false);
});

test('an expired URL is retried once on a refetched message', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward());
	cdn.expire(awardAttachments(message)[0].url);

	const award = await store.read(message);
	assert.equal(message.fetches, 1);
	assert.equal(award.type, 'scene');
});

test('a URL that stays expired throws STORE_READ after one retry', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward());
	cdn.expire(awardAttachments(message)[0].url);
	t.mock.method(message, 'fetch', async () => { message.fetches++; return message; });	// Same (expired) URL

	await assert.rejects(store.read(message), { code: 'STORE_READ', cause: { status: 403, channel: CHANNEL_ID, message: MESSAGE_ID } });
	assert.equal(message.fetches, 1);
});

test('a server error is not retried', async (t) => {
	const cdn = setup(t);
	const message = await store.create(makeChannel(cdn), sampleAward());
	cdn.fail(awardAttachments(message)[0].url, 500);

	await assert.rejects(store.read(message), { code: 'STORE_READ' });
	assert.equal(message.fetches, 0);
});

// ── Pointers ────────────────────────────────────────────────────────────

test('pointer encode/decode round-trips and fits a customId', () => {
	const p = store.pointer.encode({ channelId: CHANNEL_ID, id: MESSAGE_ID });
	assert.equal(p, `${CHANNEL_ID}-${MESSAGE_ID}`);
	assert.deepEqual(store.pointer.decode(p), { channelId: CHANNEL_ID, messageId: MESSAGE_ID });

	const customId = `scenedev.assign:${store.pointer.fromIds('12345678901234567890', '12345678901234567890')}`;
	assert.ok(customId.length <= 100, `${customId.length} chars`);
});

test('pointer.fromCustomId returns the part after the first colon, or null', () => {
	assert.equal(store.pointer.fromCustomId(`scene.assign:${CHANNEL_ID}-${MESSAGE_ID}`), `${CHANNEL_ID}-${MESSAGE_ID}`);
	assert.equal(store.pointer.fromCustomId('scene.approve'), null);
	assert.equal(store.pointer.fromCustomId(undefined), null);
});

for (const bad of ['', 'abc', `${CHANNEL_ID}`, `${CHANNEL_ID}-`, `${CHANNEL_ID}-${MESSAGE_ID}-1`, `x-${MESSAGE_ID}`, null])
{
	test(`pointer.decode rejects ${JSON.stringify(bad)}`, () => {
		assert.throws(() => store.pointer.decode(bad), { code: 'STORE_BAD_POINTER' });
	});
}

test('pointer.fromIds rejects non-snowflakes', () => {
	assert.throws(() => store.pointer.fromIds(CHANNEL_ID, undefined), { code: 'STORE_BAD_POINTER' });
	assert.throws(() => store.pointer.fromIds('1-2', MESSAGE_ID), { code: 'STORE_BAD_POINTER' });
});

test('pointer.resolve fetches the message with force so the URL is fresh', async () => {
	const calls = [];
	const message = { id: MESSAGE_ID };
	const client = {
		channels: {
			fetch: async (id) => (id === CHANNEL_ID
				? { messages: { fetch: async (opts) => { calls.push(opts); return opts.message === MESSAGE_ID ? message : null; } } }
				: null),
		},
	};

	assert.equal(await store.pointer.resolve(client, `${CHANNEL_ID}-${MESSAGE_ID}`), message);
	assert.deepEqual(calls[0], { message: MESSAGE_ID, force: true });

	await assert.rejects(store.pointer.resolve(client, `${CHANNEL_ID}-333333333333333333`), { code: 'STORE_NO_MESSAGE' });
	await assert.rejects(store.pointer.resolve(client, `333333333333333333-${MESSAGE_ID}`), { code: 'STORE_NO_MESSAGE' });
});
