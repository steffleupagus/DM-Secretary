/// approval.js tests (stages 2a and 2b): every DM button on an award the pipeline really posted.
/// No Discord connection: channels and messages are stand-ins that keep their content, so each click reads back the
/// award.json that the last one saved.
const test = require('node:test');
const assert = require('node:assert/strict');

// The same config approval.js picks, whichever mode the tests run in
const config = require(`../../config/${process.env.mod || ''}_config.json`);
const Awards = require('../../utilities/awards/index.js');
const { TEXT } = require('../../utilities/awards/constants.js');
const { createLedger } = require('../../utilities/awards/ledger.js');
const { createPayout } = require('../../utilities/awards/payout.js');
const issues = require('../../utilities/awards/issues.js');
const record = require('../../utilities/awards/record.js');
const { expFromMult } = require('../../utilities/awards/rules/exp.js');
const { dmComponents } = require('../../utilities/awards/dmMessage.js');
const { link } = require('../../utilities/awards/format.js');
const store = require('../../utilities/awards/store.js');
const echo = require('../../utilities/awards/types/_echo.js');
const Mutex = require('../../utilities/mutexUtils.js');
const { memoryStore, makeAward } = require('./helpers/ledgerHelpers.js');

const USER = '100000000000000001', STAFF = '100000000000000002', SCENE = '200000000000000001';
/// The buttons on an award in each settled state
const buttonsOf = (...actions) => actions.map(a => `awardecho.${a}`);
const PENDING = buttonsOf('approve', 'reject', 'note', 'override', 'calcs', 'inspect');
const APPROVED = buttonsOf('undo', 'note', 'calcs', 'inspect');
const REJECTED = buttonsOf('reopen', 'note', 'calcs', 'inspect');
const LOG = config.DEV ? config.debug.xpLog : config.chan.xpLog;

// _echo, but its RP starts at the message ctx.args.start, so there is something to react to
Awards.registerType('test', { ...echo, gather: (ctx) => { ctx.sources[0].start = ctx.args.start; return echo.gather(ctx); } });

// ── Stand-ins ───────────────────────────────────────────────────────────

/// A Discord with channels that appear when first fetched. `files` holds every uploaded attachment by URL.
function makeDiscord()
{
	const files = new Map(), channels = new Map();
	let nextId = 300000000000000000n;

	function makeMessage(channel)
	{
		const message = {
			id: String(nextId++), channelId: channel.id, channel, view: {}, attachments: [], reactions: new Set(),
			/// Apply a send or edit the way Discord does: only the parts in the payload change
			apply({ files: added = [], attachments, ...view })
			{
				if (attachments)
					message.attachments = [];
				for (const file of added)
				{
					const url = `https://cdn.test/${files.size}`;
					files.set(url, file.attachment.toString());
					message.attachments.push({ name: file.name, url });
				}
				// Copied, because later changes to our objects can't reach a message that was already sent
				Object.assign(message.view, structuredClone(view));
				return message;
			},
			edit: async (payload) => message.apply(payload),
			fetch: async () => message,
			delete: async () => { channel.all.delete(message.id); },
			react: async (emoji) => { message.reactions.add(emoji); },
		};
		// Same shape as discord.js: reactions.resolve(emoji)?.users.remove()
		message.reactions.resolve = (emoji) =>
			message.reactions.has(emoji) ? { users: { remove: async () => message.reactions.delete(emoji) } } : null;
		return message;
	}

	function makeChannel(id)
	{
		const channel = {
			id, all: new Map(),
			async send(payload)
			{
				const message = makeMessage(channel).apply(payload);
				channel.all.set(message.id, message);
				return message;
			},
			messages: {
				fetch: async ({ message }) => channel.all.get(message) ?? Promise.reject(new Error('Unknown Message')),
				// 10008 is Discord's code for a message that doesn't exist
				delete: async (id) => { if (!channel.all.delete(id)) throw Object.assign(new Error('Unknown Message'), { code: 10008 }); },
			},
		};
		return channel;
	}

	const get = (id) => channels.get(id) ?? channels.set(id, makeChannel(id)).get(id);
	return { files, get, client: { channels: { fetch: async (id) => get(id) } } };
}

