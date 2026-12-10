'use strict';

/**
 * The CLI's one parser. It reads the whole command line once, against the
 * command catalogue (`lib/cli/catalogue/`), and returns what to run:
 *
 *   { entry, path, args, flags, globals, help, helpPath, version }
 *
 * - Global flags (`GLOBAL_FLAGS`) are taken wherever they sit, before,
 *   between or after the command words, and mean the same thing under every
 *   command.
 * - Bare words are matched against the command tree greedily, from the top,
 *   until a word is not a child of the current command; that word and the
 *   rest are the command's arguments. A word that names no command at the top
 *   level, or under a command that runs nothing itself, is an error.
 * - A command's own flags come after its command words. One placed before
 *   them is an error that names the command it belongs to.
 * - `--flag=value` and `--flag value` are the same. A boolean flag never takes
 *   the next word, and `--bool=x` is an error. Short flags do not cluster.
 *   `--` ends the flags, so an argument may start with a dash.
 * - A value is checked against the flag's declared type (integer or number in
 *   a range, one of a list, a time). The value reaches the command as typed
 *   (a string); the global `--port` arrives as a number.
 * - `-h`/`--help` anywhere asks for the help of the deepest command named,
 *   and nothing else is checked; `-v`/`--version` prints the version.
 *
 * Every mistake throws a CliUsageError (exit 2) whose message names the
 * nearest match, when there is one.
 *
 * Bare `quilltap`, with no command words, is `quilltap start`: the top of the
 * tree takes `start`'s flags.
 */

const { CliUsageError } = require('./errors');
const { parseTimeArg } = require('./time');
const { resolveAliases } = require('./aliases');

/** The flags every command takes, in every position. */
const GLOBAL_FLAGS = Object.freeze([
  { name: 'instance', short: 'i', key: 'instance', type: 'string', value: 'name', complete: 'instance', summary: 'Use a registered instance (see "quilltap instances")' },
  { name: 'data-dir', short: 'd', key: 'dataDir', type: 'string', value: 'path', complete: 'dir', summary: 'Use the instance at this directory (exclusive with --instance)' },
  { name: 'passphrase-file', key: 'passphraseFile', type: 'string', value: 'path', complete: 'file', summary: "Read the passphrase for the instance's .dbkey from this file (one trailing newline is dropped). Also: QUILLTAP_DB_PASSPHRASE" },
  // Still accepted, with a warning (lib/cli/dispatch.js); not shown in help
  // or offered by completion.
  { name: 'passphrase', key: 'passphrase', type: 'string', value: 'pass', hidden: true, summary: "Passphrase for the instance's .dbkey (prefer --passphrase-file or QUILLTAP_DB_PASSPHRASE)" },
  { name: 'port', short: 'p', key: 'port', type: 'integer', min: 1, max: 65535, value: 'n', summary: 'start: the port to listen on. Other commands: the port of the running server to call (default: the port in the instance\'s lock)' },
  { name: 'server-url', key: 'serverUrl', type: 'string', value: 'url', summary: 'The URL of the running server to call (also: QUILLTAP_URL). Wins over --port and the lock' },
  { name: 'json', key: 'json', type: 'boolean', summary: 'Print one JSON envelope on stdout: { ok, command, instance, data, page, warnings } or { ok: false, error }' },
  { name: 'quiet', short: 'q', key: 'quiet', type: 'boolean', summary: 'No notes or progress on stderr' },
  { name: 'full', key: 'full', type: 'boolean', summary: 'Cut no text (lists cut strings at 2,000 characters, table cells at 120)' },
  { name: 'blobs', key: 'blobs', type: 'enum', values: ['base64', 'hex'], value: 'base64|hex', summary: 'Print BLOB bytes instead of their size' },
  { name: 'no-color', key: 'noColor', type: 'boolean', summary: 'Print no colour (also: set NO_COLOR). Colour is only used on a terminal' },
  { name: 'read-only', key: 'readOnly', type: 'boolean', summary: 'Refuse every command that writes, files included (exit 2, READ_ONLY). QUILLTAP_READONLY=1 does the same' },
  { name: 'no-input', key: 'noInput', type: 'boolean', summary: 'Never ask a question; one that needs an answer exits 2 (INPUT_REQUIRED). On whenever stdin is not a terminal' },
  { name: 'help', short: 'h', key: 'help', type: 'boolean', summary: 'Help for the command named; runs nothing' },
  { name: 'version', short: 'v', key: 'version', type: 'boolean', summary: 'Print the version number' },
]);

const { nearest, editDistance } = require('./nearest');

// ---------- the command tree ----------

/** Every word that reaches `child` from its parent: its name and its aliases. */
function childFor(node, word) {
  if (!node.children) return null;
  if (node.children.has(word)) return node.children.get(word);
  for (const child of node.children.values()) {
    if (child.entry && (child.entry.aliases || []).includes(word)) return child;
  }
  return null;
}

