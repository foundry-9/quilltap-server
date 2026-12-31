'use strict';

/** `quilltap memories`: search, browse and look after the Commonplace Book. */

/** The filters every listing verb (ls, find, grep) takes. */
const FILTERS = [
  { name: 'character', type: 'string', value: 'name|id|all', complete: ['all'], summary: 'Holder (default all)' },
  { name: 'about', type: 'string', value: 'name|id|self|none', complete: ['self', 'none'], summary: 'Subject of the memory' },
  { name: 'source', type: 'string', value: 'AUTO|MANUAL|CONSOLIDATED', complete: ['AUTO', 'MANUAL', 'CONSOLIDATED'], summary: 'Only this source' },
  { name: 'tier', type: 'string', value: 'hot|cold', complete: ['hot', 'cold'], summary: 'Only this recall tier (default both)' },
  { name: 'keystone', type: 'boolean', summary: 'Only keystones (marked ◆ in tables)' },
  { name: 'chat', type: 'string', value: 'id|title|none', summary: "Source chat ('none' for manual memories)" },
  { name: 'project', type: 'string', value: 'id|name', summary: 'Project context' },
  { name: 'since', type: 'time', value: 'time', summary: 'Created at or after: an ISO date or date-time, now, today, yesterday, or a span such as 30m, 12h, 7d, 2w' },
  { name: 'until', type: 'time', value: 'time', summary: 'Created at or before, in the same forms' },
  { name: 'min-importance', type: 'number', min: 0, value: 'n', summary: 'Floor on raw importance' },
  { name: 'min-reinforced', type: 'number', min: 0, value: 'n', summary: 'Floor on reinforced importance' },
  { name: 'has-embedding', type: 'boolean', summary: 'Only memories with an embedding' },
  { name: 'no-embedding', type: 'boolean', summary: 'Only memories without an embedding' },
];

