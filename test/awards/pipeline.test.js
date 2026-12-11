/// Tests for the Phase 2 modules: warnings, the Duel adapter's pure parts, the headless (auto-close) ui,
/// and a whole run through pipeline.js → DM approval → approve → undo with Discord, Mongo and
/// UnbelievaBoat faked in memory.
///
/// Run with `npm test`. Each `test(...)` block is one scenario; `assert` lines are the expected results.

const test = require('node:test');
const assert = require('node:assert/strict');

const Session = require('../../utilities/awards/session.js');
const Warnings = require('../../utilities/awards/warnings.js');
const Render = require('../../utilities/awards/render.js');
const Pipeline = require('../../utilities/awards/pipeline.js');
const Approval = require('../../utilities/awards/approval.js');
const Duel = require('../../utilities/awards/types/duel/adapter.js');
const Teams = require('../../utilities/awards/types/duel/teams.js');
const { createHeadlessUi, AwardCancelled } = require('../../utilities/awards/ui.js');
const { createLedger, dayOf } = require('../../utilities/awards/ledger.js');

const near = (a, b) => Math.abs(a - b) < 1e-9;

/// A duel participant as the adapter stores it
function pc(user, char, level, { hpCur = 10, hpMax = 20, win = null, team = null } = {}) {
	return { user, char, name: char, level, kind: 'pc', rp: { posts: 3, length: 1000, days: [] },
			 extra: { hpCur, hpMax, xpCap: require('../../utilities/awards/rules/exp.js').getDuelExpCap(level), team, win } };
}

/// A duel session with participants and its outcome already set
function duelSession(participants, { auto = false } = {}) {
	const session = Session.createSession({ type: 'duel', channel: 'mech', startedBy: auto ? null : 'u1', auto, trigger: auto ? 'archive' : 'command' });
	session.participants = participants;
	session.typeData = { rounds: 3, teams: [], outcome: { victors: [], defeats: [] } };
	return session;
}

/*============*\
|*  WARNINGS  *|
\*============*/

// The same warning for the same character is kept once; a block disables approval; players only see what they can fix
test('warnings deduplicate, block approval and filter for players', () => {
	const session = Session.createSession({ type: 'duel' });
	Warnings.add(session, 'NEED_MORE_RP', { user: 'u1', detail: '10 chars' });
	Warnings.add(session, 'NEED_MORE_RP', { user: 'u1', detail: '20 chars' });
	assert.equal(session.warnings.length, 1, 'same code, user and char');
	assert.equal(session.warnings[0].detail, '20 chars', 'detail updated');
	assert.equal(Warnings.isBlocked(session), false);

	Warnings.add(session, 'INVALID_OUTCOME');
	Warnings.add(session, 'AUTO_CLOSED');
	assert.equal(Warnings.isBlocked(session), true);
	assert.deepEqual(Warnings.grouped(session, 'player').map(g => g.code), ['NEED_MORE_RP', 'INVALID_OUTCOME'],
		'AUTO_CLOSED is for DMs only');
	assert.throws(() => Warnings.add(session, 'NOT_A_CODE'));

	Warnings.clear(session, 'INVALID_OUTCOME');
	assert.equal(Warnings.isBlocked(session), false);
});

// Approve is disabled while a blocking warning is on the session
test('the DM approve button follows blocking warnings', () => {
	const session = duelSession([pc('u1', 'Alpha', 5, { win: 1 }), pc('u2', 'Beta', 5, { win: 0, hpCur: 0 })]);
	Duel.calculate(session);
	Session.transition(session, 'awaiting_players');
	Session.transition(session, 'awaiting_dm');
	const approve = () => Render.dmComponents(session)[0].components[0].data;
	assert.equal(approve().custom_id, 'award:approve');
	assert.equal(!!approve().disabled, false);
	Warnings.add(session, 'INVALID_OUTCOME');
	assert.equal(approve().disabled, true);
	assert.ok(Render.dmEmbeds(session, Duel).length >= 1, 'renders without throwing');
});

/*========*\
|*  DUEL  *|
\*========*/