///
/// Post a test award and return what a test needs to click on it:
///   message        the DM message;  saved() is the award.json on it right now
///   click(action)  click a button, as STAFF. Options replace parts of deps or of the interaction.
///   sent           every RPP payment as [user, amount]
///   told           the private messages the clicker got;  shown: the embeds only they saw
/// Echo Hero already earned a full day (3 mult) elsewhere, so the whole award overflows and is paid as RPP.
///
async function setup(t, { characters, award = null } = {})
{
	const discord = makeDiscord();
	t.mock.method(globalThis, 'fetch', async (url) => ({ ok: true, status: 200, json: async () => JSON.parse(discord.files.get(url)) }));
	const memory = memoryStore();
	const sent = [], told = [], shown = [];
	/// A ledger, payout and lock table as after a restart: only the database is shared
	const boot = () =>
	{
		const ledger = createLedger({ store: memory });
		const payer = { pay: async (user, amount) => { sent.push([user, amount]); } };
		return { ledger, payout: createPayout({ ledger, payer }), mutex: new Mutex.constructor() };
	};
	const deps = boot();
	const scene = discord.get(SCENE);
	const start = await scene.send({ content: 'RP starts here' });

	let message;
	if (award)
		message = await store.create(discord.get(config.debug.scene), award, {});
	else
	{
		const interaction = { user: { id: USER }, channel: scene, client: discord.client, editReply: async () => {},
							  followUp: async () => ({ delete: async () => {} }) };
		const result = await Awards.close('test', { interaction, args: { characters, start: start.id } },
										  { ...deps, getPairs: async () => [], ask: async () => true });
		assert.equal(result.ok, true);
		message = result.message;
		await deps.ledger.apply(makeAward('scene', 'earlier', result.award.loggedAt, [{ user: USER, char: 'Echo Hero', level: 10, mult: 3 }]));
	}

	const interactionFor = (action, extra) => ({
		customId: `awardecho.${action}`, user: { id: STAFF }, client: discord.client, channel: message.channel, message,
		deferUpdate: async () => {}, followUp: async (p) => { (p.embeds ? shown : told).push(p.embeds ?? p.content); }, ...extra,
	});
	return {
		discord, deps, boot, memory, sent, told, shown, scene, start, message,
		log: discord.get(LOG), debug: discord.get(config.debug.scene),
		saved: () => record.parse(JSON.parse(discord.files.get(message.attachments[0].url))),
		buttons: () => message.view.components.flatMap(row => row.components.map(b => b.custom_id)),
		click: (action, { interaction, ...replace } = {}) =>
			Awards.handleComponent('test', interactionFor(action, interaction), { ...deps, ...replace }),
	};
}

/// Hide the expected error output of a failing action
const quiet = (t) => t.mock.method(console, 'error', () => {});
/// An award without the parts that differ between two approvals: the history and the ids of the log posts
const comparable = (award) => ({ ...award, history: null, messages: { ...award.messages, log: null } });
/// Text of a message's embeds
const textOf = (message) => JSON.stringify(message.view.embeds);

/// Text of the notes post, which is below the DM message. '' if there is none.
const notesOf = (s) => (s.saved().messages.notes ?? []).map(({ channel, id }) => textOf(s.discord.get(channel).all.get(id))).join('');

/// Click options that answer the override questions: character number `i`'s `field` becomes `value` (null = remove it)
const CAST = ['Echo Hero', 'Echo Innkeeper', 'Echo Legend'];
const answer = (i, field, value, reason = 'Because') =>
	({ askOverride: async () => ({ pid: `${USER}:${CAST[i]}`, field, value, reason }) });

// ── Approve and undo ────────────────────────────────────────────────────

test('a posted award has buttons for its command', async (t) => {
	const s = await setup(t);
	assert.deepEqual(s.buttons(), PENDING);
});

