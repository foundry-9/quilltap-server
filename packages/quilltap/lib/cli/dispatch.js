'use strict';

/**
 * Runs one command line: parse it against the catalogue, print help or the
 * version when asked, otherwise resolve what the command needs and call its
 * handler. Returns the exit status; `bin/quilltap.js` sets it.
 *
 * The instance is resolved here and nowhere else: a handler asks
 * `ctx.instance()`, which hands the global flags to
 * `resolveDataDirAndPassphrase` (the CLI's one instance door) with the
 * fallbacks the command's entry names, once per run.
 *
 * A handler is `(input, ctx)`: `input` is `{ args, flags }` as the parser
 * read them (flags keyed by their long name; values as typed, booleans true),
 * `ctx` is `{ command, globals, instance(), namedInstance() }`.
 */

const { parseLine } = require('./args');
const { loadCatalogue } = require('./catalogue');

function printUsageError(err) {
  console.error(`Error: ${err.message}`);
  if (err.hint) console.error(`Hint: ${err.hint}`);
}

/**
 * The context a handler gets. `instance(overrides)` resolves the instance
 * from the global flags (merged with `overrides`, for `instances
 * restore-key`, whose name is an argument); without overrides the answer is
 * kept for the rest of the run.
 */
function makeContext(entry, globals) {
  let resolved = null;
  const resolve = (overrides) => {
    if (entry.instance === 'none') {
      throw new Error(`"quilltap ${entry.name}" addresses no instance.`);
    }
    const { resolveDataDirAndPassphrase } = require('../db-helpers');
    return resolveDataDirAndPassphrase({
      dataDir: globals.dataDir || '',
      instance: globals.instance || '',
      passphrase: globals.passphrase || '',
      fallbacks: entry.instance,
      ...overrides,
    });
  };
  return {
    command: entry.name,
    globals,
    instance(overrides) {
      if (overrides) return resolve(overrides);
      if (!resolved) resolved = resolve();
      return resolved;
    },
    /** The instance when -i/--instance or -d/--data-dir named one, else null. */
    namedInstance() {
      return globals.instance || globals.dataDir ? this.instance() : null;
    },
  };
}

/** The handler an entry names: `handlers[export]` of a module under lib/. */
function loadHandler(entry) {
  const [moduleName, exportName] = entry.handler;
  const mod = require(`../${moduleName}`);
  const fn = mod.handlers && mod.handlers[exportName];
  if (typeof fn !== 'function') {
    throw new Error(`catalogue: ${moduleName} has no handler "${exportName}" for "${entry.name}"`);
  }
  return fn;
}

/**
 * @param {string[]} argv  the words after `quilltap`
 * @returns {Promise<number>} the exit status
 */
async function run(argv) {
  const catalogue = loadCatalogue();
  let parsed;
  try {
    parsed = parseLine(argv, catalogue);
  } catch (err) {
    if (!err.usage) throw err;
    printUsageError(err);
    return err.exitCode;
  }

  if (parsed.globals.noColor) require('./colour').disableColour();

  if (parsed.help) {
    const { renderHelp } = require('./help');
    process.stdout.write(renderHelp(parsed.helpPath) + '\n');
    return 0;
  }
  if (parsed.version) {
    const { version } = require('./help');
    process.stdout.write(version() + '\n');
    return 0;
  }

  const { entry } = parsed;
  // Commands that open a database check the SQLite driver first: silent when
  // it loads, a warning that says why when the prebuilt binary does not.
  if (entry.nativeDriver) {
    require('../native-modules').ensureDatabaseNativeModule();
  }

  const ctx = makeContext(entry, parsed.globals);
  const handler = loadHandler(entry);
  try {
    const result = await handler({ args: parsed.args, flags: parsed.flags }, ctx);
    return typeof result === 'number' ? result : 0;
  } catch (err) {
    if (err && err.usage && err.code) {
      printUsageError(err);
      return err.exitCode;
    }
    if (!err || !err.silent) console.error(`Error: ${err ? err.message : String(err)}`);
    if (err && err.exitCode != null) return err.exitCode;
    return err && err.ambiguous ? 2 : 1;
  }
}

module.exports = { run, makeContext, loadHandler };
