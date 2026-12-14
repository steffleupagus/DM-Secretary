///
/// Where the pipeline's messages go, and who they may ping. DEV shares the real server and its players, so these rules
/// are kept together: every ping and every channel that differs between DEV and the live bot is decided here.
/// (Whether RPP is really paid is decided in payout.js, by payerFor.)
///
/// `ctx` is the state of a run (pipeline.js); only `dryRun` and `type` are read.
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);

/// Where the players' reward posts go. DEV has its own channel.
const LOG_CHANNEL = config.DEV ? config.debug.xpLog : config.chan.xpLog;

/// The channel id an award is posted in for approval. DEV has its own, and a dry run goes to the type's debug channel.
function dmChannelId({ dryRun, type })
{
	if (dryRun)
		return config.debug[type];
	return config.DEV ? config.debug.dmPing : config.chan.dmPing;
}

/// True if nobody may be pinged: DEV, and test runs anywhere
function isQuiet({ dryRun })
{
	return dryRun || config.DEV;
}

/// Discord's allowedMentions for a message to these users: their names always show, but only a real run pings them
function allowedMentions(ctx, users)
{
	return { users: isQuiet(ctx) ? [] : users };
}

/// What starts a ping. In a quiet run a ~ instead of the @ shows the same text without pinging anyone.
function pingMark(ctx)
{
	return isQuiet(ctx) ? '~' : '@';
}

/// Text that pings these roles
function rolePing(ctx, roles)
{
	return roles.map(role => `<${pingMark(ctx)}&${role}>`).join(' ');
}

/// Text that pings these users
function userPing(ctx, users)
{
	return users.map(user => `<${pingMark(ctx)}${user}>`).join(' ');
}

/// True if the DM message gets its buttons. A dry run outside DEV is only for comparing amounts, and its buttons would
/// charge and pay for real.
function hasButtons({ dryRun })
{
	return !dryRun || config.DEV;
}

module.exports = { LOG_CHANNEL, dmChannelId, allowedMentions, rolePing, userPing, hasButtons };
