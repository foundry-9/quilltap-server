'use strict';

/**
 * Run one command line in-process the way the dispatcher does (parse against
 * the catalogue, build the context, call the handler) but let errors through,
 * so a test that turns process.exit into a throw sees it. A usage error throws
 * the parser's CliUsageError.
 */

const { parseLine } = require('../../cli/args');
const { loadCatalogue } = require('../../cli/catalogue');
const { makeContext, loadHandler } = require('../../cli/dispatch');

/** What the parser makes of `argv` (the words after "quilltap"). */
function parse(argv) {
  return parseLine(argv, loadCatalogue());
}

async function invoke(argv) {
  const parsed = parse(argv);
  if (parsed.help || parsed.version) throw new Error(`invoke: "${argv.join(' ')}" asks for help, not a command`);
  const ctx = makeContext(parsed.entry, parsed.globals);
  return loadHandler(parsed.entry)({ args: parsed.args, flags: parsed.flags }, ctx);
}

/** The context the dispatcher would give the command `argv` names. */
function contextFor(argv) {
  const parsed = parse(argv);
  return makeContext(parsed.entry, parsed.globals);
}

module.exports = { invoke, parse, contextFor };