// 1v1 at level 5 (cap 500): the winner takes 75% of the loser's cap, the loser 25%; gold follows the purse
test('duel calculate: 1v1 rewards and multipliers', () => {
	const session = duelSession([pc('u1', 'Alpha', 5, { win: 1 }), pc('u2', 'Beta', 5, { win: 0, hpCur: 0 })]);
	Duel.calculate(session);
	const get = (char, kind) => session.rewards.find(r => r.char === char && r.kind === kind);
	assert.equal(get('Alpha', 'xp').calculated, 375);
	assert.equal(get('Beta', 'xp').calculated, 125);
	assert.ok(near(get('Alpha', 'xp').calc.mult, 0.75));
	assert.ok(near(get('Alpha', 'gp').calc.mult, 0.75), 'gold uses the same multiplier as exp');
	assert.equal(get('Alpha', 'gp').calculated, 12, '75% of the 16 gp purse');
	assert.equal(get('Beta', 'gp').calculated, 4);
});

// A DM override survives recalculation, and the daily multiplier follows the overridden exp
test('duel calculate keeps overrides and rescales the multiplier', () => {
	const session = duelSession([pc('u1', 'Alpha', 5, { win: 1 }), pc('u2', 'Beta', 5, { win: 0, hpCur: 0 })]);
	Duel.calculate(session);
	session.rewards.find(r => r.char === 'Alpha' && r.kind === 'xp').override = 200;
	Duel.calculate(session);
	const xp = session.rewards.find(r => r.char === 'Alpha' && r.kind === 'xp');
	const gp = session.rewards.find(r => r.char === 'Alpha' && r.kind === 'gp');
	assert.equal(xp.override, 200);
	assert.equal(xp.calculated, 375);
	assert.ok(near(xp.calc.mult, 0.4));
	assert.ok(near(gp.calc.mult, 0.4));
	assert.equal(Render.amountOf(xp), 200);
});

// Two players with two characters each: auto-grouped by user (2 v 2), and the team survives a round trip
test('duel teams: characters of one user form a team, and survive session round trips', () => {
	const session = duelSession([
		pc('u1', 'Alpha', 5), pc('u1', 'Aster', 4),
		pc('u2', 'Beta', 5, { hpCur: 0 }), pc('u2', 'Bram', 3, { hpCur: 0 }),
	]);
	let duelData = Duel.toDuelData(session);
	duelData = Teams.resetTeams(duelData);
	duelData = Teams.aggregateTeams(duelData);
	assert.equal(Teams.matchup(duelData), '2 v 2');
	assert.equal(duelData.errors.USER_GROUP, true);
	Duel.fromDuelData(session, duelData);
	assert.deepEqual(session.typeData.teams, [['u1'], ['u2']], 'sorted by remaining HP');
	assert.ok(Warnings.has(session, 'USER_GROUP'));
	assert.equal(Teams.matchup(Duel.toDuelData(session)), '2 v 2');
});

// A DM who regrouped the teams and then edits only the outcome keeps the "Manual groups" warning
test('rebuilding duel data keeps the manual-groups warning', () => {
	const session = duelSession([pc('u1', 'Alpha', 5), pc('u2', 'Beta', 5, { hpCur: 0 }), pc('u3', 'Cato', 5)]);
	session.typeData.teams = [['u1', 'u3'], ['u2']];
	Warnings.add(session, 'MANUAL_GROUP');
	Duel.fromDuelData(session, Duel.toDuelData(session));
	assert.ok(Warnings.has(session, 'MANUAL_GROUP'));
});

// Discord refuses a message whose embeds total more than 6000 characters; extra fields are cut with a note
test('rendered embeds stay under the per-message limit', () => {
	const fields = Array.from({ length: 60 }, (_, i) => ({ name: `Field ${i}`, value: 'x'.repeat(900) }));
	const embeds = Render.paginate({ title: 'Big', footer: 'Logged at', timestamp: 1765200000 }, fields);
	const total = embeds.reduce((sum, e) => sum + (e.data.title?.length ?? 0) + (e.data.description?.length ?? 0) +
		(e.data.footer?.text?.length ?? 0) + (e.data.fields ?? []).reduce((s, f) => s + f.name.length + f.value.length, 0), 0);
	assert.ok(total <= 6000, `total ${total}`);
	assert.equal(embeds.at(-1).data.fields.at(-1).name, '…');
});

// Auto-close: no prompt is shown; the detected outcome is used and the decision is recorded
test('headless resolve takes the defaults and records them', async () => {
	const session = duelSession([pc('u1', 'Alpha', 5), pc('u2', 'Beta', 5, { hpCur: 0 })], { auto: true });
	await Duel.resolve(session, { ui: createHeadlessUi(session) });
	assert.equal(session.participants.find(p => p.char === 'Alpha').extra.win, 1);
	assert.equal(session.participants.find(p => p.char === 'Beta').extra.win, 0);
	assert.equal(Warnings.isBlocked(session), false);
});

