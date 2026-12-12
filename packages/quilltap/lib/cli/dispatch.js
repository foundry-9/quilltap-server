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
 * fallbacks the command's entry names, once per run. The passphrase flags are
 * turned into the one `globals.passphrase` first (`resolvePassphraseFlags`).
 *
 * A handler is `(input, ctx)`: `input` is `{ args, flags, globals }` as the
 * parser read them (flags keyed by their long name; values as typed, booleans
 * true), `ctx` is `{ command, globals, flags, out, instance(),
 * namedInstance(), server(), confirmWrite(), dryRun(), refuseIfReadOnly() }`.
 * It returns its data (or `result(data, { page })` from lib/cli/output.js) and
 * throws a CliError to fail; under --json the dispatcher prints the envelope,
 * in text mode the handler has printed its text through `ctx.out`.
 *
 * The guards (spec §5.5) are applied here, from the entry's class
 * (lib/cli/effects.js), before the handler runs: --read-only (or
 * QUILLTAP_READONLY) refuses a write or destructive line (READ_ONLY); --write
 * with --dry-run is a conflict; a command that needs a person at the keyboard
 * is refused under --no-input. A guarded command (one that needs --write)
 * prints its preview and then asks `ctx.confirmWrite(preview)`, which answers
 * true to go ahead (--write, or "y" at the terminal's "Apply? [y/N]"), false
 * for --dry-run (the handler returns `ctx.dryRun(preview)`, exit 0), and
 * otherwise throws WRITE_REQUIRED (exit 2) with the preview as its details. A
 * guarded command whose handler never asked fails, so a missed guard cannot
 * report success.
 */

const { parseLine } = require('./args');
const { loadCatalogue, ALIAS_UNTIL } = require('./catalogue');
const output = require('./output');
const { CliError, CliUsageError, toCliError } = require('./errors');
const { effectOf, isGuarded, readOnlyFromEnvironment } = require('./effects');
const { noticeText } = require('./aliases');

const DEFAULT_SOURCES = new Set(['registered-default', 'platform-default']);

/**
 * The context a handler gets. `instance(overrides)` resolves the instance
 * from the global flags (merged with `overrides`, for `instances
 * restore-key`, whose name is an argument); without overrides the answer is
 * kept for the rest of the run. `resolvedInstance()` is whatever was resolved
 * last, for the envelope. `instance` in the last argument is an instance the
 * caller already resolved, answered without resolving again (the tool calls
 * of `quilltap mcp`).
 */
function makeContext(entry, globals, out = output.out(), input = { args: [], flags: {} }, { instance: pinned = null } = {}) {
  let resolved = null;
  let lastResolved = null;
  const flags = input.flags || {};
  const resolve = (overrides) => {
    if (entry.instance === 'none') {
      throw new Error(`"quilltap ${entry.name}" addresses no instance.`);
    }
    if (pinned && !overrides) {
      // Resolved once by the caller (`quilltap mcp`, for every tool call).
      lastResolved = pinned;
      return pinned;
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
  let serverClient = null;
  const ctx = {
    command: entry.name,
    globals,
    flags,
    out,
    /**
     * The running server's client (lib/cli/server-client.js): found from
     * --server-url, QUILLTAP_URL, --port or the instance's lock, and checked
     * against the instance's lock once per run. Asked where the command
     * first needs the server, so a preview that needs none runs without it.
     * `need` is the entry's `needsServer` unless the call says otherwise: with
     * 'always' no usable server is exit 6; with 'optional' it is a NO_SERVER
     * warning and null, and the command carries on. `why` (one line on why
     * the command needs the server) leads the hint when there is none.
     */
    async server({ need = null, why = null } = {}) {
      if (serverClient) return serverClient;
      const { connect } = require('./server-client');
      const n = need || (entry.needsServer === 'optional' ? 'optional' : 'always');
      serverClient = await connect(globals, ctx.instance(), { need: n, out, why });
      return serverClient;
    },
    /** Whether a guarded command's handler asked confirmWrite (the dispatcher checks). */
    guardConsulted: false,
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
    /**
     * For a command that learns its class only from its input (`db sql`):
     * refuse under --read-only when what it is about to do is not a read.
     */
    refuseIfReadOnly(effect, what = null) {
      if (effect !== 'read' && isReadOnly(globals)) throw readOnlyError(entry, effect, what);
    },
    /**
     * The guard (§5.5), asked by a guarded command once it has printed its
     * preview: true to go ahead, false for --dry-run; otherwise it throws
     * WRITE_REQUIRED (exit 2) with `preview` as the error's details. On a
     * terminal (stdin and stdout, no --json, no --no-input) it asks
     * "Apply? [y/N]" first. `writeHint` is added to the WRITE_REQUIRED hint
     * when applying needs more than --write (restore-key's passphrase).
     */
    async confirmWrite(preview, { question = 'Apply?', writeHint = null } = {}) {
      ctx.guardConsulted = true;
      if (flags.write) return true;
      if (flags['dry-run']) return false;
      if (atTerminal(out)) {
        const { askYesNo } = require('./input');
        if (await askYesNo(question)) return true;
        throw new CliError('WRITE_REQUIRED', 'Nothing was changed.', { details: preview });
      }
      throw new CliError(
        'WRITE_REQUIRED',
        'Nothing was changed; add --write to apply, or --dry-run to preview.',
        { hint: `"quilltap ${entry.name}" ${guardReason(entry, input)}. Its preview is above${out.json ? ' (error.details)' : ''}.${writeHint ? ` ${writeHint}` : ''}`, details: preview },
      );
    },
    /**
     * A guarded command that found nothing to change (the memory is already a
     * keystone, the file is already gone) says so instead of asking.
     */
    nothingToChange() {
      ctx.guardConsulted = true;
    },
    /** The result of a --dry-run: the preview, marked. */
    dryRun(preview) {
      return { ...(preview || {}), dryRun: true };
    },
  };
  return ctx;
}

/** Whether this run is read-only: --read-only, or QUILLTAP_READONLY in the environment. */
function isReadOnly(globals) {
  return Boolean(globals.readOnly) || readOnlyFromEnvironment();
}

function readOnlyError(entry, effect, what) {
  return new CliUsageError(
    'READ_ONLY',
    `Refused: this run is read-only (--read-only or QUILLTAP_READONLY), and "quilltap ${entry.name}"${what ? ` ${what}` : ''} ${effect === 'destructive' ? 'removes or overwrites data' : 'writes'}. Nothing was changed.`,
    { hint: 'Drop --read-only (and unset QUILLTAP_READONLY) to let it write.' },
  );
}

/** Why a command needs --write, for the WRITE_REQUIRED hint. */
function guardReason(entry, input = { args: [], flags: {} }) {
  return entry.dynamicEffect || effectOf(entry, { args: input.args || [], flags: input.flags || {} }) === 'destructive'
    ? 'removes, overwrites or rewrites data, so it changes nothing without --write'
    : 'changes data, so it changes nothing without --write';
}

/** Whether a question may be asked here: stdin and stdout terminals, no --json, no --no-input. */
function atTerminal(out) {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !out.json && !out.noInput);
}

/**
 * The guards that need no handler: --read-only against the line's class,
 * --write against --dry-run, --no-input against a command that needs a
 * person. Throws a usage error (exit 2).
 */
function checkGuards(entry, input, globals, out) {
  const { flags } = input;
  if (flags.write && flags['dry-run']) {
    throw new CliUsageError('FLAG_CONFLICT', '--write applies the change and --dry-run only previews it; give one.');
  }
  const effect = effectOf(entry, input);
  if (!entry.dynamicEffect && effect !== 'read' && isReadOnly(globals)) {
    throw readOnlyError(entry, effect, null);
  }
  if (entry.needsInput && out.noInput) {
    throw new CliUsageError(
      'INPUT_REQUIRED',
      `"quilltap ${entry.name}" is interactive and this run asks no questions (--no-input, or stdin is not a terminal).`,
      { hint: entry.name === 'db repl' ? 'Run one statement with "quilltap db sql \"<SQL>\"" instead.' : null },
    );
  }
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
function fail(err, { out, command, ctx, emit = output.writeEnvelope }) {
  const error = toCliError(err);
  if (out.streamed && out.json) {
    // A stream under --json has started its NDJSON: the error is one more line.
    output.writeStreamItem({ ok: false, error: { code: error.code, message: error.message } });
    return error.exitCode;
  }
  if (out.json) {
    emit(output.errorEnvelope({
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
  // --no-input is on by itself when stdin is not a terminal (§5.2).
  const noInput = Boolean(g.noInput) || !process.stdin.isTTY;
  const out = output.setCurrent(output.createOutput({ json, quiet: g.quiet, full: g.full, blobs: g.blobs, noInput }));
  if (g.noColor || json) require('./colour').disableColour();
  // An old spelling still runs, after one line naming the new one (§5.7).
  for (const n of parsed.notices || []) out.warn('DEPRECATED_ALIAS', noticeText(n, ALIAS_UNTIL));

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

  try {
    resolvePassphraseFlags(g, out);
  } catch (err) {
    return fail(err, { out, command: parsed.entry ? parsed.entry.name : null, ctx: null });
  }
  return execute(parsed, out);
}

/** The warning `--passphrase <pass>` adds; it never contains the value. */
const PASSPHRASE_FLAG_WARNING =
  'A passphrase given with --passphrase can be seen by other users of this computer and is kept in your shell history. ' +
  'Use --passphrase-file <path> or set QUILLTAP_DB_PASSPHRASE instead.';

/**
 * Turn the line's passphrase flags into the one `globals.passphrase` every
 * command reads (the instance resolver, `instances add` and `restore-key`,
 * `quilltap mcp`); no command reads the file itself. Once per command line,
 * in `run`: the tool calls of `quilltap mcp` reuse the result.
 *
 * - `--passphrase-file <path>`: the file's content with one trailing newline
 *   (`\n` or `\r\n`) removed and nothing else trimmed. A file that cannot be
 *   read, or one that holds nothing else, is BAD_VALUE (exit 2).
 * - `--passphrase <pass>`: used as given, with a PASSPHRASE_ON_COMMAND_LINE
 *   warning.
 * - Both: FLAG_CONFLICT (exit 2).
 */
function resolvePassphraseFlags(globals, out) {
  const fromLine = globals.passphrase !== undefined;
  const file = globals.passphraseFile;
  if (fromLine && file !== undefined) {
    throw new CliUsageError('FLAG_CONFLICT', 'Give either --passphrase or --passphrase-file, not both.', {
      hint: 'Keep --passphrase-file; a passphrase on the command line is visible to other users and kept in shell history.',
    });
  }
  if (fromLine) {
    out.warn('PASSPHRASE_ON_COMMAND_LINE', PASSPHRASE_FLAG_WARNING);
    return;
  }
  if (file === undefined) return;
  let text;
  try {
    text = require('fs').readFileSync(file, 'utf8');
  } catch (err) {
    throw new CliUsageError('BAD_VALUE', `--passphrase-file: cannot read ${file} (${err.code || err.message}).`, {
      hint: 'Name a readable file that holds the passphrase.',
    });
  }
  const passphrase = text.endsWith('\r\n') ? text.slice(0, -2) : text.endsWith('\n') ? text.slice(0, -1) : text;
  if (passphrase === '') {
    throw new CliUsageError('BAD_VALUE', `--passphrase-file: ${file} holds no passphrase.`, {
      hint: 'Put the passphrase in the file, on one line.',
    });
  }
  delete globals.passphraseFile;
  globals.passphrase = passphrase;
}

/**
 * Run a parsed command line (not help, not the version) with the sink `out`
 * installed: the driver check, the guards, the context, the handler, then the
 * envelope under --json. Returns the exit status; a failure, whatever the
 * handler threw, is printed as `fail` prints it. `emit` writes an envelope
 * (stdout by default; `quilltap mcp` keeps it as a tool's result), and
 * `instance` is an instance already resolved (see makeContext).
 */
async function execute(parsed, out, { emit = output.writeEnvelope, instance = null } = {}) {
  const { entry } = parsed;
  const g = parsed.globals;
  let ctx = null;
  try {

    // Commands that open a database check the SQLite driver first: silent when
    // it loads, a warning that says why when the prebuilt binary does not.
    if (entry.nativeDriver) {
      require('../native-modules').ensureDatabaseNativeModule();
    }

    const input = { args: parsed.args, flags: parsed.flags, globals: g };
    // The guards first: a refusal says nothing ran, whatever else is wrong.
    checkGuards(entry, input, g, out);
    if (out.json && entry.json === false) {
      throw new CliUsageError('FLAG_CONFLICT', `"quilltap ${entry.name}" has no JSON output; drop --json.`);
    }
    const guarded = isGuarded(entry, input) && !parsed.flags.write;

    ctx = makeContext(entry, g, out, input, { instance });
    const handler = loadHandler(entry);
    const value = await handler(input, ctx);
    if (guarded && !ctx.guardConsulted) {
      // A guarded command must ask before it changes anything; one that did
      // not may have, and must not report success.
      throw new CliError('ERROR', `"quilltap ${entry.name}" ran without its --write guard; report this as a bug.`);
    }

    if (out.streamed) return 0;
    const res = output.isResult(value) ? value : output.result(value);
    if (out.json) {
      emit(output.successEnvelope({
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
    return fail(err, { out, command: entry.name, ctx, emit });
  }
}

module.exports = { run, execute, makeContext, loadHandler, jsonRequested, checkGuards, isReadOnly, resolvePassphraseFlags };
