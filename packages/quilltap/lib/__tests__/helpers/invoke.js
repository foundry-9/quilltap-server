'use strict';

/**
 * Run one command line in-process the way the dispatcher does (parse against
 * the catalogue, install an output sink for the line's --json/--quiet/--full/
 * --blobs, apply the guards, build the context, call the handler) but let
 * errors through, so a test sees the CliError a handler throws. A usage error throws the parser's
 * CliUsageError. The handler's return value (its data, or a CommandResult) is
 * returned as it is; `runLine` below prints it the way `quilltap` would.
 */

const { parseLine } = require('../../cli/args');
const { loadCatalogue } = require('../../cli/catalogue');
const { makeContext, loadHandler, run, checkGuards } = require('../../cli/dispatch');
const output = require('../../cli/output');

/** What the parser makes of `argv` (the words after "quilltap"). */
function parse(argv) {
  return parseLine(argv, loadCatalogue());
}

function sinkFor(globals) {
  return output.setCurrent(output.createOutput({
    json: Boolean(globals.json),
    quiet: Boolean(globals.quiet),
    full: Boolean(globals.full),
    blobs: globals.blobs || null,
  }));
}

async function invoke(argv) {
  const parsed = parse(argv);
  if (parsed.help || parsed.version) throw new Error(`invoke: "${argv.join(' ')}" asks for help, not a command`);
  const out = sinkFor(parsed.globals);
  const input = { args: parsed.args, flags: parsed.flags, globals: parsed.globals };
  checkGuards(parsed.entry, input, parsed.globals, out);
  const ctx = makeContext(parsed.entry, parsed.globals, out, input);
  return loadHandler(parsed.entry)(input, ctx);
}

/** The context the dispatcher would give the command `argv` names. */
function contextFor(argv) {
  const parsed = parse(argv);
  const out = sinkFor(parsed.globals);
  return makeContext(parsed.entry, parsed.globals, out, { args: parsed.args, flags: parsed.flags });
}

/**
 * Run `argv` through the real dispatcher in-process, capturing stdout and
 * stderr. Returns `{ code, stdout, stderr, json }`, `json` being the parsed
 * stdout when it parses.
 */
async function runLine(argv) {
  let stdout = '';
  let stderr = '';
  const so = jest.spyOn(process.stdout, 'write').mockImplementation((c) => { stdout += String(c); return true; });
  const se = jest.spyOn(process.stderr, 'write').mockImplementation((c) => { stderr += String(c); return true; });
  const cl = jest.spyOn(console, 'log').mockImplementation((...a) => { stdout += require('util').format(...a) + '\n'; });
  const ce = jest.spyOn(console, 'error').mockImplementation((...a) => { stderr += require('util').format(...a) + '\n'; });
  let code;
  try {
    code = await run(argv);
  } finally {
    so.mockRestore();
    se.mockRestore();
    cl.mockRestore();
    ce.mockRestore();
    output.resetCurrent();
  }
  let json = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = null;
  }
  return { code, stdout, stderr, json };
}

module.exports = { invoke, parse, contextFor, runLine };