// Auto-close with nobody down: submitted anyway, with Approve blocked until a DM sets the outcome
test('headless resolve with no clear outcome blocks approval', async () => {
	const session = duelSession([pc('u1', 'Alpha', 5), pc('u2', 'Beta', 5)], { auto: true });
	await Duel.resolve(session, { ui: createHeadlessUi(session) });
	assert.ok(Warnings.has(session, 'INVALID_OUTCOME'));
	assert.equal(Warnings.isBlocked(session), true);
	assert.ok(session.history.some(h => h.action === 'auto_decision' && h.detail.prompt === 'Duel outcome'));
});

/*==========================*\
|*  PIPELINE AND APPROVAL   *|
\*==========================*/

/// Fake Discord: channels whose send() returns messages that keep attachments in memory.
/// global fetch is replaced so Session.read can download session.json.
function fakeDiscord() {
	const blobs = new Map();
	const sent = [];		// every message posted, { channel, payload, message }
	let next = 0;
	const makeMessage = (channelId, payload) => {
		const id = String(9000 + ++next);	// Numeric, like real ids, so message links parse
		const message = {
			id, url: `https://discord.com/channels/1/${channelId}/${id}`,
			attachments: new Map(), content: payload.content, embeds: payload.embeds, components: payload.components,
			deleted: false,
			async fetch() { return message; },
			async edit(p) {
				if (p.attachments) message.attachments = new Map(p.attachments.map(a => [a.id, a]));
				for (const file of p.files ?? []) {
					const url = `mem://${id}/${++next}`;
					blobs.set(url, file.attachment.toString());
					message.attachments.set(`a${next}`, { id: `a${next}`, name: file.name, url });
				}
				if (p.embeds) message.embeds = p.embeds;
				if (p.components) message.components = p.components;
				return message;
			},
			async delete() { message.deleted = true; },
		};
		return message;
	};
	const channels = new Map();
	const channel = (cid) => {
		if (!channels.has(cid)) channels.set(cid, {
			id: cid,
			async send(payload) {
				const message = makeMessage(cid, payload);
				await message.edit({ files: payload.files ?? [] });
				sent.push({ channel: cid, payload, message });
				return message;
			},
		});
		return channels.get(cid);
	};
	const guild = {
		client: { user: { id: 'bot' } },
		channels: {
			resolve: (cid) => channel(cid),
			async fetch(cid) { return { messages: { fetch: async (mid) => sent.find(s => s.message.id === mid)?.message ?? null } }; },
		},
	};
	globalThis.fetch = async (url) => ({ ok: true, json: async () => JSON.parse(blobs.get(url)) });
	return { guild, sent, channel };
}

/// A ledger with dailyExp and UnbelievaBoat in memory
function memoryLedger() {
	const records = new Map();
	const payments = [];
	const key = ({ char, user, type }) => `${user}|${char}|${type}`;
	const copy = (v) => JSON.parse(JSON.stringify(v));
	const ledger = createLedger({
		daily: { async get(k) { return copy(records.get(key(k)) ?? []); }, async set(k, days) { records.set(key(k), copy(days)); } },
		payer: { async pay(user, amount) { payments.push({ user, amount }); } },
	});
	return { ledger, records, payments, key };
}

/// The Duel adapter's pure parts, with gather/identify/validate replaced by fixed participants
function fakeDuelAdapter(participants) {
	return {
		...Duel,
		async channels(session) { session.channel = 'mech-test'; return { lock: ['mech-test'] }; },
		async gather(session) { session.typeData = { rounds: 2, teams: [], outcome: null }; session.urls = { source: null }; },
		async identify() {},
		validate(session) { session.participants = participants.map(p => JSON.parse(JSON.stringify(p))); return { blocking: false }; },
		beforeSubmit: undefined,
		close: undefined,
	};
}

