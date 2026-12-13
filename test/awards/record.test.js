/// record.js tests (stage 1b): factories, effective amounts, validation, diff and migration.
// Pin the time zone before anything uses Date, so dayKey results are the same on every machine
process.env.TZ = 'America/Chicago';

const test = require('node:test');
const assert = require('node:assert/strict');

const record = require('../../utilities/awards/record.js');
const { AwardError } = require('../../utilities/awards/errors.js');

// A valid channel id, and a close time chosen so the local day (10th) differs from the UTC day (11th)
const CHANNEL = '111111111111111111';
const LOGGED = Date.parse('2026-12-11T05:30:00Z');	// 23:30 CST on the 10th

/// A valid award of the given type with two participants (a level 10 and a level 20)
function sampleAward(type = 'table')
{
	// Closed by command by u1, from one channel. The source has every field, as it does after a read: parse puts missing ones back as null
	const award = record.createAward({ type, loggedAt: LOGGED, closure: { mode: 'command', by: 'u1', at: LOGGED, involved: true },
									   sources: [{ channel: CHANNEL, start: null, end: null, roleplay: null, transcript: null }] });
	award.participants.push(record.createParticipant(type, { user: 'u1', char: 'Aria', level: 10, mult: 1.5 }));
	award.participants.push(record.createParticipant(type, { user: 'u2', char: 'Bram', level: 20, mult: 0.8 }));
	return award;
}

// ── Factories ───────────────────────────────────────────────────────────

test('createAward builds a valid pending award with the close day key', () => {
	const award = sampleAward();
	// No validation errors, and it starts pending
	assert.deepEqual(record.check(award), []);
	assert.equal(award.status, 'pending');
	// The cap day is the local (CST) day of the close time, not the UTC day
	assert.equal(award.dayKey, '2026-12-10', 'host-local day of loggedAt');
	// One source channel → not a split (paired) session
	assert.equal(award.split, false);
	// Written with the current schema version
	assert.equal(award.schemaVersion, record.SCHEMA_VERSION);
});

test('createParticipant adds a reward entry for each kind of the type', () => {
	// Each type gets exactly its own reward kinds (§8.4)
	assert.deepEqual(Object.keys(record.createParticipant('duel', { user: 'u' }).reward), ['xp', 'gp', 'rpp']);
	assert.deepEqual(Object.keys(record.createParticipant('scene', { user: 'u' }).reward), ['xp', 'rpp']);
	const table = record.createParticipant('table', { user: 'u' });
	assert.deepEqual(Object.keys(table.reward), ['xp', 'gp', 'lp', 'rpp']);
	// RPP tracks overflow and payment; the other kinds track the capped (applied) amount
	assert.deepEqual(table.reward.rpp, { calc: 0, overflow: 0, override: null, paid: null });
	assert.deepEqual(table.reward.xp, { calc: 0, override: null, applied: null });
});

test('every type builds a valid award', () => {
	// The factories' output must always pass validation, whatever the type
	for (const type of ['duel', 'scene', 'table'])
		assert.deepEqual(record.check(sampleAward(type)), [], type);
});

// ── Effective amounts ───────────────────────────────────────────────────

test('effective: override wins, including an override of 0', () => {
	const p = record.createParticipant('table', { user: 'u' });
	// No override: the calculated amount
	p.reward.xp.calc = 1200;
	assert.equal(record.effective(p, 'xp'), 1200);
	// An override replaces it
	p.reward.xp.override = 900;
	assert.equal(record.effective(p, 'xp'), 900);
	// An override of 0 still counts (a DM zeroing a reward)
	p.reward.xp.override = 0;
	assert.equal(record.effective(p, 'xp'), 0, '0 is a real override, not "unset"');
	// Asking for a kind the participant doesn't have gives 0, not an error
	assert.equal(record.effective(p, 'nope'), 0, 'a kind the type lacks');
});

test('effectiveMult: multOverride wins, including 0', () => {
	// The earned mult, then a DM override of 0 replacing it
	const p = record.createParticipant('scene', { user: 'u', mult: 1.2 });
	assert.equal(record.effectiveMult(p), 1.2);
	p.multOverride = 0;
	assert.equal(record.effectiveMult(p), 0);
});

