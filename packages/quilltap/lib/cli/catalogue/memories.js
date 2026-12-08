'use strict';

/** `quilltap memories`: search, browse and look after the Commonplace Book. */

const json = { name: 'json', type: 'boolean', summary: 'Machine-readable output' };

/** The filters every listing verb (ls, find, grep) takes. */
const FILTERS = [
  { name: 'character', type: 'string', value: 'name|id|all', summary: 'Holder (default all)' },
  { name: 'about', type: 'string', value: 'name|id|self|none', summary: 'Subject of the memory' },
  { name: 'source', type: 'string', value: 'AUTO|MANUAL|CONSOLIDATED', summary: 'Only this source' },
  { name: 'tier', type: 'string', value: 'hot|cold', summary: 'Only this recall tier (default both)' },
  { name: 'keystone', type: 'boolean', summary: 'Only keystones (marked ◆ in tables)' },
  { name: 'chat', type: 'string', value: 'id|title|none', summary: "Source chat ('none' for manual memories)" },
  { name: 'project', type: 'string', value: 'id|name', summary: 'Project context' },
  { name: 'since', type: 'time', value: 'time', summary: 'Created at or after: an ISO date or date-time, now, today, yesterday, or a span such as 30m, 12h, 7d, 2w' },
  { name: 'until', type: 'time', value: 'time', summary: 'Created at or before, in the same forms' },
  { name: 'min-importance', type: 'string', value: 'n', summary: 'Floor on raw importance' },
  { name: 'min-reinforced', type: 'string', value: 'n', summary: 'Floor on reinforced importance' },
  { name: 'has-embedding', type: 'boolean', summary: 'Only memories with an embedding' },
  { name: 'no-embedding', type: 'boolean', summary: 'Only memories without an embedding' },
];

const SORT = [
  { name: 'sort', type: 'string', value: 'field', summary: 'reinforced (default), importance, created, accessed, reinforcement-count or links' },
  { name: 'reverse', short: 'r', type: 'boolean', summary: 'Reverse the sort' },
  { name: 'limit', type: 'string', value: 'n', summary: 'Most rows (default 50)' },
  { name: 'full-titles', type: 'boolean', summary: 'Do not cut chat titles to 32 characters' },
];


