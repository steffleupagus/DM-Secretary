///
/// The messages an award has besides the DM message itself: earlier pages, the XP log posts, and the notes post.
/// Their ids are kept in award.messages, so they can be edited or deleted later. `ctx` is approval.js's state of a click.
///
const { RESTJSONErrorCodes } = require('discord.js');
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { report } = require('./report.js');
const render = require('./render.js');
const store = require('./store.js');

/// Discord's errors for something that is already deleted
const GONE = [RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel];
/// Where the players' reward posts go. DEV has its own channel.
const LOG_CHANNEL = config.DEV ? config.debug.xpLog : config.chan.xpLog;

/// Do something that isn't worth failing the action for. A problem only goes to the debug channel.
async function soft(ctx, run)
{
	try { await run(); }
	catch (err) { await report(ctx, err, { quiet: true }); }
}

/// Delete one of our messages by its saved { channel, id }. Already gone counts as done; other errors are thrown.
async function deleteMessage(client, ref)
{
	try
	{
		const channel = await client.channels.fetch(ref.channel);
		await channel.messages.delete(ref.id);
	}
	catch (err)
	{
		if (!GONE.includes(err?.code))
			throw err;
	}
}

/// The award's XP log posts as they should look now, one { embed, user } per message
function logEntries({ award, def })
{
	return render.logPosts(award, def.render).flatMap(({ user, embeds }) => embeds.map(embed => ({ embed, user })));
}

/// Post the result in the XP log. The ids are kept in award.messages.log so it can be deleted again.
async function postLog(ctx)
{
	const { award, client } = ctx;
	const channel = await client.channels.fetch(LOG_CHANNEL);
	// The order is always the same, so a resumed approval skips as many as were already sent
	for (const { user, embed } of logEntries(ctx).slice(award.messages.log.length))
	{
		const { id } = await channel.send({ embeds: [embed] });
		award.messages.log.push({ channel: LOG_CHANNEL, id, user });
	}
}

/// Delete the award's XP log posts, forgetting each one as it goes so a retry doesn't start over
async function deleteLog({ award, client })
{
	while (award.messages.log.length)
	{
		await deleteMessage(client, award.messages.log.at(-1));
		award.messages.log.pop();
	}
}

///
/// Bring messages that were already posted up to date: edit the ones there are, and add or delete some if the number
/// changed. A problem with one is reported but doesn't stop the rest.
///   refs   the saved { channel, id, … } of each message, changed in place
///   posts  [{ embed, …extra }] in the same order; the extra keys are saved with the id
///
async function updatePosts(ctx, refs, posts, channel)
{
	const { client } = ctx;
	for (const [i, { embed, ...extra }] of posts.entries())
		await soft(ctx, async () =>
		{
			if (refs[i])
			{
				await (await store.pointer.resolve(client, store.pointer.fromIds(refs[i].channel, refs[i].id))).edit({ embeds: [embed] });
				Object.assign(refs[i], extra);
			}
			else
				// Discord can't insert a message above, so an extra page ends up below; its title has the page number
				refs.push({ channel: channel.id, id: (await channel.send({ embeds: [embed] })).id, ...extra });
		});
	for (const ref of refs.splice(posts.length))
		await soft(ctx, () => deleteMessage(client, ref));
}

/// Show a new note in the players' posts. Not posted yet, or rejected silently: there is nothing to update.
async function updateLog(ctx)
{
	const { award, client } = ctx;
	if (award.messages.log.length)
		await soft(ctx, async () => updatePosts(ctx, award.messages.log, logEntries(ctx), await client.channels.fetch(LOG_CHANNEL)));
}

///
/// Bring the notes post up to date. It is separate from the DM message, so that however much is written, the approval
/// itself stays the same size. Posted below the DM message at the first note, and edited after that.
///   source  the award whose notes to show: another one than ctx.award when a failed action is put back
///
async function updateNotes(ctx, source = ctx.award)
{
	const { award, message } = ctx;
	// Awards posted before this existed have no list yet
	const refs = award.messages.notes ??= [];
	const pages = render.notePages(source, render.link(message.channelId, message.id));
	await updatePosts(ctx, refs, pages.map(embed => ({ embed })), message.channel);
}

module.exports = { soft, postLog, deleteLog, updateLog, updateNotes, updatePosts };