test('approve charges, pays, posts the log and leaves an Undo button', async (t) => {
	const s = await setup(t);
	const { ok } = await s.click('approve');
	assert.equal(ok, true);
	const award = s.saved();
	assert.equal(award.status, 'approved');
	// The hero's day was already full, so the whole award became RPP, paid once. Nobody else is owed any.
	const [hero] = award.participants;
	assert.equal(hero.cap.appliedMult, 0);
	assert.ok(hero.reward.rpp.paid > 0);
	assert.deepEqual(s.sent, [[USER, hero.reward.rpp.paid]]);
	// The NPC and the Level 20 are recorded as waiting for a choice
	assert.equal((await s.deps.ledger.pendingOn(award.dayKey)).length, 2);
	// One log post, remembered for undo, and a ✅ where the RP started
	assert.deepEqual(award.messages.log.map(m => m.id), [...s.log.all.keys()]);
	assert.equal(s.log.all.size, 1);
	assert.ok(s.start.reactions.has(config.emoji.yes));
	// It pings the player, once for all their characters. In DEV the ~ keeps it from reaching anyone.
	assert.equal([...s.log.all.values()][0].view.content, `<${config.DEV ? '~' : '@'}${USER}>`);
	// Only what finds the post again is saved, not the ping
	assert.deepEqual(Object.keys(award.messages.log[0]).sort(), ['channel', 'id', 'user']);
	// The DM message links to that post
	assert.ok(textOf(s.message).includes(link(LOG, award.messages.log[0].id)));
	// The DM message says who approved it
	assert.ok(textOf(s.message).includes(`Approved by <@${STAFF}>`));
	assert.deepEqual(s.buttons(), APPROVED);
	// The history has the action and what it changed
	assert.deepEqual(award.history.map(h => [h.user, h.action]), [[STAFF, 'approve']]);
	assert.ok(award.history[0].diff.some(d => d.path === 'status' && d.from === 'pending' && d.to === 'approved'));
	assert.equal(s.deps.mutex.test(s.message.id), false);
});

test('an action that works posts nothing to the debug channel', async (t) => {
	const s = await setup(t);
	await s.click('approve');
	await s.click('undo');
	// What changed is in the award's history; debug is only for problems
	assert.equal(s.debug.all.size, 0);
	assert.equal(s.saved().history.length, 2);
});

test('approve → undo → approve ends up the same, even with a restart between clicks', async (t) => {
	const s = await setup(t);
	await s.click('approve');
	const first = s.saved(), dayKey = first.dayKey;
	const usage = structuredClone(await s.memory.all()).map(r => [r.char, r.days[dayKey].awards.map(c => [c.pid, c.appliedMult, c.rppPaid])]);
	const paid = first.participants[0].reward.rpp.paid;

	// Undo: RPP taken back, log post and ✅ gone, nothing left in the caps, and all buttons back
	assert.equal((await s.click('undo', s.boot())).ok, true);
	const undone = s.saved();
	assert.equal(undone.status, 'pending');
	assert.ok(undone.participants.every(p => p.cap === null && !p.reward.rpp.paid));
	assert.deepEqual(s.sent, [[USER, paid], [USER, -paid]]);
	assert.equal(s.log.all.size, 0);
	assert.ok(!textOf(s.message).includes('[Link]'), 'no link to a deleted post');
	assert.equal(s.start.reactions.size, 0);
	assert.deepEqual(await s.deps.ledger.pendingOn(dayKey), []);
	assert.deepEqual(s.buttons(), PENDING);
	// DMs see projected caps again, though none are saved
	assert.ok(textOf(s.message).includes('Projected: '));

	// Approving again gives the same award, caps and payment
	assert.equal((await s.click('approve', s.boot())).ok, true);
	assert.deepEqual(comparable(s.saved()), comparable(first));
	const again = (await s.memory.all()).map(r => [r.char, r.days[dayKey].awards.map(c => [c.pid, c.appliedMult, c.rppPaid])]);
	assert.deepEqual(again, usage);
	assert.deepEqual(s.sent.at(-1), [USER, paid]);
	assert.equal(s.sent.length, 3);
	assert.deepEqual(s.saved().history.map(h => h.action), ['approve', 'undo', 'approve']);
});