module.exports = [
  {
    name: 'memories',
    group: 'data',
    summary: 'Search, browse and check memories',
    details:
      'The memories verbs open the main database read-only and never write to it. maintain, keystone and ' +
      'validate --repair leave the writing to the running server; keystone and validate --repair change data only ' +
      'with --write. --port (global) sets the port of the server the server-backed verbs call; by default it is the ' +
      "port in the instance's lock.",
    examples: [
      'quilltap memories ls --instance Sandbox',
      'quilltap memories grep "brass key" -I --instance Sandbox',
    ],
  },
  {
    name: 'memories ls',
    summary: 'List memories (default sort: reinforced importance, highest first)',
    grammar: '[filters] [--sort <field>] [-r] [--limit N] [--json]',
    flags: [...FILTERS, ...SORT, json],
    effect: 'read',
    needsServer: 'never',
    examples: [
      'quilltap memories ls --character Lorian --sort created --limit 10 --instance Sandbox',
      'quilltap memories ls --since yesterday --instance Sandbox',
      'quilltap memories ls --character Lorian --keystone --instance Sandbox',
    ],
    handler: ['memories-commands', 'ls'],
  },
  {
    name: 'memories find',
    summary: 'Find memories whose summary or content contains a pattern',
    grammar: '<pattern> [filters] [--in summary|content|both] [--sort <field>] [-r] [--limit N] [--json]',
    args: [{ name: 'pattern', required: true, summary: 'Text to find; quote several words' }],
    flags: [...FILTERS, { name: 'in', type: 'string', value: 'summary|content|both', summary: 'Where to look (default both)' }, ...SORT, json],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap memories find "concrete examples" --instance Sandbox'],
    handler: ['memories-commands', 'find'],
  },
  {
    name: 'memories grep',
    summary: 'Search inside memory content, with snippets; or by meaning with --semantic',
    grammar: '<pattern> [filters] [-I] [-l] [--max N] [--context N] [--json]\n' +
      '<query> --semantic --character <name|id> [--top N] [--threshold 0..1] [--json]',
    details:
      '--semantic searches by embedding through the running server (default --top 20, --threshold 0.5), one holder ' +
      'at a time.',
    args: [{ name: 'pattern', required: true, summary: 'Text to find; quote several words' }],
    flags: [
      ...FILTERS,
      { name: 'ignore-case', short: 'I', type: 'boolean', summary: 'Match regardless of case' },
      { name: 'paths-only', short: 'l', type: 'boolean', summary: 'Print only the ids of matching memories' },
      { name: 'max', type: 'string', value: 'n', summary: 'Most snippets per memory (default 5)' },
      { name: 'context', type: 'string', value: 'n', summary: 'Lines of context around a match' },
      { name: 'semantic', type: 'boolean', summary: 'Search by meaning through the running server' },
      { name: 'top', type: 'string', value: 'n', summary: 'With --semantic: most results (default 20)' },
      { name: 'threshold', type: 'number', min: 0, max: 1, value: '0..1', summary: 'With --semantic: lowest similarity (default 0.5)' },
      ...SORT,
      json,
    ],
    effect: 'read',
    needsServer: 'optional',
    examples: [
      'quilltap memories grep "concrete examples" -I --max 3 --context 1 --instance Sandbox',
      'quilltap memories grep "the argument about the lighthouse" --semantic --character Lorian --top 10 --instance Sandbox',
    ],
    handler: ['memories-commands', 'grep'],
  },
  {
    name: 'memories show',
    summary: 'One memory in full, with its related memories',
    grammar: '<id|prefix> [--depth N] [--no-related] [--max-nodes N] [--json]',
    args: [{ name: 'id', required: true, summary: 'A memory id or the start of one' }],
    flags: [
      { name: 'depth', type: 'string', value: 'n', summary: 'How far to follow related memories' },
      { name: 'no-related', type: 'boolean', summary: 'Leave out related memories' },
      { name: 'max-nodes', type: 'string', value: 'n', summary: 'Most related memories to show (default 100)' },
      json,
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap memories show abc12345 --depth 2 --instance Sandbox'],
    handler: ['memories-commands', 'show'],
  },
  {
    name: 'memories tree',
    summary: 'Tree walk of the related-memory graph',
    grammar: '<id|prefix> [--depth N] [--max-nodes N] [--json]',
    args: [{ name: 'id', required: true, summary: 'A memory id or the start of one' }],
    flags: [
      { name: 'depth', type: 'string', value: 'n', summary: 'How deep to walk (default 2)' },
      { name: 'max-nodes', type: 'string', value: 'n', summary: 'Most nodes (default 100, at most 1000)' },
      json,
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap memories tree abc12345 --depth 3 --instance Sandbox'],
    handler: ['memories-commands', 'tree'],
  },
  {
    name: 'memories status',
    summary: 'Per-holder rollup, the maintenance ledger and a dangling-link check',
    grammar: '[--character <name|id>] [--json]',
    details: 'The maintenance ledger comes from the running server when it answers.',
    flags: [{ name: 'character', type: 'string', value: 'name|id|all', summary: 'Only this holder' }, json],
    effect: 'read',
    needsServer: 'optional',
    examples: ['quilltap memories status --character Lorian --instance Sandbox'],
    handler: ['memories-commands', 'status'],
  },
  {
    name: 'memories validate',
    summary: 'Check the memory graph; with --repair, ask the server to fix it',
    grammar: '[--character <name|id>] [--list] [--json]\n--repair [--write] [--character <name|id>] [--json]',
    details:
      'Read-only by default: finds dangling related, consolidated-from and superseded-by links, and memories with no ' +
      'embedding (a warning), and exits 1 if a dangling link remains. --repair asks the running server to repair ' +
      'the graph; without --write it is a dry run and changes nothing. With --write the server removes the dangling ' +
      'links and queues embedding jobs for memories without one.',
    flags: [
      { name: 'character', type: 'string', value: 'name|id|all', summary: 'Only this holder' },
      { name: 'list', type: 'boolean', summary: 'List each problem' },
      { name: 'repair', type: 'boolean', summary: 'Ask the running server to repair the graph' },
      { name: 'write', type: 'boolean', summary: 'With --repair: apply the repair' },
      json,
    ],
    effect: 'write',
    needsServer: 'optional',
    examples: [
      'quilltap memories validate --instance Sandbox',
      'quilltap memories validate --repair --instance Sandbox',
      'quilltap memories validate --repair --write --instance Sandbox',
    ],
    handler: ['memories-commands', 'validate'],
  },
  {
    name: 'memories keystone',
    summary: 'Mark a memory a keystone, or unmark it with --off',
    grammar: '<id|prefix> [--off] [--write] [--json]',
    details:
      'A keystone is a standing fact: always recalled in full, never folded, consolidated or demoted. Without --write ' +
      'this only says what would change; with --write the running server makes the change (at most 5 keystones per ' +
      'holder and subject).',
    args: [{ name: 'id', required: true, summary: 'A memory id or the start of one' }],
    flags: [
      { name: 'off', type: 'boolean', summary: 'Unmark it' },
      { name: 'write', type: 'boolean', summary: 'Make the change' },
      json,
    ],
    effect: 'write',
    needsServer: 'always',
    examples: ['quilltap memories keystone abc12345 --write --instance Sandbox', 'quilltap memories keystone abc12345 --off --write --instance Sandbox'],
    handler: ['memories-commands', 'keystone'],
  },
  {
    name: 'memories maintain',
    summary: 'Run memory maintenance by hand on the running server',
    grammar: '--character <name|id|all> [--phases a,b,…] [--dry-run] [--max N] [--threshold 0..1] [--cap N] [--json]',
    details:
      'Phases, in run order: fold-near-duplicates, consolidate, demote, retire, mirror (default all; naming ' +
      'consolidate brings mirror). --dry-run prints what each phase would do and writes nothing; otherwise one ' +
      "background job per character is queued. 'all' runs every character (a dry run over 'all' must leave out " +
      'consolidate). --max caps the clusters consolidated, --threshold sets the cluster cosine, --cap the hot-row cap ' +
      'for demotion (100-100000).',
    flags: [
      { name: 'character', type: 'string', value: 'name|id|all', summary: 'Whose memories' },
      { name: 'phases', type: 'string', value: 'a,b,…', summary: 'Which phases (default all)' },
      { name: 'dry-run', type: 'boolean', summary: 'Say what each phase would do; change nothing' },
      { name: 'max', type: 'string', value: 'n', summary: 'Most clusters to consolidate' },
      { name: 'threshold', type: 'number', min: 0, max: 1, value: '0..1', summary: 'Cluster cosine' },
      { name: 'cap', type: 'integer', value: 'n', summary: 'Hot-row cap for demotion' },
      json,
    ],
    effect: 'write',
    needsServer: 'always',
    examples: [
      'quilltap memories maintain --character Lorian --dry-run --instance Sandbox',
      'quilltap memories maintain --character Lorian --phases consolidate --max 100 --instance Sandbox',
      'quilltap memories maintain --character all --phases demote,retire --dry-run --instance Sandbox',
    ],
    handler: ['memories-commands', 'maintain'],
  },
];
