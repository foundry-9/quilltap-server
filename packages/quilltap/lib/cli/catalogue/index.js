'use strict';

/**
 * The command catalogue: every `quilltap` command as data. The parser
 * (`lib/cli/args.js`), the dispatcher (`lib/cli/dispatch.js`), the help text
 * and `quilltap commands` all read it, and nothing else names a command.
 *
 * An entry:
 *
 *   name         the full command path ('docs ls')
 *   group        help grouping for a top-level command: everyday | data |
 *                maintenance | developer
 *   summary      one line
 *   grammar      what follows the command words, for the usage line
 *   details      a paragraph for its help (optional)
 *   args         [{ name, required, variadic, complete, summary }]; more
 *                words than these is a usage error unless one is variadic
 *   flags        [{ name, short, type, value, min, max, values, required,
 *                hidden, complete, summary }]; type is boolean | string |
 *                integer | number | enum | time. A flag that takes a number
 *                is integer or number, never string. `required` marks a flag
 *                the command fails without; `quilltap mcp` lists it as a
 *                required input. As with an argument's `required`, the
 *                handler does the refusing, not the parser
 *   complete     (on an arg or a valued flag) what shell completion offers
 *                for its value: 'file' | 'dir' | 'store' (a document store
 *                of the addressed instance) | 'instance' (a registered name)
 *                | 'command' (the command words, for `help`) | a list of
 *                words | { values, comma: true } for a comma-separated list.
 *                An enum flag offers its `values` without one. Only a hint:
 *                the parser does not check it (lib/cli/completion.js)
 *   aliases      other words for the last word of the path ('dir' for ls),
 *                permanent and never announced
 *   effect       read | write | destructive (spec §5.5): read changes
 *                nothing and writes no file; write changes data through a
 *                server route or writes a file; destructive removes or
 *                overwrites stored data, rewrites a database file or forces
 *                a lock. --read-only refuses write and destructive
 *   raises       { flag: class } — a flag (or '<arg>', an argument) that
 *                raises the class: { force: 'destructive' }
 *   writeGuard   true for a write that still needs --write (the four §5.5
 *                names), or a flag name that turns the guard on (validate's
 *                'repair'). Every destructive command needs --write
 *   dynamicEffect  the handler learns the class itself and guards itself
 *                (`db sql`: a statement that reads, or one that writes)
 *   needsInput   true for a command that cannot run without a person at the
 *                keyboard (`db repl`); refused under --no-input
 *   needsServer  never | optional | always
 *   instance     how the instance is resolved: 'all' (default),
 *                'no-registered-default', 'explicit-only' or 'none'
 *   nativeDriver false when the command never opens a database, so the
 *                SQLite driver check is skipped
 *   list         true for a list: it takes --limit, --offset and --all
 *                (added here) and its result carries `page`
 *   defaultLimit the list's default --limit (50)
 *   json         false for a command with no JSON form (`start`); --json
 *                is then a usage error
 *   mcp          false for a command `quilltap mcp` never serves, though its
 *                class would let it (lib/cli/mcp-server.js has the rule)
 *   output       the name of its `data` schema in catalogue/schemas.js
 *   examples     command lines, with invented names only
 *   handler      [module under lib/, export name in its `handlers`]; absent
 *                for a command that only groups others (its help is shown)
 */

const ENTRIES = [
  ...require('./core'),
  ...require('./instances'),
  ...require('./tools'),
  ...require('./db'),
  ...require('./lock'),
  ...require('./chats'),
  ...require('./characters'),
  ...require('./stores'),
  ...require('./memories'),
  ...require('./settings'),
  ...require('./jobs'),
  ...require('./profiles'),
  ...require('./themes'),
  ...require('./plugins'),
];

const GROUPS = Object.freeze([
  { id: 'everyday', title: 'Everyday' },
  { id: 'data', title: 'Your data' },
  { id: 'maintenance', title: 'Maintenance' },
  { id: 'developer', title: 'Developer' },
]);

/** The class flags of a list entry (§5.2): --limit, --offset, --all. */
function listFlags(entry) {
  const limit = entry.defaultLimit || 50;
  return [
    { name: 'limit', type: 'integer', min: 0, value: 'n', summary: `Most rows (default ${limit}; 0 counts without rows)` },
    { name: 'offset', type: 'integer', min: 0, value: 'n', summary: 'Skip this many rows first (see page.next)' },
    { name: 'all', type: 'boolean', summary: 'No limit' },
  ];
}

const CLASS_RANK = { read: 0, write: 1, destructive: 2 };

/** Whether `entry` can write at all: its class, or a class a flag raises it to. */
function canWrite(entry) {
  return entry.effect !== 'read' || Object.values(entry.raises || {}).some((c) => c !== 'read');
}

/**
 * Whether `entry` can need --write: destructive, a guarded write, raised to
 * destructive by a flag other than --write itself, or guarding itself.
 */
