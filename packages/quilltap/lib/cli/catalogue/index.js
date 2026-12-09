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
 *   flags        [{ name, short, type, value, min, max, values, hidden,
 *                complete, summary }]; type is boolean | string | integer |
 *                number | enum | time
 *   complete     (on an arg or a valued flag) what shell completion offers
 *                for its value: 'file' | 'dir' | 'store' (a document store
 *                of the addressed instance) | 'instance' (a registered name)
 *                | 'command' (the command words, for `help`) | a list of
 *                words | { values, comma: true } for a comma-separated list.
 *                An enum flag offers its `values` without one. Only a hint:
 *                the parser does not check it (lib/cli/completion.js)
 *   aliases      other words for the last word of the path ('dir' for ls),
 *                permanent and never announced; or an old spelling kept for
 *                a while, `{ spelling, inject, until }`: a hidden command at
 *                `spelling` that runs this one (with the flags in `inject`
 *                set) after a one-line notice (lib/cli/aliases.js)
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
 *   legacy       true for a namespace that still takes the hidden spellings
 *                of 4.16 (`db "<SQL>"`, `db --tables`); aliases.js turns them
 *                into the new commands, and the rest shows its help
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

/** When the hidden spellings stop working (spec §8 item 15). */
const ALIAS_UNTIL = '4.19.0';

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
        ? 'Apply the change (also --yes). Without it the command previews, changes nothing and asks on a terminal; elsewhere it exits 2 (WRITE_REQUIRED)'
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

/** The word aliases of an entry (permanent), without its old spellings. */
function wordAliases(raw) {
  return (raw.aliases || []).filter((a) => typeof a === 'string');
}

/** The old spellings of an entry: `[{ spelling, inject, until }]`. */
function oldSpellings(raw) {
  return (raw.aliases || []).filter((a) => typeof a === 'object' && a);
}

function buildTree(entries) {
  const root = { path: [], entry: null, children: new Map() };
  const byName = new Map();
  const spellings = [];
  for (const raw of entries) {
    const entry = withDefaults({ ...raw, aliases: wordAliases(raw) });
    if (byName.has(entry.name)) throw new Error(`catalogue: "${entry.name}" is listed twice`);
    byName.set(entry.name, entry);
    for (const old of oldSpellings(raw)) spellings.push({ ...old, target: entry });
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

  // The old spellings: hidden commands that run their target. Each takes its
  // target's arguments and flags, so the parser checks them the same way.
  const aliases = new Map();
  spellings.sort((a, b) => a.spelling.split(' ').length - b.spelling.split(' ').length);
  for (const { spelling, inject = {}, until = ALIAS_UNTIL, target } of spellings) {
    if (byName.has(spelling) || aliases.has(spelling)) throw new Error(`catalogue: "${spelling}" is spelled twice`);
    const words = spelling.split(' ');
    const alias = Object.freeze({
      ...target,
      name: spelling,
      group: words.length === 1 ? target.group || 'developer' : undefined,
      hidden: true,
      aliases: [],
      examples: [],
      aliasOf: target.name,
      inject: Object.freeze({ ...inject }),
      until,
    });
    aliases.set(spelling, alias);
    place(spelling, alias);
  }
  // Bare `quilltap` is `quilltap start`: the top takes start's flags and runs it.
  root.entry = byName.get('start');
  return { root, byName, aliases, nodes };
}

let cached = null;

/**
 * The catalogue: `{ root, entries, byName, aliases, nodes, groups }`.
 * `entries` and `byName` hold the commands; `aliases` the hidden old
 * spellings (by spelling), which sit in the tree beside them; `nodes` every
 * tree node by its full name.
 */
function loadCatalogue() {
  if (!cached) {
    const { root, byName, aliases, nodes } = buildTree(ENTRIES);
    cached = Object.freeze({ root, entries: [...byName.values()], byName, aliases, nodes, groups: GROUPS });
  }
  return cached;
}

module.exports = { loadCatalogue, GROUPS, CLASS_RANK, ALIAS_UNTIL };