test('a double click does nothing the second time', async (t) => {
	const s = await setup(t);
	// Two clicks at once: one is refused while the other works
	const results = await Promise.all([s.click('approve'), s.click('approve')]);
	assert.deepEqual(results.map(r => r.error?.code ?? 'ok').sort(), ['LOCKED', 'ok']);
	// A click that arrives late is refused because of the status
	assert.equal((await s.click('approve')).error.code, 'WRONG_STATUS');
	assert.equal(s.sent.length, 1);
	assert.equal(s.log.all.size, 1);
	// Both were told why, and the message still shows the approved award
	assert.deepEqual(s.told, [TEXT.ERROR.LOCKED, TEXT.ERROR.WRONG_STATUS]);
	assert.equal(s.saved().status, 'approved');
});

test('an approved award can\'t be rejected', async (t) => {
	const s = await setup(t);
	await s.click('approve');
	const { error } = await s.click('reject', { askReason: async () => ({ reason: null, silent: false }) });
	assert.equal(error.code, 'WRONG_STATUS');
	assert.equal(s.saved().status, 'approved');
});

test('a serious problem disables Approve and refuses the click', async (t) => {
	// Only duels have one so far: nobody could tell who won
	const award = makeAward('duel', null, Date.now(), [{ user: USER, char: 'Aria', level: 10, mult: 0.75 }]);
	issues.add(award, 'DUEL.OUTCOME_UNRESOLVED');
	const [approve, reject] = dmComponents(award, 'duel')[0].components;
	assert.deepEqual([approve.disabled, reject.disabled], [true, false]);
	// A click from an out-of-date message changes nothing
	const s = await setup(t, { award });
	const { error } = await s.click('approve');
	assert.equal(error.code, 'BLOCKED');
	assert.equal(s.saved().status, 'pending');
	assert.deepEqual(await s.memory.all(), []);
});

test('all pages of a large award are updated', async (t) => {
	const s = await setup(t, { characters: 60 });
	assert.ok(s.saved().messages.pages.length > 0);
	await s.click('approve');
	const { pages } = s.saved().messages;
	for (const { channel, id } of pages)
		assert.ok(!textOf(s.discord.get(channel).all.get(id)).includes('Projected'), id);
	// No earlier page was left behind with old numbers
	assert.equal([...s.message.channel.all.values()].filter(m => textOf(m).includes('Projected')).length, 0);
});

test('a button on another message works through its pointer', async (t) => {
	const s = await setup(t);
	const pointer = store.pointer.encode(s.message);
	// The message it was clicked on holds no award
	const { ok } = await s.click(`approve:${pointer}`, { interaction: { message: s.start } });
	assert.equal(ok, true);
	assert.equal(s.saved().status, 'approved');
});

// ── Interrupted actions ─────────────────────────────────────────────────

test('a failed payment leaves the award resumable, and approving again finishes it', async (t) => {
	quiet(t);
	const s = await setup(t);
	const failing = createPayout({ ledger: s.deps.ledger, payer: { pay: async () => { throw new Error('502'); } } });
	const { error } = await s.click('approve', { payout: failing });
	assert.equal(error.code, 'PAYOUT_FAILED');
	// Only Approve is left, the message says why, and the failed attempt isn't in the history
	assert.equal(s.saved().status, 'applying');
	assert.deepEqual(s.saved().history, []);
	assert.deepEqual(s.buttons(), ['awardecho.approve']);
	assert.ok(textOf(s.message).includes('click Approve again'));
	assert.deepEqual(s.told, [TEXT.ERROR.PAYOUT_FAILED]);
	// The debug report has everything needed to look into it: the error, who clicked, the DM message and the award as it
	// was at that moment, with the caps already charged
	const [problem] = s.debug.all.values();
	const [embed] = problem.view.embeds;
	const field = (name) => embed.fields.find(f => f.name === name).value;
	assert.ok(embed.title.includes('PAYOUT_FAILED') && embed.description.includes('502'));
	assert.deepEqual([field('Stage'), field('By')], ['approve', `<@${STAFF}>`]);
	assert.ok(field('Award').endsWith(s.message.id));
	const attached = JSON.parse(s.discord.files.get(problem.attachments[0].url));
	assert.equal(attached.status, 'applying');
	assert.ok(attached.participants[0].cap);
	assert.equal(s.log.all.size, 0);
	// The next click pays and finishes
	assert.equal((await s.click('approve')).ok, true);
	assert.equal(s.saved().status, 'approved');
	assert.equal(s.sent.length, 1);
	assert.equal(s.log.all.size, 1);
});

