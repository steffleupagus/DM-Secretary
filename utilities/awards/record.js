///
/// Award records (plan §5): factories, validation, effective amounts, clone, diff and schema migration.
/// Pure: no Discord, no DB. `parse(json)` is what store.read uses: migrate, put back the nulls that
/// `sparse` leaves out of award.json, then validate.
///
const { TYPE, STATUS, KIND, CLOSURE, REWARD_KINDS, LEVEL, issueDef } = require('./constants.js');
const { AwardError } = require('./errors.js');
const time = require('./time.js');

/// The award.json format version this code writes. Bump it (and add a MIGRATIONS step) when the shape changes.
const SCHEMA_VERSION = 1;

/// version n → function upgrading an award from n to n+1. Empty until the schema changes.
const MIGRATIONS = {};

// ── Factories ───────────────────────────────────────────────────────────

/// A new pending award. Its id is set from the DM message on the first write.
function createAward({ type, loggedAt = Date.now(), closure = null, sources = [], meta = {} } = {})
{
	return {
		schemaVersion: SCHEMA_VERSION,
		id: null,								// DM message id, filled in by store.write / store.read
		type,
		status: STATUS.PENDING,
		loggedAt,								// When the session was closed (ms)
		dayKey: time.dayKey(loggedAt),			// The cap day: the host-local day of loggedAt (§16.8)
		closure,								// Who closed it and how (§11.1)
		sources,								// The channel(s) the RP came from; more than one = paired channels
		split: sources.length > 1,				// Paired sessions get one XP log post per player (§12)
		meta,									// Type-specific extras (duel outcome, table id, …)
		participants: [],
		issues: [],								// [{ code, data }] warnings and notes for the DMs
		comments: [],							// [{ user, text, at }] notes. reject: a rejection's reason; dm: only DMs see it
		messages: { dm: null, pages: [], notes: [], log: [], player: [] },	// Ids of every message that shows this award
		history: [],							// Every DM action, with a diff
		trace: [],								// Timing of each closing stage, for debugging
	};
}

/// An empty reward entry for one kind
function createReward(kind)
{
	// RPP is paid by the bot, so it tracks overflow (from the daily cap) and what was actually paid.
	// The other kinds track what was applied after the daily cap scaled them.
	return kind === KIND.RPP
		? { calc: 0, overflow: 0, override: null, paid: null }
		: { calc: 0, override: null, applied: null };
}

/// A participant with a reward entry for every kind the award type uses
function createParticipant(type, { user, char = null, aliases = [], level = null, npc = false,
								   team = null, win = null, hp = null, rp, mult = 0 } = {})
{
	// One entry per kind the type awards (e.g. a scene gets xp and rpp only)
	const reward = {};
	for (const kind of REWARD_KINDS[type] ?? [])
		reward[kind] = createReward(kind);
	return {
		user, char, aliases, level, npc,		// Who: Discord user, character name, "RP as" names, level, NPC flag
		team, win, hp,							// Duel only
		rp: rp ?? { posts: 0, length: 0, days: 0 },	// How much they roleplayed
		mult, multOverride: null,				// Earned mult, and a DM override of it
		reassign: null,							// NPC / Level 20 reassignment, if any (§8.3)
		cap: null,								// Daily-cap result, written by the ledger on approval
		reward,
		calc: {},								// The type's own steps for the Calcs view: { label: value }
	};
}

// ── Reads ───────────────────────────────────────────────────────────────

/// Participant key used by the ledger: 'user:char' (char is '' for an unnamed NPC)
function pid(p)
{
	// One key per user and character, so the same player's two characters are separate entries
	return `${p.user}:${p.char ?? ''}`;
}

/// Effective amount of a kind: the DM's override if set, otherwise the calculated amount (§5)
function effective(p, kind)
{
	// ?? (not ||) so that an override of 0 still counts as an override
	const reward = p?.reward?.[kind];
	return reward?.override ?? reward?.calc ?? 0;
}

/// Effective earned mult: multOverride if set, otherwise mult
function effectiveMult(p)
{
	return p?.multOverride ?? p?.mult ?? 0;
}

/// Deep copy (awards are plain JSON)
function clone(award)
{
	// structuredClone is built into Node 17+; it copies nested objects and arrays
	return structuredClone(award);
}

///
/// Structured diff for history: [{ path, from, to }]. `undefined` marks a missing key.
/// Arrays are compared by index. history and trace are skipped by default (they only ever grow).
///
function diff(before, after, { skip = ['history', 'trace'] } = {}, path = '')
{
	// Leaves (numbers, strings, null…) or mismatched shapes: report one change if they differ
	const isObj = (v) => v !== null && typeof v === 'object';
	if (!isObj(before) || !isObj(after) || Array.isArray(before) !== Array.isArray(after))
		return Object.is(before, after) ? [] : [{ path, from: before, to: after }];

	// Two objects (or two arrays): recurse into every key either side has
	const changes = [];
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
	for (const key of keys)
	{
		// Skipped keys apply at the top level only
		if (!path && skip.includes(key))
			continue;
		// Build the readable path: list[2] for arrays, a.b for objects
		const sub = Array.isArray(before) ? `${path}[${key}]` : (path ? `${path}.${key}` : key);
		changes.push(...diff(before[key], after[key], { skip }, sub));
	}
	return changes;
}

