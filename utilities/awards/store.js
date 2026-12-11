///
/// Award store: the `award.json` attachment on the DM approval message is the source of truth (plan §6).
///
/// - Only `write` edits the DM message, so the embed and the JSON always change together.
/// - Always read from a freshly fetched message. Attachment URLs are signed and expire: never save or cache one.
/// - No legacy reader (§16.6): a message without `award.json` is an error.
///
/// Stage 1a has no record.js, render.js or errors.js yet, so callers pass the rendered view (`{embeds, components}`)
/// and an optional `parse` (later `record.migrate(record.validate(json))`). Errors carry a `code` and `cause` in
/// the shape AwardError will use (1b).
///
const { AttachmentBuilder } = require('discord.js');

const FILE = 'award.json';
const SNOWFLAKE = /^\d{17,20}$/;
const RETRY_STATUS = [401, 403, 404, 410];	// Expired or stale signed URL: refetch the message once and retry

/// Error with a stable code. Replaced by AwardError in stage 1b.
function storeError(code, cause)
{
	const err = new Error(`${code}: ${JSON.stringify(cause)}`, { cause });
	err.code = code;
	return err;
}

/// The award.json attachment on a message, or undefined
function findAttachment(message)
{
	return message?.attachments?.find(att => att.name === FILE);
}

/// True if the message holds an award
function hasAward(message)
{
	return !!findAttachment(message);
}

/// Build the attachment for an award. Pretty-printed so it stays readable when downloaded from Discord.
function toFile(award)
{
	return new AttachmentBuilder(Buffer.from(JSON.stringify(award, null, 2)), { name: FILE });
}

/// Fetch a message again, skipping the cache, so its attachment URLs are fresh
async function refresh(message)
{
	return message.fetch(true);
}

/// Download and parse the attachment. Returns { ok, status, json }.
async function download(att)
{
	const res = await globalThis.fetch(att.url);
	if (!res.ok)
		return { ok: false, status: res.status };
	return { ok: true, status: res.status, json: await res.json() };
}

///
/// READ: the award on a (freshly fetched) message.
/// If the download fails with an expired-URL status, the message is refetched once and the download retried.
/// `award.id` is always set to the real message id (the stored id is never trusted over it).
/// opts.parse(json) → award: validation/migration hook (record.js from 1b)
///
async function read(message, { parse = (json) => json } = {})
{
	let att = findAttachment(message);
	if (!att)
		throw storeError('STORE_NO_DATA', { channel: message?.channelId, message: message?.id });

	let res = await download(att);
	if (!res.ok && RETRY_STATUS.includes(res.status))
	{
		message = await refresh(message);
		att = findAttachment(message);
		if (!att)
			throw storeError('STORE_NO_DATA', { channel: message?.channelId, message: message?.id });
		res = await download(att);
	}
	if (!res.ok)
		throw storeError('STORE_READ', { status: res.status, channel: message.channelId, message: message.id });

	const award = parse(res.json);
	award.id = message.id;
	return award;
}

///
/// CREATE: send a new message holding the award and its view in one call.
/// The new message id becomes the award id; it is written into the JSON on the next `write`, and `read` always
/// overrides it with the real id anyway.
/// view: { embeds, components, content? }
///
async function create(channel, award, view = {})
{
	const message = await channel.send({ ...view, files: [toFile(award)] });
	award.id = message.id;
	return message;
}

///
/// UPDATE: replace the view and the award.json on an existing message in one edit.
/// `attachments: []` drops the old file and `files` attaches the new one, so the message never holds two copies.
/// view: { embeds, components, content? }
///
async function write(message, award, view = {})
{
	award.id = message.id;
	return message.edit({ ...view, attachments: [], files: [toFile(award)] });
}

/// DELETE: remove the award.json (void / test cleanup). The view is left as it is unless one is passed.
async function remove(message, view = {})
{
	return message.edit({ ...view, attachments: [] });
}

///
/// Pointers: `<channelId>-<messageId>`, used in customIds of buttons that are not on the DM message
/// (`scene.assign:<pointer>`, about 50 characters, under Discord's 100-character limit).
///
const pointer =
{
	/// From a message (or anything with channelId and id)
	encode(message)
	{
		return pointer.fromIds(message.channelId, message.id);
	},

	/// From raw ids
	fromIds(channelId, messageId)
	{
		if (!SNOWFLAKE.test(String(channelId)) || !SNOWFLAKE.test(String(messageId)))
			throw storeError('STORE_BAD_POINTER', { channelId, messageId });
		return `${channelId}-${messageId}`;
	},

	/// '<channelId>-<messageId>' → { channelId, messageId }
	decode(text)
	{
		const [channelId, messageId, ...rest] = String(text ?? '').split('-');
		if (rest.length || !SNOWFLAKE.test(channelId) || !SNOWFLAKE.test(messageId ?? ''))
			throw storeError('STORE_BAD_POINTER', { pointer: text });
		return { channelId, messageId };
	},

	/// The pointer part of a customId (`cmd.action:<pointer>`), or null if it has none
	fromCustomId(customId)
	{
		const idx = String(customId ?? '').indexOf(':');
		return idx === -1 ? null : customId.slice(idx + 1);
	},

	/// Fetch the message a pointer names, bypassing the cache so its attachment URL is fresh
	async resolve(client, text)
	{
		const { channelId, messageId } = pointer.decode(text);
		const channel = await client.channels.fetch(channelId).catch(() => null);
		if (!channel?.messages)
			throw storeError('STORE_NO_MESSAGE', { channelId, messageId });
		const message = await channel.messages.fetch({ message: messageId, force: true }).catch(() => null);
		if (!message)
			throw storeError('STORE_NO_MESSAGE', { channelId, messageId });
		return message;
	},
};

module.exports = { FILE, create, read, write, remove, refresh, hasAward, pointer };