test('pid is user:char', () => {
	// The ledger's participant key; an unnamed NPC has an empty char part
	assert.equal(record.pid({ user: 'u1', char: 'Aria' }), 'u1:Aria');
	assert.equal(record.pid({ user: 'u1', char: null }), 'u1:');
});

// ── Validation ──────────────────────────────────────────────────────────

test('validate returns a valid award unchanged', () => {
	// Same object back (not a copy), so it can be chained: validate(migrate(json))
	const award = sampleAward();
	assert.equal(record.validate(award), award);
});

test('validate collects every problem in RECORD_INVALID', () => {
	// Break one thing per check, so we can see they are all reported together rather than stopping at the first
	const award = sampleAward('scene');
	award.loggedAt = Math.floor(LOGGED / 1000);					// seconds, not ms
	award.participants[0].level = 25;							// above level 20
	award.participants.push(record.createParticipant('scene', { user: 'u1', char: 'Aria' }));	// duplicate pid
	award.participants[1].reward.gp = { calc: 5, override: null, applied: null };	// gp isn't a scene kind
	delete award.participants[1].reward.rpp;					// a required kind missing
	award.participants[1].multOverride = -1;					// negative override
	award.issues.push({ code: 'AWARD.NOPE' }, { code: 'PART.NO_VSHEET' });		// unknown; table-only

	// It throws an AwardError whose cause lists every problem above
	assert.throws(() => record.validate(award), (err) => {
		assert.ok(err instanceof AwardError);
		assert.equal(err.code, 'RECORD_INVALID');
		const text = err.cause.errors.join('\n');
		for (const expected of ['loggedAt', 'participants[0].level', 'duplicate participant u1:Aria',
								'participants[1].reward.gp', 'participants[1].reward.rpp: missing',
								'participants[1].multOverride', 'unknown issue AWARD.NOPE',
								'PART.NO_VSHEET does not apply to scene'])
			assert.ok(text.includes(expected), `expected "${expected}" in:\n${text}`);
		return true;	// Tells assert.throws the error matched
	});
});

test('check flags bad top-level fields', () => {
	// Break every top-level field at once
	const award = sampleAward();
	Object.assign(award, { type: 'raid', status: 'done', id: 'abc', dayKey: '12/10', closure: { mode: 'magic' }, comments: null });
	award.sources[0].channel = 'nope';
	// Each one must be named in the error list
	const text = record.check(award).join('\n');
	for (const field of ['type', 'status', 'id', 'dayKey', 'closure.mode', 'comments', 'sources[0].channel'])
		assert.ok(text.includes(`${field}:`), field);
	// Not an object at all: one error, no crash
	assert.deepEqual(record.check(null), ['award: expected an object']);
});

test('NPC entries with a null level and char are valid', () => {
	// An NPC participant has no character or level until it is assigned
	const award = sampleAward('scene');
	award.participants.push(record.createParticipant('scene', { user: 'u3', npc: true }));
	assert.deepEqual(record.check(award), []);
});

// ── Clone and diff ──────────────────────────────────────────────────────

test('clone is a deep copy', () => {
	const award = sampleAward();
	const copy = record.clone(award);
	// Changing a nested value in the copy leaves the original alone
	copy.participants[0].reward.xp.override = 5;
	assert.equal(award.participants[0].reward.xp.override, null);
	// A fresh clone is equal to the original
	assert.deepEqual(record.clone(award), award);
});

test('diff lists changed, added and removed paths, skipping history and trace', () => {
	// Make one change of each kind: changed value, nested change, removed item, added key, plus history/trace growth
	const before = sampleAward();
	const after = record.clone(before);
	after.status = 'approved';
	after.participants[0].reward.xp.override = 900;
	after.participants.pop();
	after.meta.note = 'hi';
	after.history.push({ action: 'approve' });
	after.trace.push({ stage: 'X' });

	// Exactly those changes, in key order, and nothing from history or trace
	assert.deepEqual(record.diff(before, after), [
		{ path: 'status', from: 'pending', to: 'approved' },
		{ path: 'meta.note', from: undefined, to: 'hi' },
		{ path: 'participants[0].reward.xp.override', from: null, to: 900 },
		{ path: 'participants[1]', from: before.participants[1], to: undefined },
	]);
	// Identical awards: no changes
	assert.deepEqual(record.diff(before, record.clone(before)), []);
});