// ── Validation ──────────────────────────────────────────────────────────

// Small type checks used by check()
const isNum   = (v) => typeof v === 'number' && Number.isFinite(v);
const isAmount = (v) => v === null || isNum(v);							// A reward amount: a number, or null for "not set"
const isId    = (v) => typeof v === 'string' && /^\d{17,20}$/.test(v);	// A Discord snowflake
const oneOf   = (obj) => new Set(Object.values(obj));
// The allowed values of each enum, as Sets
const TYPES = oneOf(TYPE), STATUSES = oneOf(STATUS), MODES = oneOf(CLOSURE);

/// Push every problem with one participant onto errors. `at` is its path, e.g. 'participants[2]'.
function checkParticipant(type, p, at, errors)
{
	const err = (field, msg) => errors.push(`${at}.${field}: ${msg}`);
	if (!p || typeof p !== 'object')
		return errors.push(`${at}: expected an object`);

	// Identity, level and mult
	if (typeof p.user !== 'string' || !p.user)		err('user', 'expected a user id');
	if (p.char !== null && typeof p.char !== 'string')	err('char', 'expected a string or null');
	if (p.level !== null && !(Number.isInteger(p.level) && p.level >= 0 && p.level <= LEVEL.MAX))
		err('level', `expected null or an integer 0-${LEVEL.MAX}, got ${p.level}`);
	if (typeof p.npc !== 'boolean')					err('npc', 'expected a boolean');
	if (!isNum(p.mult) || p.mult < 0)					err('mult', `expected a number ≥ 0, got ${p.mult}`);
	if (p.multOverride !== null && !(isNum(p.multOverride) && p.multOverride >= 0))
		err('multOverride', `expected null or a number ≥ 0, got ${p.multOverride}`);

	// Every kind the type awards must be present, with numeric (or null) amounts
	for (const kind of REWARD_KINDS[type] ?? [])
	{
		const reward = p.reward?.[kind];
		if (!reward)
		{
			err(`reward.${kind}`, 'missing');
			continue;
		}
		if (!isAmount(reward.calc))		err(`reward.${kind}.calc`, `expected a number or null, got ${reward.calc}`);
		if (!isAmount(reward.override))	err(`reward.${kind}.override`, `expected a number or null, got ${reward.override}`);
	}
	// ...and no kind the type doesn't award (e.g. gold on a scene)
	for (const kind of Object.keys(p.reward ?? {}))
		if (!(REWARD_KINDS[type] ?? []).includes(kind))
			err(`reward.${kind}`, `not a reward kind for ${type}`);
}

/// All validation errors for an award, as readable strings (empty = valid)
function check(award)
{
	if (!award || typeof award !== 'object')
		return ['award: expected an object'];

	const errors = [];
	const err = (field, msg) => errors.push(`${field}: ${msg}`);

	// Top-level fields
	if (award.schemaVersion !== SCHEMA_VERSION)	err('schemaVersion', `expected ${SCHEMA_VERSION}, got ${award.schemaVersion}`);
	if (!TYPES.has(award.type))					err('type', `unknown type ${award.type}`);
	if (!STATUSES.has(award.status))				err('status', `unknown status ${award.status}`);
	if (award.id !== null && !isId(award.id))		err('id', `expected null or a message id, got ${award.id}`);
	if (!isNum(award.loggedAt) || award.loggedAt < 1e12)	err('loggedAt', `expected a ms timestamp, got ${award.loggedAt}`);
	if (!time.isDayKey(award.dayKey))				err('dayKey', `expected YYYY-MM-DD, got ${award.dayKey}`);
	if (award.closure !== null && !MODES.has(award.closure?.mode))
		err('closure.mode', `unknown mode ${award.closure?.mode}`);

	// List fields must be arrays (the checks below skip any that aren't, so one bad field doesn't crash check)
	for (const field of ['sources', 'participants', 'issues', 'comments', 'history', 'trace'])
		if (!Array.isArray(award[field]))
			err(field, 'expected an array');

	// Each source must name a channel
	(Array.isArray(award.sources) ? award.sources : []).forEach((s, i) => {
		if (!isId(s?.channel))
			err(`sources[${i}].channel`, `expected a channel id, got ${s?.channel}`);
	});

	// Each participant must be valid, and no user:char may appear twice (the ledger keys on it)
	const seen = new Set();
	(Array.isArray(award.participants) ? award.participants : []).forEach((p, i) => {
		checkParticipant(award.type, p, `participants[${i}]`, errors);
		// p may be null (already reported above); skip the duplicate check then
		const key = p && pid(p);
		if (key && seen.has(key))
			err(`participants[${i}]`, `duplicate participant ${key}`);
		seen.add(key);
	});

	// Each issue must be a known code that applies to this award type
	(Array.isArray(award.issues) ? award.issues : []).forEach((issue, i) => {
		const def = issueDef(issue?.code);
		if (!def)
			err(`issues[${i}].code`, `unknown issue ${issue?.code}`);
		else if (!def.types.includes(award.type))
			err(`issues[${i}].code`, `${issue.code} does not apply to ${award.type}`);
	});
	return errors;
}

