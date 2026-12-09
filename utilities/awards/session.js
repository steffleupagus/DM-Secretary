/// AwardSession: the record of one award, kept as a session.json attachment on its DM approval message.
/// The session's id is that message's id. Before Submit it lives in memory only.
/// Callers hold the mutex on the message id around read-modify-update; update() also checks `version`.

const SCHEMA_VERSION = 1;
const FILE_NAME = 'session.json';

const TYPES = ['duel', 'scene', 'table'];
const TRIGGERS = ['command', 'context', 'archive'];
const STATUSES = ['gathering', 'awaiting_players', 'awaiting_dm', 'approved', 'rejected', 'reverted', 'failed', 'cancelled'];

/// Allowed status moves. Undo is approved | rejected → awaiting_dm (the ledger is reversed first).
const TRANSITIONS = {
	gathering:			['awaiting_players', 'cancelled', 'failed'],
	awaiting_players:	['awaiting_dm', 'cancelled', 'failed'],
	awaiting_dm:		['approved', 'rejected', 'cancelled', 'failed'],
	approved:			['awaiting_dm'],
	rejected:			['awaiting_dm'],
};

class SessionError extends Error {
	constructor(code, message) {
		super(message);
		this.name = 'SessionError';
		this.code = code;
	}
}

/// Unix seconds
function now() { return Math.floor(Date.now() / 1000); }

/// Start a new session (in memory; it is saved when Session.post sends the DM approval message)
/// @type			- 'duel', 'scene' or 'table'
/// @channel		- id of the RP channel or thread the award is for
/// @channels		- ids of every channel in a paired group (scene/table); defaults to [channel]
/// @sourceMessage	- id of the message the award was started from (e.g. the initiative message, or a context-menu target)
/// @startedBy		- user id of whoever closed it; null for an auto-close
/// @trigger		- how it was started: 'command' (slash command), 'context' (message context menu) or 'archive' (thread archived)
/// @auto			- true when no one is there to answer prompts (auto-close); every prompt takes its default
/// @at				- when the award was logged (Unix seconds); the daily cap counts against this UTC day
function createSession({ type, channel = null, channels = null, sourceMessage = null,
						 startedBy = null, trigger = 'command', auto = false, at = now() } = {}) {
	if (!TYPES.includes(type)) throw new SessionError('BAD_TYPE', `Unknown award type: ${type}`);
	if (!TRIGGERS.includes(trigger)) throw new SessionError('BAD_TRIGGER', `Unknown trigger: ${trigger}`);
	return {
		schemaVersion: SCHEMA_VERSION,		// Format of this file; upgrade() refuses files from a newer bot
		version: 0,							// Goes up on every save; update() refuses to overwrite a newer save
		type,								// 'duel' | 'scene' | 'table'
		channel,							// RP channel or thread id
		channels: channels ?? (channel ? [channel] : []),	// Every channel in a paired group (one entry if not paired)
		sourceMessage,						// Message id the award was started from
		status: 'gathering',				// Where it is in the flow; changed only through transition() (see TRANSITIONS)
		stage: null,						// Last pipeline stage completed (gather, identify, ...), for tracing and replay
		startedBy,							// User id of whoever closed it; null for an auto-close
		trigger,							// 'command' | 'context' | 'archive'
		auto: !!auto,						// Auto-closed: no player confirmation, prompts take their defaults
		loggedAt: at,						// When it was logged (Unix seconds); the daily cap counts against this UTC day
		urls: {},							// Links shown to DMs and players: { roleplay, source, transcript }
		participants: [],					// [{ user, char, name, level, kind: 'pc'|'npc'|'skip', rp: { posts, length, days }, extra }]
		rewards: [],						// [{ user, char, kind: 'xp'|'gp'|'lp'|'rpp', calculated, override, final, calc }]
		warnings: [],						// [{ code, user, char, detail }]: problems found, shown to DMs (some to players)
		comments: [],						// [{ by, at, text }]: DM comments
		applied: null,						// Set by ledger.apply on approval: what each character got; cleared by undo
		typeData: {},						// Type-specific data, e.g. duel rounds, teams, matchup
		messages: {							// Links to the messages this award posted
			dmApproval: null,				// The DM approval message (the one session.json is attached to)
			playerSummary: null,			// The summary players confirm
			log: [],						// Reward log posts: one, or one per player for paired scenes
		},
		history: [{ at, by: startedBy, action: 'create', from: null, to: 'gathering' }],	// Audit trail: every status change and edit
	};
}