test('a crash after paying doesn\'t pay again', async (t) => {
	quiet(t);
	const s = await setup(t);
	// Only the first save (the write-ahead) gets through, as if the bot died before the last one
	const { edit } = s.message;
	let edits = 0;
	s.message.edit = async (payload) => { if (edits++) throw new Error('crash'); return edit(payload); };
	assert.equal((await s.click('approve')).ok, false);
	assert.equal(s.sent.length, 1);
	// award.json knows nothing of the payment, only that an approval was started; its button still works
	assert.equal(s.saved().status, 'applying');
	assert.equal(s.saved().participants[0].reward.rpp.paid, null);
	assert.deepEqual(s.buttons(), ['awardecho.approve']);
	// After the restart
	s.message.edit = edit;
	assert.equal((await s.click('approve', s.boot())).ok, true);
	assert.equal(s.sent.length, 1, 'paid once');
	assert.equal(s.saved().participants[0].reward.rpp.paid, s.sent[0][1]);
});

test('an undo that fails halfway is finished by the next click, without taking RPP twice', async (t) => {
	quiet(t);
	const s = await setup(t);
	await s.click('approve');
	// The log post can't be deleted at first (any error except "already gone")
	const remove = s.log.messages.delete;
	s.log.messages.delete = async () => { throw new Error('503'); };
	assert.equal((await s.click('undo')).ok, false);
	assert.equal(s.saved().status, 'reverting');
	assert.deepEqual(s.buttons(), ['awardecho.undo']);
	s.log.messages.delete = remove;
	assert.equal((await s.click('undo')).ok, true);
	assert.equal(s.saved().status, 'pending');
	assert.equal(s.log.all.size, 0);
	// One payment and one refund
	assert.equal(s.sent.length, 2);
});

test('undo works when the log post and the RP are already deleted', async (t) => {
	quiet(t);
	const s = await setup(t);
	await s.click('approve');
	s.log.all.clear();
	await s.start.delete();
	assert.equal((await s.click('undo')).ok, true);
	assert.deepEqual(s.saved().messages.log, []);
});

// ── Reject and reopen ───────────────────────────────────────────────────

test('reject with a reason tells the players; reopen removes both, and it can be approved', async (t) => {
	const s = await setup(t);
	const before = s.saved();
	await s.click('reject', { askReason: async () => ({ reason: 'Out of character', silent: false }) });
	assert.equal(s.saved().status, 'rejected');
	assert.deepEqual(s.buttons(), REJECTED);
	// The reason is on the DM message and in the players' post, which has no rewards
	const [post] = s.log.all.values();
	assert.ok(textOf(s.message).includes('Out of character') && textOf(post).includes('Out of character'));
	assert.ok(textOf(post).includes('Scene Rejected'));
	// Nobody got anything, so nobody is pinged
	assert.equal(post.view.content, undefined);
	// Nothing was charged or paid
	assert.deepEqual(s.sent, []);
	assert.deepEqual(await s.deps.ledger.pendingOn(before.dayKey), []);

	// Reopened: the same award as before, without the reason or the post
	assert.equal((await s.click('reopen')).ok, true);
	assert.deepEqual(comparable(s.saved()), comparable(before));
	assert.equal(s.log.all.size, 0);

	// Approving it works as usual: one post, the approval
	assert.equal((await s.click('approve')).ok, true);
	assert.equal(s.log.all.size, 1);
	assert.ok(textOf([...s.log.all.values()][0]).includes('Scene Approved'));
});

test('a silent rejection posts nothing to the log', async (t) => {
	const s = await setup(t);
	await s.click('reject', { askReason: async () => ({ reason: null, silent: true }) });
	assert.equal(s.saved().status, 'rejected');
	assert.equal(s.log.all.size, 0);
});