const SORT = [
  { name: 'sort', type: 'string', value: 'field', complete: ['reinforced', 'importance', 'created', 'accessed', 'reinforcement-count', 'links'], summary: 'reinforced (default), importance, created, accessed, reinforcement-count or links' },
  { name: 'reverse', short: 'r', type: 'boolean', summary: 'Reverse the sort' },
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
      'with --write (without it they preview, change nothing, and exit 2 off a terminal; --dry-run previews and ' +
      'exits 0). --port (global) sets the port of the server the server-backed verbs call; by default it is the ' +
      "port in the instance's lock.",
    examples: [
      'quilltap memories ls --instance Sandbox',
      'quilltap memories grep "brass key" -I --instance Sandbox',
    ],
  },
  {
    name: 'memories ls',
    summary: 'List memories (default sort: reinforced importance, highest first)',
    grammar: '[filters] [--sort <field>] [-r] [--limit N] [--offset N] [--all]',
    flags: [...FILTERS, ...SORT],
    list: true,
    effect: 'read',
    needsServer: 'never',
    output: 'MemoryList',
    examples: [
      'quilltap memories ls --character Lorian --sort created --limit 10 --instance Sandbox',
      'quilltap memories ls --since yesterday --instance Sandbox',
      'quilltap memories ls --character Lorian --keystone --instance Sandbox',
    ],
    handler: ['memories-commands', 'ls'],
  },
  {
    name: 'memories find',
    summary: 'Find memories whose summary (or, with --in, content) contains a pattern',
    grammar: '<pattern> [filters] [--in summary|content|both] [--sort <field>] [-r] [--limit N] [--offset N] [--all]',
    args: [{ name: 'pattern', required: true, summary: 'Text to find; quote several words' }],
    flags: [...FILTERS, { name: 'in', type: 'string', value: 'summary|content|both', complete: ['summary', 'content', 'both'], summary: 'Where to look (default summary)' }, ...SORT],
    list: true,
    effect: 'read',
    needsServer: 'never',
    output: 'MemoryFind',
    examples: ['quilltap memories find "concrete examples" --instance Sandbox'],
    handler: ['memories-commands', 'find'],
  },
  {
    name: 'memories grep',
    summary: 'Search inside memory content, with snippets; or by meaning with --semantic',
    grammar: '<pattern> [filters] [-I] [-l] [--max N] [--context N] [--limit N] [--offset N] [--all]\n' +
      '<query> --semantic --character <name|id> [--top N] [--threshold 0..1]',
    details:
      '--limit, --offset and --all bound the memories searched; --max bounds the snippets shown for each one. ' +
      '--semantic searches by embedding through the running server (default --top 20, --threshold 0.5), one holder ' +
      'at a time, so it needs --character; there --top is the bound and --limit, --offset and --all do not apply. With --json, data is the ' +
      "server's answer as it came.",
    args: [{ name: 'pattern', required: true, summary: 'Text to find; quote several words' }],
    flags: [
      ...FILTERS,
      { name: 'ignore-case', short: 'I', type: 'boolean', summary: 'Match regardless of case' },
      { name: 'paths-only', short: 'l', type: 'boolean', summary: 'Print only the ids of matching memories' },
      { name: 'max', type: 'integer', min: 0, value: 'n', summary: 'Most snippets per memory (default 5)' },
      { name: 'context', type: 'integer', min: 0, value: 'n', summary: 'Lines of context around a match' },
      { name: 'semantic', type: 'boolean', summary: 'Search by meaning through the running server' },
      { name: 'top', type: 'integer', min: 0, value: 'n', summary: 'With --semantic: most results (default 20)' },
      { name: 'threshold', type: 'number', min: 0, max: 1, value: '0..1', summary: 'With --semantic: lowest similarity (default 0.5)' },
      ...SORT,
    ],
    list: true,
    effect: 'read',
    needsServer: 'optional',
    output: 'MemoryGrep',
    examples: [
      'quilltap memories grep "concrete examples" -I --max 3 --context 1 --instance Sandbox',
      'quilltap memories grep "the argument about the lighthouse" --semantic --character Lorian --top 10 --instance Sandbox',
    ],
    handler: ['memories-commands', 'grep'],
  },
  {
    name: 'memories show',
    summary: 'One memory in full, with its related memories',
    grammar: '<id|prefix> [--depth N] [--no-related] [--max-nodes N]',
    args: [{ name: 'id', required: true, summary: 'A memory id or the start of one' }],
    flags: [
      { name: 'depth', type: 'integer', min: 0, value: 'n', summary: 'How far to follow related memories' },
      { name: 'no-related', type: 'boolean', summary: 'Leave out related memories' },
      { name: 'max-nodes', type: 'integer', min: 0, value: 'n', summary: 'Most related memories to show (default 100)' },
    ],
    effect: 'read',
    needsServer: 'never',
    output: 'MemoryShow',
    examples: ['quilltap memories show abc12345 --depth 2 --instance Sandbox'],
    handler: ['memories-commands', 'show'],
  },
  {
    name: 'memories tree',
    summary: 'Tree walk of the related-memory graph',
    grammar: '<id|prefix> [--depth N] [--max-nodes N]',
    args: [{ name: 'id', required: true, summary: 'A memory id or the start of one' }],
    flags: [
      { name: 'depth', type: 'integer', min: 0, value: 'n', summary: 'How deep to walk (default 2)' },
      { name: 'max-nodes', type: 'integer', min: 0, value: 'n', summary: 'Most nodes (default 100, at most 1000)' },
    ],
    effect: 'read',
    needsServer: 'never',
    output: 'MemoryTree',
    examples: ['quilltap memories tree abc12345 --depth 3 --instance Sandbox'],
    handler: ['memories-commands', 'tree'],
  },
  {
    name: 'memories status',
    summary: 'Per-holder rollup, the maintenance ledger and a dangling-link check',
    grammar: '[--character <name|id>]',
    details:
      'Without --character (or with all) it prints one summary row per holder; --character prints that holder in ' +
      'full: counts, tiers, embeddings, the graph, the top memories and recent maintenance. --json carries the same: ' +
      'the summary rows, or the one holder in full. The maintenance ledger comes from the running server when it answers.',
    flags: [{ name: 'character', type: 'string', value: 'name|id|all', complete: ['all'], summary: 'Only this holder, in full' }],
    effect: 'read',
    needsServer: 'optional',
    output: 'MemoryStatus',
    examples: ['quilltap memories status --character Lorian --instance Sandbox'],
    handler: ['memories-commands', 'status'],
  },
  {
    name: 'memories validate',
    summary: 'Check the memory graph; with --repair, ask the server to fix it',
    grammar: '[--character <name|id>] [--list]\n--repair [--write | --dry-run] [--character <name|id>]',
    details:
      'Read-only by default: finds dangling related, consolidated-from and superseded-by links, and memories with no ' +
      'embedding (a warning), and exits 8 (PROBLEMS_FOUND, the report in error.details under --json) if a dangling ' +
      'link remains. --repair asks the running server to repair the graph, and needs --write. Without it the ' +
      'server rehearses the repair and changes nothing; on a terminal the command then asks whether to apply it, ' +
      'elsewhere it exits 2 (WRITE_REQUIRED), or 0 with --dry-run. With --write the server removes the dangling ' +
      'links and queues embedding jobs for memories without one. When the rehearsal finds nothing to repair, ' +
      'nothing is asked.',
    flags: [
      { name: 'character', type: 'string', value: 'name|id|all', complete: ['all'], summary: 'Only this holder' },
      { name: 'list', type: 'boolean', summary: 'List each problem' },
      { name: 'repair', type: 'boolean', summary: 'Ask the running server to repair the graph (needs --write)' },
    ],
    effect: 'read',
    raises: { repair: 'write' },
    writeGuard: 'repair',
    needsServer: 'optional',
    output: 'MemoryValidate',
    examples: [
      'quilltap memories validate --instance Sandbox',
      'quilltap memories validate --repair --dry-run --instance Sandbox',
      'quilltap memories validate --repair --write --instance Sandbox',
    ],
    handler: ['memories-commands', 'validate'],
  },
  {
    name: 'memories keystone',
    summary: 'Mark a memory a keystone, or unmark it with --off',
    grammar: '<id|prefix> [--off] [--write]',
    details:
      'A keystone is a standing fact: always recalled in full, never folded, consolidated or demoted. Without --write ' +
      'this only says what would change: on a terminal it asks whether to go ahead; elsewhere it exits 2 ' +
      '(WRITE_REQUIRED), or 0 with --dry-run. With --write the running server makes the change (at most 5 keystones ' +
      'per holder and subject). A memory already in the state asked for is left alone, and the command exits 0.',
    args: [{ name: 'id', required: true, summary: 'A memory id or the start of one' }],
    flags: [
      { name: 'off', type: 'boolean', summary: 'Unmark it' },
    ],
    effect: 'write',
    writeGuard: true,
    needsServer: 'always',
    output: 'MemoryKeystone',
    examples: ['quilltap memories keystone abc12345 --write --instance Sandbox', 'quilltap memories keystone abc12345 --off --write --instance Sandbox'],
    handler: ['memories-commands', 'keystone'],
  },
  {
    name: 'memories maintain',
    summary: 'Run memory maintenance by hand on the running server',
    grammar: '--character <name|id|all> [--phases a,b,…] [--dry-run] [--max N] [--threshold 0..1] [--cap N]',
    details:
      'Phases, in run order: fold-near-duplicates, consolidate, demote, retire, mirror (default all; naming ' +
      'consolidate brings mirror). --dry-run prints what each phase would do and writes nothing; otherwise one ' +
      "background job per character is queued. 'all' runs every character (a dry run over 'all' must leave out " +
      'consolidate). --max caps the clusters consolidated, --threshold sets the cluster cosine, --cap the hot-row cap ' +
      "for demotion (100-100000). With --json, data is the server's answer as it came.",
    flags: [
      { name: 'character', type: 'string', value: 'name|id|all', complete: ['all'], summary: 'Whose memories' },
      { name: 'phases', type: 'string', value: 'a,b,…', complete: { values: ['fold-near-duplicates', 'consolidate', 'demote', 'retire', 'mirror'], comma: true }, summary: 'Which phases (default all)' },
      { name: 'dry-run', type: 'boolean', summary: 'Say what each phase would do; change nothing' },
      { name: 'max', type: 'integer', min: 0, value: 'n', summary: 'Most clusters to consolidate' },
      { name: 'threshold', type: 'number', min: 0, max: 1, value: '0..1', summary: 'Cluster cosine' },
      { name: 'cap', type: 'integer', value: 'n', summary: 'Hot-row cap for demotion' },
    ],
    effect: 'write',
    // Not a tool of `quilltap mcp`: its phases fold, consolidate, demote and retire memories without a --write guard.
    mcp: false,
    needsServer: 'always',
    output: 'MemoryMaintain',
    examples: [
      'quilltap memories maintain --character Lorian --dry-run --instance Sandbox',
      'quilltap memories maintain --character Lorian --phases consolidate --max 100 --instance Sandbox',
      'quilltap memories maintain --character all --phases demote,retire --dry-run --instance Sandbox',
    ],
    handler: ['memories-commands', 'maintain'],
  },
];