function childWords(node) {
  return node.children ? [...node.children.keys()] : [];
}

function flagsOf(node) {
  return (node.entry && node.entry.flags) || [];
}

function findFlag(flags, token) {
  if (token.long !== null) {
    return flags.find((f) => f.name === token.long || (f.aliases || []).includes(token.long)) || null;
  }
  return flags.find((f) => f.short === token.short) || null;
}

/** The first command below `node` that declares the flag `token` names. */
function descendantWithFlag(node, token) {
  if (!node.children) return null;
  for (const child of node.children.values()) {
    if (child.entry && findFlag(flagsOf(child), token)) return child;
    const deeper = descendantWithFlag(child, token);
    if (deeper) return deeper;
  }
  return null;
}

function commandLabel(node) {
  return node.path.length ? `quilltap ${node.path.join(' ')}` : 'quilltap';
}

function spell(flag) {
  return `--${flag.name}`;
}

function spellToken(token) {
  return token.long !== null ? `--${token.long}` : `-${token.short}`;
}

// ---------- values ----------

function checkValue(flag, raw) {
  const label = spell(flag);
  switch (flag.type) {
    case 'integer': {
      const n = Number(raw);
      const inRange = Number.isInteger(n) &&
        (flag.min === undefined || n >= flag.min) &&
        (flag.max === undefined || n <= flag.max);
      if (!/^-?\d+$/.test(String(raw).trim()) || !inRange) {
        throw new CliUsageError('BAD_VALUE', `${label} takes a whole number${rangeText(flag)} (got '${raw}').`);
      }
      return raw;
    }
    case 'number': {
      const n = Number(raw);
      const inRange = String(raw).trim() !== '' && Number.isFinite(n) &&
        (flag.min === undefined || n >= flag.min) &&
        (flag.max === undefined || n <= flag.max);
      if (!inRange) {
        throw new CliUsageError('BAD_VALUE', `${label} takes a number${rangeText(flag)} (got '${raw}').`);
      }
      return raw;
    }
    case 'enum': {
      if (!flag.values.includes(raw)) {
        throw new CliUsageError('BAD_VALUE', `${label} takes one of ${flag.values.join(', ')} (got '${raw}').`);
      }
      return raw;
    }
    case 'time': {
      try {
        parseTimeArg(raw, { flag: label });
      } catch (err) {
        throw new CliUsageError('BAD_VALUE', err.message);
      }
      return raw;
    }
    default:
      return raw;
  }
}

function rangeText(flag) {
  if (flag.min !== undefined && flag.max !== undefined) return ` from ${flag.min} to ${flag.max}`;
  if (flag.min !== undefined) return ` of at least ${flag.min}`;
  if (flag.max !== undefined) return ` of at most ${flag.max}`;
  return '';
}

/** Split a dash token into its name and any `=value`. Null for a bare word. */
function readFlagToken(arg) {
  if (arg.length < 2 || arg[0] !== '-') return null;
  if (arg.startsWith('--')) {
    const eq = arg.indexOf('=');
    return eq === -1
      ? { long: arg.slice(2), short: null, inline: null, raw: arg }
      : { long: arg.slice(2, eq), short: null, inline: arg.slice(eq + 1), raw: arg };
  }
  // Short flags do not cluster: `-lI` is not `-l -I`.
  if (arg.length !== 2) {
    throw new CliUsageError('UNKNOWN_FLAG', `Unknown flag: ${arg}. Short flags do not combine; write each one separately.`);
  }
  return { long: null, short: arg[1], inline: null, raw: arg };
}

/** Take the flag's value from the token or the next word; returns [value, wordsUsed]. */
function takeValue(flag, token, next) {
  if (flag.type === 'boolean') {
    if (token.inline !== null) {
      throw new CliUsageError('BAD_VALUE', `${spell(flag)} takes no value (got '${token.raw}').`);
    }
    return [true, 0];
  }
  if (token.inline !== null) return [checkValue(flag, token.inline), 0];
  if (next === undefined || (next.startsWith('--') && next.length > 2)) {
    throw new CliUsageError('MISSING_VALUE', `${spell(flag)} needs a value${flag.value ? ` (<${flag.value}>)` : ''}.`);
  }
  return [checkValue(flag, next), 1];
}

// ---------- help, before anything else ----------

/**
 * `-h`/`--help` anywhere on the line (before `--`): the help of the deepest
 * command the bare words name. Nothing else on the line is checked.
 */
function helpRequest(argv, root) {
  const end = argv.indexOf('--');
  const head = end === -1 ? argv : argv.slice(0, end);
  if (!head.includes('-h') && !head.includes('--help')) return null;
  let node = root;
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a.startsWith('-') && a.length > 1) {
      // Skip a global value flag's value, so `-i db` names no command.
      const g = GLOBAL_FLAGS.find((f) => f.type !== 'boolean' && (a === `--${f.name}` || (f.short && a === `-${f.short}`)));
      if (g) i++;
      continue;
    }
    const child = childFor(node, a);
    if (!child) break;
    node = child;
  }
  return node;
}