test('reopen keeps the DMs\' own notes and manual changes', async (t) => {
	const s = await setup(t);
	await s.click('note', { askNote: async () => ({ text: 'Keep me' }) });
	const before = s.saved().participants;
	await s.click('override', answer(0, 'mult', 2));
	await s.click('override', answer(0, 'xp', 900));
	const edited = s.saved();
	assert.notDeepEqual(edited.participants, before);
	await s.click('reject', { askReason: async () => ({ reason: 'Wrong amount', silent: true }) });
	await s.click('reopen');
	// Only the rejection's reason is gone. The amounts were worked out again, with the overrides still on top.
	assert.deepEqual(s.saved().comments, edited.comments);
	assert.deepEqual(s.saved().participants, edited.participants);
});

/// A reject menu that answers by itself: picks `value`, then types `reason` in the pop-up (null = closes it).
/// `seen` collects what was shown and removed.
function menuStub(value, reason = null)
{
	const seen = { modal: null, deleted: [] };
	const choice = {
		id: '1', values: [value], deferUpdate: async () => {}, showModal: async (modal) => { seen.modal = modal.toJSON(); },
		awaitModalSubmit: async ({ filter }) =>
		{
			// Someone else's pop-up must not count as the answer
			assert.equal(filter({ customId: 'other' }), false);
			assert.equal(filter({ customId: seen.modal.custom_id }), true);
			if (reason === null)
				throw new Error('time');
			return { deferUpdate: async () => {}, fields: { getTextInputValue: () => reason } };
		},
	};
	const menu = { id: 'menu', awaitMessageComponent: async () => choice };
	return { seen, interaction: { followUp: async () => menu, deleteReply: async (id) => { seen.deleted.push(id); } } };
}

test('the reject menu: a typed reason, and no reason', async (t) => {
	const s = await setup(t);
	const typed = menuStub('explain', 'Too short');
	assert.equal((await s.click('reject', { interaction: typed.interaction })).ok, true);
	assert.equal(s.saved().comments[0].text, 'Too short');
	assert.deepEqual(typed.seen.deleted, ['menu'], 'the menu is cleaned up');
	// "None" skips the pop-up but still tells the players
	await s.click('reopen');
	const none = menuStub('none');
	await s.click('reject', { interaction: none.interaction });
	assert.equal(none.seen.modal, null);
	assert.deepEqual(s.saved().comments, []);
	assert.equal(s.log.all.size, 1);
});

test('cancelling the reject menu, or closing the pop-up, changes nothing', async (t) => {
	const s = await setup(t);
	const before = s.saved();
	for (const { interaction } of [menuStub('cancel'), menuStub('explain')])
	{
		const { error } = await s.click('reject', { interaction });
		assert.equal(error.code, 'CANCELED');
		// Nothing was locked while they decided
		assert.equal(s.deps.mutex.test(s.message.id), false);
	}
	assert.deepEqual(s.saved(), before);
});

test('a rejection that can\'t be saved leaves no log post behind', async (t) => {
	quiet(t);
	const s = await setup(t);
	s.message.edit = async () => { throw new Error('503'); };
	const { ok } = await s.click('reject', { askReason: async () => ({ reason: null, silent: false }) });
	assert.equal(ok, false);
	assert.equal(s.log.all.size, 0);
	assert.equal(s.saved().status, 'pending');
});

test('an unknown button is reported and changes nothing', async (t) => {
	quiet(t);
	const s = await setup(t);
	const { error } = await s.click('constructor');
	assert.equal(error.code, 'UNKNOWN');
	assert.equal(s.saved().status, 'pending');
});

// ── Note, override, calcs and inspect ───────────────────────────────────

test('a mult override works out the rewards again, and removing it restores them', async (t) => {
	const s = await setup(t);
	const before = s.saved();
	assert.equal((await s.click('override', answer(0, 'mult', 2, 'Great scene'))).ok, true);
	const [hero, ...others] = s.saved().participants;
	// The earned mult is kept next to the override; only this character changed
	assert.deepEqual([hero.mult, hero.multOverride], [before.participants[0].mult, 2]);
	assert.equal(hero.reward.xp.calc, expFromMult('scene', 10, 2));
	assert.deepEqual(others, before.participants.slice(1));
	// DMs see that it was changed on the DM message, and why in the notes post
	assert.ok(textOf(s.message).includes('Manual override: `2x`') && !textOf(s.message).includes('Great scene'));
	assert.ok(notesOf(s).includes('Great scene') && notesOf(s).includes('Echo Hero'));
	// The history says who changed what
	const { user, action, diff } = s.saved().history.at(-1);
	assert.deepEqual([user, action], [STAFF, 'override']);
	assert.ok(diff.some(d => d.path === 'participants[0].multOverride' && d.from === null && d.to === 2));

	// An empty value removes it, down to the same amounts
	await s.click('override', answer(0, 'mult', null));
	assert.deepEqual(s.saved().participants, before.participants);
	assert.ok(!textOf(s.message).includes('Manual override'));
});