// ── Migration and parse ─────────────────────────────────────────────────

test('migrate passes a current award through', () => {
	// Already at the current version: the same object comes back untouched
	const award = sampleAward();
	assert.equal(record.migrate(award), award);
});

test('migrate refuses newer and missing versions', () => {
	// Data from a newer bot can't be read safely; data with no version is invalid
	assert.throws(() => record.migrate({ ...sampleAward(), schemaVersion: 99 }), { code: 'RECORD_VERSION' });
	assert.throws(() => record.migrate({ type: 'scene' }), { code: 'RECORD_INVALID' });
});

test('migrate runs each step in order up to the target', () => {
	// Two fake upgrade steps (1→2 renames a field, 2→3 adds one), run against a target version of 3
	const steps = {
		1: (a) => ({ ...a, renamed: a.old, old: undefined }),
		2: (a) => ({ ...a, added: true }),
	};
	// Both steps ran, in order, and the version was bumped to 3
	const out = record.migrate({ schemaVersion: 1, old: 'x' }, steps, 3);
	assert.equal(out.schemaVersion, 3);
	assert.equal(out.renamed, 'x');
	assert.equal(out.added, true);
	// A missing step (no 2→3) is an error, not a silent skip
	assert.throws(() => record.migrate({ schemaVersion: 1 }, { 1: (a) => a }, 3), { code: 'RECORD_VERSION' }, 'gap at 2');
});

test('sparse leaves every null out of award.json, and parse puts them back', () => {
	for (const type of ['duel', 'scene', 'table'])
	{
		// Every part that can hold nulls: an unnamed NPC, a source without messages, an archive close, a history diff
		const award = sampleAward(type);
		award.participants.push(record.createParticipant(type, { user: 'u3', npc: true }));
		award.participants[0].reward.xp.calc = null;
		Object.assign(award.sources[0], { start: null, end: null, roleplay: null, transcript: null });
		award.closure.by = null;
		award.history.push({ at: LOGGED, user: 'u1', action: 'approve', diff: [{ path: 'participants[0].cap', from: null, to: 1 }] });
		const full = record.clone(award);

		// No null is left, which also catches a new factory field missing from the list. The award itself is unchanged.
		const text = JSON.stringify(record.sparse(award));
		assert.ok(!text.includes('null'), text);
		assert.deepEqual(award, full);
		// Reading gives back exactly the same award
		assert.deepEqual(record.parse(JSON.parse(text)), full);
	}
});

test('sparse keeps 0, false, empty values and nulls it could not put back', () => {
	// An override of 0 is a real override, and issue data is compared as a whole, so its nulls must stay
	const award = sampleAward('scene');
	award.participants[0].reward.xp.override = 0;
	award.issues.push({ code: 'AWARD.PENDING_NPC', data: { user: 'u1', char: null } });
	const out = record.sparse(award);
	assert.equal(out.participants[0].reward.xp.override, 0);
	assert.equal(out.participants[0].npc, false);
	assert.deepEqual(out.comments, []);
	assert.deepEqual(out.issues, award.issues);
});

test('a required field missing from award.json is still an error', () => {
	// Only fields that may be null are filled in
	const json = record.sparse(sampleAward('scene'));
	delete json.participants[0].mult;
	assert.throws(() => record.parse(json), { code: 'RECORD_INVALID' });
});

test('parse round-trips award.json text', () => {
	// Through JSON text and back (as store.read does) gives an equal award
	const award = sampleAward();
	assert.deepEqual(record.parse(JSON.parse(JSON.stringify(award))), award);
	// And parse rejects invalid data
	assert.throws(() => record.parse({ ...award, status: 'nope' }), { code: 'RECORD_INVALID' });
});