function canBeGuarded(entry) {
  return entry.effect === 'destructive' ||
    Boolean(entry.writeGuard) ||
    Boolean(entry.dynamicEffect) ||
    Object.entries(entry.raises || {}).some(([flag, c]) => c === 'destructive' && flag !== 'write');
}

/**
 * The --write summary of a command that can need it. Where only a flag turns
 * the guard on (`stores write --force`, `memories validate --repair`), say so:
 * without that flag nothing is asked and the command runs.
 */
function guardedWriteSummary(entry) {
  const asks = 'previews, changes nothing and asks on a terminal; elsewhere it exits 2 (WRITE_REQUIRED)';
  const always = entry.effect === 'destructive' || entry.writeGuard === true;
  const raising = typeof entry.writeGuard === 'string'
    ? [entry.writeGuard]
    : Object.entries(entry.raises || {}).filter(([key, c]) => c === 'destructive' && key !== 'write').map(([key]) => key);
  if (always || raising.length === 0) return `Apply the change (also --yes). Without it the command ${asks}`;
  const flags = raising.map((name) => `--${name}`).join(' or ');
  return `With ${flags}, apply the change (also --yes): with ${flags} and no --write the command ${asks}. ` +
    `Without ${flags} no confirmation is needed and the command runs at once`;
}

/**
 * The class flags (§5.2): --write (-y, --yes) on every entry that can write,
 * --dry-run on every entry that can need --write. An entry that declares its
 * own `write` (db repl) or `dry-run` (stores sync, memories maintain) keeps
 * its summary.
 */
function classFlags(entry) {
  const own = new Map((entry.flags || []).map((f) => [f.name, f]));
  const flags = (entry.flags || []).filter((f) => f.name !== 'write');
  if (canWrite(entry)) {
    const guarded = canBeGuarded(entry);
    const ownWrite = own.get('write');
    flags.push({
      name: 'write',
      short: 'y',
      aliases: ['yes'],
      type: 'boolean',
      summary: ownWrite ? ownWrite.summary : guarded
        ? guardedWriteSummary(entry)
        : 'Accepted for scripts (also --yes); this command needs no confirmation',
    });
    if (guarded && !own.has('dry-run')) {
      flags.push({ name: 'dry-run', type: 'boolean', summary: 'Preview the change and change nothing (exit 0; data.dryRun is true)' });
    }
  }
  return flags;
}

function withDefaults(raw) {
  const listed = raw.list ? { ...raw, flags: [...(raw.flags || []), ...listFlags(raw)] } : raw;
  const effect = listed.effect || (listed.handler ? 'read' : undefined);
  const entry = listed.handler ? { ...listed, effect, flags: classFlags({ ...listed, effect }) } : listed;
  return Object.freeze({
    args: [],
    flags: [],
    aliases: [],
    examples: [],
    instance: 'all',
    nativeDriver: true,
    needsServer: entry.handler ? 'never' : undefined,
    grammar: '',
    list: false,
    json: true,
    raises: {},
    ...entry,
  });
}

function buildTree(entries) {
  const root = { path: [], entry: null, children: new Map() };
  const byName = new Map();
  for (const raw of entries) {
    const entry = withDefaults(raw);
    if (byName.has(entry.name)) throw new Error(`catalogue: "${entry.name}" is listed twice`);
    byName.set(entry.name, entry);
  }
  // Parents before children, whatever the order of the files.
  const names = [...byName.keys()].sort((a, b) => a.split(' ').length - b.split(' ').length);
  const nodes = new Map([['', root]]);
  const place = (name, entry) => {
    const words = name.split(' ');
    const parent = nodes.get(words.slice(0, -1).join(' '));
    if (!parent) throw new Error(`catalogue: "${name}" has no parent entry`);
    const node = { path: words, entry, children: null };
    if (!parent.children) parent.children = new Map();
    if (parent.children.has(words[words.length - 1])) throw new Error(`catalogue: "${name}" is placed twice`);
    parent.children.set(words[words.length - 1], node);
    nodes.set(name, node);
  };
  for (const name of names) place(name, byName.get(name));

  // Bare `quilltap` is `quilltap start`: the top takes start's flags and runs it.
  root.entry = byName.get('start');
  return { root, byName, nodes };
}

let cached = null;

/**
 * The catalogue: `{ root, entries, byName, nodes, groups }`. `entries` and
 * `byName` hold the commands; `nodes` every tree node by its full name.
 */
function loadCatalogue() {
  if (!cached) {
    const { root, byName, nodes } = buildTree(ENTRIES);
    cached = Object.freeze({ root, entries: [...byName.values()], byName, nodes, groups: GROUPS });
  }
  return cached;
}

module.exports = { loadCatalogue, GROUPS, CLASS_RANK };