test('a kind override changes only that kind, and is what gets paid', async (t) => {
	const s = await setup(t);
	const before = s.saved().participants[0];
	await s.click('override', answer(0, 'rpp', 250, 'Won a bet'));
	const hero = s.saved().participants[0];
	assert.deepEqual(hero, { ...before, reward: { ...before.reward, rpp: { ...before.reward.rpp, override: 250 } } });
	assert.ok(textOf(s.message).includes('Manual override: '));
	// Approved: the 250 comes on top of the RPP for going past the cap
	await s.click('approve');
	const { rpp } = s.saved().participants[0].reward;
	assert.ok(rpp.overflow > 0);
	assert.deepEqual(s.sent, [[USER, 250 + rpp.overflow]]);
	// Players see the amount, but neither the override nor the reason
	const [post] = s.log.all.values();
	assert.ok(!textOf(post).includes('Won a bet') && !textOf(post).includes('Manual override'));
});

test('undo takes back an overridden award exactly, and keeps the overrides', async (t) => {
	const s = await setup(t);
	await s.click('override', answer(0, 'mult', 2));
	await s.click('override', answer(0, 'xp', 900));
	const edited = s.saved();
	await s.click('approve');
	assert.equal(s.saved().participants[0].cap.overflowMult, 2);
	await s.click('undo');
	assert.deepEqual(comparable(s.saved()), comparable(edited));
	// Every RPP that was paid has come back, and no cap usage is left
	assert.equal(s.sent.reduce((sum, [, amount]) => sum + amount, 0), 0);
	const left = (await s.memory.all()).flatMap(r => r.days[edited.dayKey]?.awards ?? []).filter(c => c.awardId === edited.id);
	assert.deepEqual(left, []);
});

test('amounts can only be changed while the award is pending', async (t) => {
	const s = await setup(t);
	await s.click('approve');
	const before = s.saved();
	// Refused before any question is asked
	const { error } = await s.click('override', { askOverride: async () => assert.fail('asked anyway') });
	assert.equal(error.code, 'WRONG_STATUS');
	assert.deepEqual(s.saved(), before);
});

test('an override that no longer fits when it is sent is refused', async (t) => {
	const s = await setup(t);
	// The award is approved by someone else while this DM is still typing
	const late = { askOverride: async () => { await s.click('approve'); return { pid: `${USER}:Echo Hero`, field: 'xp', value: 1, reason: 'x' }; } };
	assert.equal((await s.click('override', late)).error.code, 'WRONG_STATUS');
	assert.equal(s.saved().participants[0].reward.xp.override, null);
	// The same for a character who isn't in the award, and for exp on an NPC nobody has assigned
	const other = await setup(t);
	const nobody = { askOverride: async () => ({ pid: `${USER}:Nobody`, field: 'xp', value: 1, reason: 'x' }) };
	for (const typed of [nobody, answer(1, 'xp', 1)])
		assert.equal((await other.click('override', typed)).error.code, 'WRONG_STATUS');
	assert.deepEqual(other.saved().history, []);
});

