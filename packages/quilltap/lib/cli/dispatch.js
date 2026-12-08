'use strict';

/**
 * Runs one command line: parse it against the catalogue, print help or the
 * version when asked, otherwise resolve what the command needs, call its
 * handler and print its result. Returns the exit status; `bin/quilltap.js`
 * sets it.
 *
 * The instance is resolved here and nowhere else: a handler asks
 * `ctx.instance()`, which hands the global flags to
 * `resolveDataDirAndPassphrase` (the CLI's one instance door) with the
 * fallbacks the command's entry names, once per run.
 *
 * A handler is `(input, ctx)`: `input` is `{ args, flags, globals }` as the
 * parser read them (flags keyed by their long name; values as typed, booleans
 * true), `ctx` is `{ command, globals, out, instance(), namedInstance() }`.
 * It returns its data (or `result(data, { page })` from lib/cli/output.js) and
 * throws a CliError to fail; under --json the dispatcher prints the envelope,
 * in text mode the handler has printed its text through `ctx.out`.
 */

const { parseLine } = require('./args');
const { loadCatalogue } = require('./catalogue');
const output = require('./output');
const { CliUsageError, toCliError } = require('./errors');

const DEFAULT_SOURCES = new Set(['registered-default', 'platform-default']);

/**
 * The context a handler gets. `instance(overrides)` resolves the instance
 * from the global flags (merged with `overrides`, for `instances
 * restore-key`, whose name is an argument); without overrides the answer is
 * kept for the rest of the run. `resolvedInstance()` is whatever was resolved
 * last, for the envelope.
 */
function makeContext(entry, globals, out = output.out()) {
  let resolved = null;
  let lastResolved = null;
  const resolve = (overrides) => {
    if (entry.instance === 'none') {
      throw new Error(`"quilltap ${entry.name}" addresses no instance.`);
    }
    const { resolveDataDirAndPassphrase } = require('../db-helpers');
    const r = resolveDataDirAndPassphrase({
      dataDir: globals.dataDir || '',
      instance: globals.instance || '',
      passphrase: globals.passphrase || '',
      fallbacks: entry.instance,
      ...overrides,
    });
    if (r && DEFAULT_SOURCES.has(r.source) && (!lastResolved || lastResolved.source !== r.source)) {
      // Text mode says this its own way (the default-instance hint), or not
      // at all; the envelope always says it, so a script can tell.
      out.warn(
        'DEFAULT_INSTANCE',
        `No instance was named; this used the ${r.source === 'registered-default' ? 'registered default instance' : 'platform default data directory'}${r.instanceName ? ` ("${r.instanceName}")` : ''}. Pass --instance or --data-dir to choose.`,
        { text: false },
      );
    }
    lastResolved = r;
    return r;
  };
  return {
    command: entry.name,
    globals,
    out,
    instance(overrides) {
      if (overrides) return resolve(overrides);
      if (!resolved) resolved = resolve();
      return resolved;
    },
    /** The instance when -i/--instance or -d/--data-dir named one, else null. */
    namedInstance() {
      return globals.instance || globals.dataDir ? this.instance() : null;
    },
    /** The instance this run resolved, or null (for the envelope). */
    resolvedInstance() {
      return lastResolved;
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
 * Whether `--json` is on the line, read without the parser: a line that does
 * not parse still gets its error as an envelope.
 */
function jsonRequested(argv) {
  const end = argv.indexOf('--');
  return (end === -1 ? argv : argv.slice(0, end)).includes('--json');
}

/** Print a failure and return its exit status. */
function fail(err, { out, command, ctx }) {
  const error = toCliError(err);
  if (out.streamed && out.json) {
    // A stream under --json has started its NDJSON: the error is one more line.
    output.writeStreamItem({ ok: false, error: { code: error.code, message: error.message } });
    return error.exitCode;
  }
  if (out.json) {
    output.writeEnvelope(output.errorEnvelope({
      command,
      instance: ctx ? ctx.resolvedInstance() : null,
      error,
      warnings: out.warnings,
      blobs: out.blobs,
    }));
  } else {
    output.writeErrorText(error, out);
  }
  return error.exitCode;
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
    const out = output.setCurrent(output.createOutput({ json: jsonRequested(argv) }));
    return fail(err, { out, command: null, ctx: null });
  }

  const g = parsed.globals;
  const json = Boolean(g.json) || (parsed.help && jsonRequested(argv));
  const out = output.setCurrent(output.createOutput({ json, quiet: g.quiet, full: g.full, blobs: g.blobs }));
  if (g.noColor || json) require('./colour').disableColour();

  if (parsed.help) {
    const { renderHelp } = require('./help');
    const text = renderHelp(parsed.helpPath);
    if (json) {
      const command = parsed.helpPath && parsed.helpPath.length ? parsed.helpPath.join(' ') : null;
      output.writeEnvelope(output.successEnvelope({ command, instance: null, value: { text }, warnings: out.warnings }));
    } else {
      out.line(text);
    }
    return 0;
  }
  if (parsed.version) {
    const { version } = require('./help');
    if (json) {
      output.writeEnvelope(output.successEnvelope({ command: null, instance: null, value: { version: version() }, warnings: out.warnings }));
    } else {
      // A bare version string: lib/terminal/shell-init.ts reads it.
      out.line(version());
    }
    return 0;
  }

  const { entry } = parsed;
  let ctx = null;
  try {
    if (json && entry.json === false) {
      throw new CliUsageError('FLAG_CONFLICT', `"quilltap ${entry.name}" has no JSON output; drop --json.`);
    }
    // Commands that open a database check the SQLite driver first: silent when
    // it loads, a warning that says why when the prebuilt binary does not.
    if (entry.nativeDriver) {
      require('../native-modules').ensureDatabaseNativeModule();
    }

    ctx = makeContext(entry, g, out);
    const handler = loadHandler(entry);
    const value = await handler({ args: parsed.args, flags: parsed.flags, globals: g }, ctx);

    if (out.streamed) return 0;
    const res = output.isResult(value) ? value : output.result(value);
    if (out.json) {
      output.writeEnvelope(output.successEnvelope({
        command: entry.name,
        instance: ctx.resolvedInstance(),
        value: res,
        warnings: out.warnings,
        full: out.full,
        blobs: out.blobs,
      }));
    } else if (res.page && res.page.more) {
      const p = res.page;
      out.note(`(${p.returned} shown${p.total !== null ? ` of ${p.total}` : ''}; --offset ${p.next.offset} for the next page, --all for every row.)`);
    }
    return 0;
  } catch (err) {
    return fail(err, { out, command: entry.name, ctx });
  }
}

module.exports = { run, makeContext, loadHandler, jsonRequested };
