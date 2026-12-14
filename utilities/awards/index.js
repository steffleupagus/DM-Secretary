///
/// Public surface of the award pipeline (plan §4). Commands and events go through this file. The
/// exceptions are the DEV test commands and the awardReset timer, which start parts of the pipeline directly.
///   close(type, options)               close a session and post it for approval (pipeline.js)
///   handleComponent(type, interaction) a click on one of an award's buttons (approval.js)
///   shadow(type, options)              compare the old flow's result with the pipeline's (shadow.js)
///   featureOf(type)                    whether a type uses the pipeline: 'off', 'shadow' or 'on' (plan §14)
///   hasAward(message)                  true if the message is an award's DM post, so its clicks are the pipeline's
///   registerType(name, def)            add a session type (types/index.js)
///
const mod = process.env.mod || "";
const config = require(`../../config/${mod}_config.json`);
const { close } = require('./pipeline.js');
const { handle } = require('./approval.js');
const { shadow } = require('./shadow.js');
const { hasAward } = require('./store.js');
const { register } = require('./types/index.js');

/// The type's setting in config.FEATURES.AWARDS. Anything but the exact words counts as off, so a typo can't switch it on.
function featureOf(type)
{
	const value = config.FEATURES.AWARDS[type.toUpperCase()];
	return ['shadow', 'on'].includes(value) ? value : 'off';
}

module.exports = { close, shadow, featureOf, hasAward, handleComponent: handle, registerType: register };
