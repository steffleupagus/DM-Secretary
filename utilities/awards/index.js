///
/// Public surface of the award pipeline (plan §4). Commands and events use only this file.
///   close(type, options)               close a session and post it for approval (pipeline.js)
///   handleComponent(type, interaction) a click on one of an award's buttons (approval.js)
///   registerType(name, def)            add a session type (types/index.js)
///
const { close } = require('./pipeline.js');
const { handle } = require('./approval.js');
const { register } = require('./types/index.js');

module.exports = { close, handleComponent: handle, registerType: register };