/// Return the award if valid, otherwise throw RECORD_INVALID with every error in the cause
function validate(award)
{
	// Run every check, and fail with the full list so one report shows everything wrong
	const errors = check(award);
	if (errors.length)
		throw new AwardError('RECORD_INVALID', { cause: { id: award?.id ?? null, errors } });
	return award;
}

// ── Sparse award.json ───────────────────────────────────────────────────

/// The fields that may be null, meaning "not set". They are left out of award.json while null and put back on read, so
/// the code can always test `=== null`. A new field that starts as null belongs here too.
const NULLABLE = {
	AWARD: ['id', 'closure'],
	MESSAGES: ['dm'],
	CLOSURE: ['by'],
	SOURCE: ['start', 'end', 'roleplay', 'transcript'],
	PARTICIPANT: ['char', 'level', 'team', 'win', 'hp', 'multOverride', 'reassign', 'cap'],
	REWARD: ['calc', 'override', 'applied'],
	RPP: ['calc', 'override', 'paid'],
	CHANGE: ['from', 'to'],					// One change in a history entry's diff
};

/// Call visit(object, fields) for every part of an award with fields that may be null.
/// Missing or malformed parts are passed over: reporting those is validate's job.
function eachNullable(award, visit)
{
	const isObj = (v) => v !== null && typeof v === 'object';
	const one = (v, fields) => { if (isObj(v)) visit(v, fields); };
	const list = (v) => (Array.isArray(v) ? v.filter(isObj) : []);

	one(award, NULLABLE.AWARD);
	one(award.messages, NULLABLE.MESSAGES);
	one(award.closure, NULLABLE.CLOSURE);
	for (const source of list(award.sources))
		one(source, NULLABLE.SOURCE);
	for (const p of list(award.participants))
	{
		one(p, NULLABLE.PARTICIPANT);
		// RPP is paid rather than applied, so its fields differ from the other kinds'
		for (const [kind, reward] of Object.entries(p.reward ?? {}))
			one(reward, kind === KIND.RPP ? NULLABLE.RPP : NULLABLE.REWARD);
	}
	for (const entry of list(award.history))
		for (const change of list(entry.diff))
			one(change, NULLABLE.CHANGE);
}

/// A copy of the award for award.json, without the fields that are null.
/// Only listed fields are dropped: a null anywhere else couldn't be put back.
function sparse(award)
{
	// A copy, because the caller goes on using the full award
	const out = clone(award);
	eachNullable(out, (part, fields) =>
	{
		for (const field of fields)
			if (part[field] === null)
				delete part[field];
	});
	return out;
}

/// Put back the nulls that sparse left out. Changes the award it is given.
function fillNulls(award)
{
	eachNullable(award, (part, fields) =>
	{
		for (const field of fields)
			part[field] ??= null;
	});
	return award;
}

// ── Migration ───────────────────────────────────────────────────────────

/// Upgrade an award to SCHEMA_VERSION, one version at a time. Newer-than-known versions are refused.
/// migrations and target are parameters only so tests can try a multi-step chain.
function migrate(award, migrations = MIGRATIONS, target = SCHEMA_VERSION)
{
	// Refuse data with no usable version, or from a newer bot than this one
	const version = award?.schemaVersion;
	if (!Number.isInteger(version) || version < 1)
		throw new AwardError('RECORD_INVALID', { cause: { errors: [`schemaVersion: expected an integer ≥ 1, got ${version}`] } });
	if (version > target)
		throw new AwardError('RECORD_VERSION', { cause: { version, supported: target } });

	// Apply each step v → v+1 in turn; a missing step means the chain is broken
	let out = award;
	for (let v = version; v < target; v++)
	{
		if (!migrations[v])
			throw new AwardError('RECORD_VERSION', { cause: { version: v, error: `no migration from ${v}` } });
		out = { ...migrations[v](out), schemaVersion: v + 1 };
	}
	return out;
}

/// JSON from award.json → a current, valid award (store.read's parse hook)
function parse(json)
{
	// Upgrade first, so the nulls and the validation always follow the current schema
	return validate(fillNulls(migrate(json)));
}

/// Public surface. checkParticipant and the small type checks stay private.
module.exports = {
	SCHEMA_VERSION,
	createAward, createParticipant, createReward,
	pid, effective, effectiveMult, clone, diff,
	check, validate, migrate, sparse, parse,
};
