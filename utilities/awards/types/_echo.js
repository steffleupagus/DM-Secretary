///
/// Dummy session type for testing the pipeline (DEV only, /awardecho). It reads no roleplay: it makes up a normal
/// character, an NPC and a Level 20, all played by whoever runs the command, and treats them as a scene.
///
const { MULT, LEVEL, TYPE } = require('../constants.js');
const { hybrid } = require('../rules/mult.js');
const { expFromMult } = require('../rules/exp.js');
const { createParticipant } = require('../record.js');
const issues = require('../issues.js');

/// The three made-up characters, covering each way an entry can behave: earns, NPC choice, Level 20 choice
const CAST = [
	{ char: 'Echo Hero', aliases: ['Ekko'], level: 10, rp: { length: 6000, posts: 5, dates: ['a'] } },
	{ char: 'Echo Innkeeper', level: LEVEL.NPC, npc: true, rp: { length: 4000, posts: 3, dates: ['a'] } },
	{ char: 'Echo Legend', level: LEVEL.MAX, rp: { length: 9000, posts: 8, dates: ['a', 'b'] } },
];

module.exports = {
	type: TYPE.SCENE,
	command: 'awardecho',

	/// "Read" the RP: the cast, plus extra characters up to ctx.args.characters (to test several pages)
	gather(ctx)
	{
		const count = ctx.args.characters ?? CAST.length;
		ctx.raw = Array.from({ length: count }, (_, i) => CAST[i] ?? { ...CAST[0], char: `Echo Extra ${i + 1}`, aliases: [] });
		return `${count} character(s)`;
	},

	/// Everyone belongs to the person who ran the command
	identify(ctx)
	{
		const user = ctx.award.closure.by;
		ctx.award.participants = ctx.raw.map(c => createParticipant(TYPE.SCENE, { ...c, user, rp: { ...c.rp, days: c.rp.dates.length } }));
	},

	/// One made-up warning, to show how a character's problem looks
	validate(ctx)
	{
		const { user, char } = ctx.award.participants[0];
		issues.add(ctx.award, 'PART.LOW_MATCH', { user, char, name: 'Ekko' });
	},

	/// Same maths as a scene: RP length and days → mult → exp
	calculate(award)
	{
		for (const p of award.participants)
		{
			p.mult = hybrid(p.rp.length, p.rp.days, MULT.SCENE);
			p.reward.xp.calc = expFromMult(TYPE.SCENE, p.level, p.mult);
		}
	},
};
