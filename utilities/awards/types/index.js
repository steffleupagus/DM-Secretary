///
/// Registry of session types (plan §4.1). pipeline.js looks a type up here by name, so a new type only needs a
/// definition file and a register() line.
///
const mod = process.env.mod || "";
const config = require(`../../../config/${mod}_config.json`);
const { TYPE } = require('../constants.js');

/// Type name → definition
const types = new Map();

/// Add a type. Checks the required parts now, so a mistake shows at start-up rather than when a scene is closed.
function register(name, def)
{
	if (!Object.values(TYPE).includes(def.type))
		throw new TypeError(`Type ${name}: unknown award type ${def.type}`);
	for (const hook of ['gather', 'identify', 'calculate'])
		if (typeof def[hook] !== 'function')
			throw new TypeError(`Type ${name}: missing ${hook}()`);
	types.set(name, def);
}

/// The definition of a type, or throws
function get(name)
{
	const def = types.get(name);
	if (!def)
		throw new TypeError(`Unknown session type ${name}`);
	return def;
}

register('duel', require('./duel/index.js'));

// The dummy type for testing the pipeline exists only in DEV
if (config.DEV)
	register('_echo', require('./_echo.js'));

module.exports = { register, get };
