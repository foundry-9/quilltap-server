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
 *   args         [{ name, required, variadic, summary }]; more words than
 *                these is a usage error unless one is variadic
 *   flags        [{ name, short, type, value, min, max, values, hidden,
 *                summary }]; type is boolean | string | integer | number |
 *                enum | time
 *   aliases      other words for the last word of the path ('dir' for ls)
 *   effect       read | write | destructive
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
  ...require('./docs'),
  ...require('./memories'),
  ...require('./themes'),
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

function withDefaults(raw) {
  const entry = raw.list ? { ...raw, flags: [...(raw.flags || []), ...listFlags(raw)] } : raw;
  return Object.freeze({
    args: [],
    flags: [],
    aliases: [],
    examples: [],
    instance: 'all',
    nativeDriver: true,
    effect: entry.handler ? 'read' : undefined,
    needsServer: entry.handler ? 'never' : undefined,
    grammar: '',
    list: false,
    json: true,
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
  for (const name of names) {
    const words = name.split(' ');
    const parent = nodes.get(words.slice(0, -1).join(' '));
    if (!parent) throw new Error(`catalogue: "${name}" has no parent entry`);
    const node = { path: words, entry: byName.get(name), children: null };
    if (!parent.children) parent.children = new Map();
    parent.children.set(words[words.length - 1], node);
    nodes.set(name, node);
  }
  // Bare `quilltap` is `quilltap start`: the top takes start's flags and runs it.
  root.entry = byName.get('start');
  return { root, byName };
}

let cached = null;

/** The catalogue: `{ root, entries, byName, groups }`. */
function loadCatalogue() {
  if (!cached) {
    const { root, byName } = buildTree(ENTRIES);
    cached = Object.freeze({ root, entries: [...byName.values()], byName, groups: GROUPS });
  }
  return cached;
}

module.exports = { loadCatalogue, GROUPS };