/// Whether a status move is allowed. An auto-closed session skips player confirmation.
function canTransition(session, to) {
	const from = session.status;
	if (TRANSITIONS[from]?.includes(to)) return true;
	return from === 'gathering' && to === 'awaiting_dm' && session.auto;
}

/// Move the session to a new status and record it in history; throws on an illegal move
function transition(session, to, by = null, { at = now(), detail = null } = {}) {
	if (!STATUSES.includes(to)) throw new SessionError('BAD_STATUS', `Unknown status: ${to}`);
	const from = session.status;
	if (!canTransition(session, to))
		throw new SessionError('BAD_TRANSITION', `Cannot move an award from ${from} to ${to}`);
	session.status = to;
	addHistory(session, { at, by, action: 'status', from, to, ...(detail ? { detail } : {}) });
	return session;
}

/// Append an entry to the audit trail
function addHistory(session, entry) {
	session.history.push({ at: now(), by: null, ...entry });
	return session;
}

/// Check and upgrade a session read from a file
function upgrade(session) {
	if (!session || typeof session !== 'object' || !session.schemaVersion)
		throw new SessionError('BAD_FILE', 'session.json is not an award session');
	if (session.schemaVersion > SCHEMA_VERSION)
		throw new SessionError('NEWER_SCHEMA', `session.json has schema ${session.schemaVersion}; this bot reads up to ${SCHEMA_VERSION}`);
	return session;
}

/// The attachment payload for a session (discord.js accepts { attachment, name })
function toFile(session) {
	const { id, ...stored } = session;	// The id is the message's, not part of the file
	return { attachment: Buffer.from(JSON.stringify(stored, null, 2)), name: FILE_NAME };
}

function findFile(message) {
	return [...(message?.attachments?.values?.() ?? [])].find(file => file.name === FILE_NAME) ?? null;
}

async function defaultFetchJson(url) {
	const response = await fetch(url);
	if (!response.ok) throw new SessionError('FETCH_FAILED', `Could not download session.json (${response.status})`);
	return response.json();
}

/// Read the session from a message. Re-fetches the message first, since attachment URLs expire.
/// Returns null if the message has no session.json.
async function read(message, { fetchJson = defaultFetchJson } = {}) {
	const fresh = await message.fetch();
	const file = findFile(fresh);
	if (!file) return null;
	const session = upgrade(await fetchJson(file.url));
	session.id = fresh.id;
	return session;
}

/// Submit: post the DM approval message with the session attached. Returns the message.
async function post(channel, session, payload = {}) {
	session.version += 1;
	try {
		const message = await channel.send({ ...payload, files: [...(payload.files ?? []), toFile(session)] });
		session.id = message.id;
		session.messages.dmApproval = message.url ?? null;
		return message;
	}
	catch (e) {
		session.version -= 1;
		throw e;
	}
}

/// Save the session back to its message, replacing the old file so exactly one session.json remains.
/// Aborts with VERSION_CONFLICT if someone else saved since this session was read.
/// @edit - optional, e.g. (payload) => interaction.editReply(payload) inside a button handler
async function update(message, session, payload = {}, { edit = null, fetchJson = defaultFetchJson } = {}) {
	const current = await read(message, { fetchJson });
	if (!current) throw new SessionError('NO_SESSION', 'The message has no session.json');
	if (current.version !== session.version)
		throw new SessionError('VERSION_CONFLICT', `The award changed while you were editing it (version ${session.version}, now ${current.version})`);

	session.version += 1;
	try {
		const send = edit ?? (p => message.edit(p));
		await send({ ...payload, attachments: [], files: [...(payload.files ?? []), toFile(session)] });
		return session;
	}
	catch (e) {
		session.version -= 1;
		throw e;
	}
}

/// Remove the file from the message. Only for cancelled sessions: approved and rejected ones keep it as their record.
async function remove(message) {
	return message.edit({ attachments: [] });
}

module.exports = {
	SCHEMA_VERSION,
	FILE_NAME,
	TYPES,
	STATUSES,
	TRANSITIONS,
	SessionError,
	now,
	createSession,
	canTransition,
	transition,
	addHistory,
	upgrade,
	toFile,
	read,
	post,
	update,
	remove,
};