// An archived duel runs without prompts, reaches the DMs with AUTO_CLOSED, and its session.json is on the message.
// Approve applies it once (a second Approve is refused); undo reverses the daily total.
test('auto-closed duel: submit, approve once, undo', async () => {
	const { guild, sent } = fakeDiscord();
	const { ledger, records, payments } = memoryLedger();
	Approval.setLedger(ledger);
	const adapter = fakeDuelAdapter([pc('u1', 'Alpha', 5), pc('u2', 'Beta', 5, { hpCur: 0 })]);

	const result = await Pipeline.run(adapter, { channel: { id: 'thread', guild }, auto: true, trigger: 'archive' });
	assert.equal(result.ok, true, result.error?.stack);
	const dm = sent.find(s => s.payload.files?.length)?.message;
	assert.ok(dm, 'the DM approval message carries session.json');

	let session = await Session.read(dm);
	assert.equal(session.status, 'awaiting_dm');
	assert.ok(Warnings.has(session, 'AUTO_CLOSED'));
	// No auto_decision here: a 1v1 with a clear winner never prompts, even interactively
	// (the "no clear outcome" test covers a recorded default)
	assert.equal(session.history.some(h => h.action === 'auto_decision'), false);
	assert.equal([...dm.attachments.values()].filter(a => a.name === 'session.json').length, 1);

	const at = Session.now();
	await Approval.approve(session, adapter, { message: dm, guild, by: 'dm1', at });
	session = await Session.read(dm);
	assert.equal(session.status, 'approved');
	assert.equal(session.messages.log.length, 1, 'one log post');
	const alpha = records.get(`u1|Alpha|duel`).find(d => d.day === dayOf(session.loggedAt));
	assert.ok(near(alpha.mult, 0.75));

	await assert.rejects(Approval.approve(session, adapter, { message: dm, guild, by: 'dm2', at }), /already approved/);
	assert.ok(near(records.get(`u1|Alpha|duel`)[0].mult, 0.75), 'counted once');

	await Approval.undo(session, adapter, { message: dm, guild, by: 'dm1', at });
	session = await Session.read(dm);
	assert.equal(session.status, 'awaiting_dm');
	assert.equal(session.applied, null);
	assert.equal(records.get(`u1|Alpha|duel`)[0].mult, 0, 'daily total reversed');
	assert.equal(session.messages.log.length, 0);
	assert.ok(sent.find(s => s.channel !== sent[0].channel && s.message.deleted), 'log post deleted');
	assert.deepEqual(payments, [], 'nothing over the cap, so no RPP');
});

// With 0.75 of the day already used, a 0.75 award gets 0.25: the excess 0.5 is paid as 500 RPP, and undo refunds it
test('exp over the daily cap is paid as RPP, and undo refunds it', async () => {
	const { guild, sent } = fakeDiscord();
	const { ledger, records, payments, key } = memoryLedger();
	Approval.setLedger(ledger);
	const adapter = fakeDuelAdapter([pc('u1', 'Alpha', 5), pc('u2', 'Beta', 5, { hpCur: 0 })]);

	const result = await Pipeline.run(adapter, { channel: { id: 'thread2', guild }, auto: true, trigger: 'archive' });
	assert.equal(result.ok, true, result.error?.stack);
	const dm = sent.find(s => s.payload.files?.length).message;
	let session = await Session.read(dm);
	records.set(key({ char: 'Alpha', user: 'u1', type: 'duel' }),
		[{ day: dayOf(session.loggedAt), mult: 0.75, sessions: [{ id: 'earlier', mult: 0.75, rpp: 0, paid: false }] }]);

	await Approval.approve(session, adapter, { message: dm, guild, by: 'dm1', at: Session.now() });
	session = await Session.read(dm);
	const alpha = session.applied.chars.find(c => c.char === 'Alpha');
	assert.ok(near(alpha.allowed, 0.25));
	assert.equal(alpha.rppOverflow, 500);
	assert.equal(alpha.recorded.xp, 125, 'exp trimmed to the remaining allowance');
	assert.deepEqual(payments, [{ user: 'u1', amount: 500 }]);
	assert.ok(Warnings.has(session, 'CAP_OVERFLOW'));

	await Approval.undo(session, adapter, { message: dm, guild, by: 'dm1', at: Session.now() });
	assert.deepEqual(payments, [{ user: 'u1', amount: 500 }, { user: 'u1', amount: -500 }]);
	session = await Session.read(dm);
	assert.equal(Warnings.has(session, 'CAP_OVERFLOW'), false);
});

// A run that can't continue is cancelled, not failed, and releases its lock
test('a blocking validation cancels the run and unlocks the channel', async () => {
	const { guild } = fakeDiscord();
	const adapter = { ...fakeDuelAdapter([]), validate: () => ({ blocking: true, message: 'Not enough players' }) };
	const result = await Pipeline.run(adapter, { channel: { id: 'thread3', guild }, auto: true, trigger: 'archive' });
	assert.equal(result.ok, false);
	assert.equal(result.cancelled, true);
	assert.equal(result.session.status, 'cancelled');
	assert.equal(require('../../utilities/mutexUtils.js').test('mech-test'), false);
	assert.ok(result.error instanceof AwardCancelled);
});