// ---------- the parser ----------

/**
 * @param {string[]} argv  the words after `quilltap`
 * @param {{ root: object }} catalogue  from `lib/cli/catalogue`
 */
function parseLine(argv, catalogue) {
  const { root } = catalogue;
  let helpNode = helpRequest(argv, root);
  if (helpNode) {
    // An old spelling's help is its new command's.
    if (helpNode.entry && helpNode.entry.aliasOf) helpNode = catalogue.nodes.get(helpNode.entry.aliasOf);
    return { entry: helpNode.entry, path: helpNode.path, args: [], flags: {}, globals: {}, help: true, helpPath: helpNode.path, version: false, notices: [] };
  }

  const globals = {};
  const flags = {};
  const flagNode = {};
  const args = [];
  let node = root;
  let commandWordsDone = false;
  let flagsEnded = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (!flagsEnded && arg === '--') {
      flagsEnded = true;
      commandWordsDone = true;
      continue;
    }

    const token = flagsEnded ? null : readFlagToken(arg);
    if (token) {
      const g = findFlag(GLOBAL_FLAGS, token);
      if (g) {
        const [value, used] = takeValue(g, token, argv[i + 1]);
        globals[g.key] = g.name === 'port' ? Number(value) : value;
        i += used;
        continue;
      }
      const own = findFlag(flagsOf(node), token);
      if (own) {
        const [value, used] = takeValue(own, token, argv[i + 1]);
        flags[own.name] = value;
        flagNode[own.name] = node;
        i += used;
        continue;
      }
      const owner = commandWordsDone ? null : descendantWithFlag(node, token);
      if (owner) {
        throw new CliUsageError(
          'FLAG_POSITION',
          `${spellToken(token)} belongs to "${commandLabel(owner)}"; put it after the command.`,
        );
      }
      const known = [...flagsOf(node), ...GLOBAL_FLAGS].filter((f) => !f.hidden).map((f) => `--${f.name}`);
      const guess = token.long !== null ? nearest(`--${token.long}`, known) : null;
      throw new CliUsageError(
        'UNKNOWN_FLAG',
        `Unknown flag ${spellToken(token)} for "${commandLabel(node)}".${guess ? ` Did you mean ${guess}?` : ''}`,
        { hint: `Run "${commandLabel(node)} --help" for its flags.` },
      );
    }

    if (!commandWordsDone && node.children) {
      const child = childFor(node, arg);
      if (child) {
        node = child;
        continue;
      }
      if (!node.entry || (!node.entry.handler && !node.entry.legacy) || node === root) {
        const words = childWords(node).filter((w) => !node.children.get(w).entry.hidden);
        const guess = nearest(arg, words);
        throw new CliUsageError(
          'UNKNOWN_COMMAND',
          `Unknown command "${arg}"${node === root ? '' : ` under "${commandLabel(node)}"`}.${guess ? ` Did you mean "${guess}"?` : ''}`,
          { hint: `Commands here: ${words.join(', ')}. Run "${commandLabel(node)} --help".`, candidates: words },
        );
      }
    }
    commandWordsDone = true;
    args.push(arg);
  }

  // A flag read before the last command word belongs to a parent, not to the
  // command that runs.
  for (const [name, at] of Object.entries(flagNode)) {
    if (at !== node) {
      throw new CliUsageError(
        'FLAG_POSITION',
        `--${name} was given before "${node.path.join(' ')}"; put a command's flags after the command.`,
      );
    }
  }

  if (globals.version && !globals.help) {
    return { entry: node.entry, path: node.path, args, flags, globals, help: false, helpPath: null, version: true, notices: [] };
  }

  const entry = node.entry;
  if (entry && (entry.handler || entry.legacy)) {
    const declared = entry.args || [];
    const variadic = declared.some((a) => a.variadic);
    if (!variadic && args.length > declared.length) {
      const extra = args.slice(declared.length);
      throw new CliUsageError(
        'UNEXPECTED_ARGUMENT',
        `${commandLabel(node)}: unexpected argument${extra.length === 1 ? '' : 's'} ${extra.map((x) => `'${x}'`).join(' ')}.`,
        { hint: `Run "${commandLabel(node)} --help" for usage.` },
      );
    }
  }

  // An old spelling becomes its new command (lib/cli/aliases.js).
  const resolved = resolveAliases(
    { entry, path: node.path, args, flags, globals, help: false, helpPath: null, version: false },
    catalogue,
  );

  // A command that runs nothing itself, named alone, shows its help.
  if (!resolved.entry || !resolved.entry.handler) {
    return { entry: resolved.entry, path: resolved.path, args: [], flags: {}, globals, help: true, helpPath: resolved.path, version: false, notices: [] };
  }
  return resolved;
}

module.exports = {
  GLOBAL_FLAGS,
  parseLine,
  nearest,
  editDistance,
};