test('notes go to one post of their own, and to log posts that are already there', async (t) => {
	const s = await setup(t);
	const add = (text) => s.click('note', { askNote: async () => ({ text }) });
	assert.equal((await add('Lovely RP')).ok, true);
	// The two posts link to each other, and the DM message doesn't have the note itself
	const [ref] = s.saved().messages.notes;
	assert.ok(notesOf(s).includes('Lovely RP') && notesOf(s).includes(link(s.message.channelId, s.message.id)));
	assert.ok(textOf(s.message).includes(link(ref.channel, ref.id)) && !textOf(s.message).includes('Lovely RP'));
	assert.equal(s.log.all.size, 0);
	await s.click('approve');
	const [post] = s.log.all.values();
	assert.ok(textOf(post).includes('Lovely RP'));
	// Added after approval: the same two posts are edited, and the award stays approved
	await add('One more thing');
	assert.equal(s.log.all.size, 1);
	assert.ok(textOf(post).includes('One more thing') && notesOf(s).includes('One more thing'));
	assert.deepEqual(s.saved().messages.notes, [ref]);
	assert.equal(s.saved().status, 'approved');
	assert.deepEqual(s.saved().history.map(h => h.action), ['note', 'approve', 'note']);
});

test('a note that can\'t be saved is taken out of the notes post again', async (t) => {
	quiet(t);
	const s = await setup(t);
	const add = (text) => s.click('note', { askNote: async () => ({ text }) });
	const { edit } = s.message;
	const fail = async () => { throw new Error('503'); };
	// The first note: its new post is removed
	s.message.edit = fail;
	assert.equal((await add('Lost')).ok, false);
	const left = [...s.message.channel.all.values()].filter(m => textOf(m).includes('Lost'));
	assert.deepEqual(left, []);
	// A later one: the post goes back to what was saved
	s.message.edit = edit;
	await add('Kept');
	s.message.edit = fail;
	await add('Lost too');
	assert.ok(notesOf(s).includes('Kept') && !notesOf(s).includes('Lost too'));
});

test('a note\'s pop-up is the first response to the click', async (t) => {
	const s = await setup(t);
	let modal = null;
	// The pop-up is an interaction of its own, with the same user. From here on, replies go to it.
	const submit = { user: { id: STAFF }, deferUpdate: async () => {}, followUp: async (p) => { s.told.push(p.content); },
					 fields: { getTextInputValue: (id) => id === 'note' ? 'Typed' : null } };
	const { ok } = await s.click('note', { interaction: {
		id: '1', deferUpdate: async () => assert.fail('deferred before the pop-up'),
		showModal: async (m) => { modal = m.toJSON(); }, awaitModalSubmit: async () => submit,
	} });
	assert.equal(ok, true);
	assert.ok(modal.custom_id);
	assert.deepEqual(s.saved().comments.map(c => [c.user, c.text]), [[STAFF, 'Typed']]);
});

test('Calcs explains the amounts privately and changes nothing', async (t) => {
	const s = await setup(t);
	const before = s.saved(), shownToAll = textOf(s.message);
	// Even while another action has the award locked
	s.deps.mutex.lock(s.message.id);
	assert.equal((await s.click('calcs')).ok, true);
	s.deps.mutex.unlock(s.message.id);
	// Everyone's steps, with the projected cap: the hero's day is already full
	const text = JSON.stringify(s.shown);
	for (const part of ['Echo Hero (10)', 'Echo Innkeeper (NPC)', 'at level 10 × ', 'Past the cap: ', 'Projected'])
		assert.ok(text.includes(part), part);
	// Worked out again just now, with the same result as when it was saved
	assert.ok(!text.includes(TEXT.CALCS.CHANGED));
	// The DM message and the award are as they were
	assert.equal(textOf(s.message), shownToAll);
	assert.deepEqual(s.saved(), before);
	// After approval the numbers are final
	await s.click('approve');
	s.shown.length = 0;
	await s.click('calcs');
	const final = JSON.stringify(s.shown);
	assert.ok(final.includes('Past the cap: ') && !final.includes('Projected'));
});

test('Inspect shows the history privately and changes nothing', async (t) => {
	const s = await setup(t);
	await s.click('override', answer(0, 'mult', 2));
	const before = s.saved();
	// It works even while another action has the award locked
	s.deps.mutex.lock(s.message.id);
	assert.equal((await s.click('inspect')).ok, true);
	const text = JSON.stringify(s.shown);
	// Who did what, with the character's name instead of a number
	assert.ok(text.includes('**override**') && text.includes('Echo Hero.multOverride'));
	assert.ok(text.includes('`command`'), 'how it was closed');
	assert.deepEqual(s.saved(), before);
});
