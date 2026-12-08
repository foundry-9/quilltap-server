'use strict';

/** `quilltap docs`: the document stores (the Scriptorium). */

const uri = { name: 'uri', type: 'boolean', summary: 'Show each row\'s qtap:// URI instead of the store and path columns' };
const MOUNT = { name: 'store', required: true, summary: 'A store name or id, or a qtap:// URI for <store> <path>' };
const PATH = { name: 'path', summary: 'A path inside the store' };

function serverVerb(name, summary, grammar, args, extraFlags, examples, output, details) {
  return {
    name: `docs ${name}`,
    summary,
    grammar,
    details,
    args,
    flags: extraFlags,
    effect: 'write',
    needsServer: 'always',
    examples,
    output,
    handler: ['docs-commands', name],
  };
}

module.exports = [
  {
    name: 'docs',
    group: 'data',
    summary: 'Inspect, read, change and export document stores',
    details:
      'A store is named by its name or UUID. Names are case-insensitive; an ambiguous name prints the candidates and ' +
      'exits 4 (an unknown one exits 3). A renamed store still answers to a name it used to carry, until another store takes that name. ' +
      'Anywhere a <store> <path> pair is taken you may pass one qtap:// URI instead (qtap://Notes/today.md); the CLI ' +
      'addresses document stores only, so qtap://self/, qtap://project/ and qtap://general/ are refused. ' +
      'Reads (list, show, files, ls, tree, read, export, find, grep, status, docker-mounts) open the mount-index ' +
      'database directly and work with the server down. Anything that changes a store or uses the search index ' +
      '(write, delete, mkdir, move, copy, link, rmdir, mvdir, scan, reindex, embed, grep --semantic, read --base64) ' +
      'needs the running Quilltap server; without it the command changes nothing and exits with status 6. ' +
      'Every write computes a SHA-256 on both ends and compares them before reporting success.',
    examples: [
      'quilltap docs list --instance Sandbox',
      'quilltap docs ls Notes --instance Sandbox',
      'quilltap docs read qtap://Notes/today.md --instance Sandbox',
    ],
  },
  {
    name: 'docs list',
    summary: 'List every store',
    grammar: '',
    flags: [{ name: 'names-only', type: 'boolean', hidden: true, summary: 'Print only the names (for shell completion)' }],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs list --instance Sandbox'],
    output: 'StoreList',
    handler: ['docs-commands', 'list'],
  },
  {
    name: 'docs show',
    summary: 'Details for one store',
    grammar: '<store>',
    args: [MOUNT],
    flags: [],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs show Notes --instance Sandbox'],
    output: 'StoreShow',
    handler: ['docs-commands', 'show'],
  },
  {
    name: 'docs files',
    summary: 'List the files in a store',
    grammar: '<store> [--folder <path>] [--uri]',
    args: [MOUNT],
    flags: [{ name: 'folder', type: 'string', value: 'path', summary: 'Only files under this folder' }, uri],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs files Notes --folder 2026 --instance Sandbox'],
    output: 'StoreFiles',
    handler: ['docs-commands', 'files'],
  },
  {
    name: 'docs ls',
    aliases: ['dir'],
    summary: 'ls-style listing of one folder or file',
    grammar: '<store> [path] [-R] [--sort name|time|size|links] [-r] [--links]',
    details:
      'The "text" column: = the file is text, T extracted text is stored, ~ extraction pending, ! extraction failed, ' +
      '- none. The "emb" column: Y every chunk has an embedding, ~ some do, - no chunks. --links counts deliberate ' +
      'links made with "docs link", not unrelated files that happen to share bytes.',
    args: [MOUNT, PATH],
    flags: [
      { name: 'recursive', short: 'R', type: 'boolean', summary: 'List every file below, grouped by folder' },
      { name: 'sort', type: 'string', value: 'name|time|size|links', summary: 'Sort by name (default), time, size or hard-link count' },
      { name: 'reverse', short: 'r', type: 'boolean', summary: 'Reverse the sort' },
      { name: 'links', type: 'boolean', summary: 'Under each file with more than one hard link, list its other paths' },
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs ls Notes 2026/may --links --instance Sandbox', 'quilltap docs dir Notes today.md --json --instance Sandbox'],
    output: 'StoreLs',
    handler: ['docs-commands', 'ls'],
  },
  {
    name: 'docs tree',
    summary: 'Tree view of a folder hierarchy',
    grammar: '<store> [path] [--depth N] [--max-nodes N]',
    args: [MOUNT, PATH],
    flags: [
      { name: 'depth', type: 'string', value: 'n', summary: 'Deepest level to show (default 20)' },
      { name: 'max-nodes', type: 'string', value: 'n', summary: 'Most entries to show (default 1000)' },
      { name: 'long', type: 'boolean', summary: 'Reserved; accepted and ignored' },
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs tree Notes --depth 2 --instance Sandbox'],
    output: 'StoreTree',
    handler: ['docs-commands', 'tree'],
  },
  {
    name: 'docs read',
    summary: "Print a file's contents",
    grammar: '<store> <path> [--rendered | --base64] [--force]',
    details:
      'A binary file is not printed to a terminal unless --force is given; redirect it to a file instead. ' +
      '--base64 fetches the raw bytes from the running server. With --json the content is in data.content: ' +
      'text as a string, binary bytes as a blob (add --blobs base64 for the bytes), --base64 as a base64 string.',
    args: [MOUNT, PATH],
    flags: [
      { name: 'rendered', type: 'boolean', summary: 'Print the extracted plain text' },
      { name: 'base64', type: 'boolean', summary: 'Fetch the raw bytes through the running server' },
      { name: 'force', type: 'boolean', summary: 'Print a binary file to the terminal anyway' },
    ],
    effect: 'read',
    needsServer: 'optional',
    examples: ['quilltap docs read Notes today.md --instance Sandbox', 'quilltap docs read --base64 Notes image.png --instance Sandbox > image.png'],
    output: 'StoreRead',
    handler: ['docs-commands', 'read'],
  },
  {
    name: 'docs export',
    summary: 'Export a whole store to a directory',
    grammar: '<store> <outputDir>',
    args: [{ name: 'store', required: true, summary: 'A store name or id' }, { name: 'outputDir', required: true, summary: 'A directory on disk' }],
    flags: [],
    effect: 'write',
    needsServer: 'never',
    examples: ['quilltap docs export Notes ~/notes-export --instance Sandbox'],
    output: 'StoreExport',
    handler: ['docs-commands', 'export'],
  },
  {
    name: 'docs find',
    summary: 'Find files (or folders) whose name contains a pattern',
    grammar: '<pattern> [--mount <name|id|all>] [--type file|folder] [--ext <ext>] [--limit N] [--offset N] [--all] [--uri]',
    args: [{ name: 'pattern', required: true, summary: 'Text to find in names' }],
    flags: [
      { name: 'mount', type: 'string', value: 'name|id|all', summary: 'Search one store (a qtap://store/ URI works too)' },
      { name: 'type', type: 'string', value: 'file|folder', summary: 'Find files (default) or folders' },
      { name: 'ext', type: 'string', value: 'ext', summary: 'Only files with this extension' },
      uri,
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    examples: ['quilltap docs find Manifesto --instance Sandbox', 'quilltap docs find Knowledge --mount Notes --ext md --instance Sandbox'],
    output: 'StoreFind',
    handler: ['docs-commands', 'find'],
  },
  {
    name: 'docs grep',
    summary: 'Search inside extracted text, or by meaning with --semantic',
    grammar: '<pattern> [--mount <name|id|all>] [-I] [-l] [--max N] [--context N] [--uri]\n' +
      '<query> --semantic [--mount <name|id|all>] [--top N] [--threshold 0..1]',
    details: '--semantic searches the embedded chunks through the running server (default --top 20, --threshold 0.5); ' +
      'its --json data is the server\'s answer, { results, count, query, embeddingModel, embeddingDimensions }.',
    args: [{ name: 'pattern', required: true, summary: 'Text to find' }],
    flags: [
      { name: 'mount', type: 'string', value: 'name|id|all', summary: 'Search one store (a qtap://store/ URI works too)' },
      { name: 'ignore-case', short: 'I', type: 'boolean', summary: 'Match regardless of case' },
      { name: 'paths-only', short: 'l', type: 'boolean', summary: 'Print only the matching files' },
      { name: 'max', type: 'string', value: 'n', summary: 'Most matches per file' },
      { name: 'context', type: 'string', value: 'n', summary: 'Lines of context around a match' },
      { name: 'semantic', type: 'boolean', summary: 'Search by meaning through the running server' },
      { name: 'top', type: 'string', value: 'n', summary: 'With --semantic: most results (default 20)' },
      { name: 'threshold', type: 'number', min: 0, max: 1, value: '0..1', summary: 'With --semantic: lowest similarity (default 0.5)' },
      uri,
    ],
    effect: 'read',
    needsServer: 'optional',
    examples: [
      'quilltap docs grep "brass key" --mount Notes --ignore-case --instance Sandbox',
      'quilltap docs grep TODO --mount Notes -l --instance Sandbox',
      'quilltap docs grep "what did we decide about pricing" --semantic --mount Notes --top 10 --instance Sandbox',
    ],
    output: 'StoreGrep',
    handler: ['docs-commands', 'grep'],
  },
  {
    name: 'docs status',
    summary: 'Extraction and embedding rollup per store',
    grammar: '[--mount <name|id>] [--top N]',
    details: 'Without --mount or --top, one summary row per store (the file and chunk counts); under --json the ' +
      'oldest-pending and oldest-failed lists are then empty. --mount <store> or --top N adds the per-store ' +
      'detail: the N (default 5) oldest pending and failed extractions.',
    flags: [
      { name: 'mount', type: 'string', value: 'name|id', summary: 'Only this store, with its detail' },
      { name: 'top', type: 'string', value: 'n', summary: 'How many files to list per problem (default 5; asks for the detail)' },
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs status --instance Sandbox', 'quilltap docs status --mount Notes --top 10 --instance Sandbox'],
    output: 'StoreStatus',
    handler: ['docs-commands', 'status'],
  },
  {
    name: 'docs docker-mounts',
    summary: "The bind mounts this instance's filesystem stores need under Docker",
    grammar: '[--format args]',
    details: '--format args prints only the docker run flags, one per line. --format json is the same as --json ' +
      '(the envelope; data is { binds, skipped, warnings, unsupported }).',
    flags: [{ name: 'format', type: 'string', value: 'args|json', summary: 'docker run flags (args), or json (an alias of --json); default: a table' }],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs docker-mounts --format args --instance Sandbox'],
    output: 'DockerMountPlan',
    handler: ['docs-commands', 'dockerMounts'],
  },
  serverVerb('scan', 'Rescan a store through the running server', '<store>', [MOUNT], [],
    ['quilltap docs scan Notes --instance Sandbox'], 'StoreScan'),
  serverVerb('reindex', 'Re-extract text and re-chunk files', '<store> [path] [--force]', [MOUNT, PATH],
    [{ name: 'force', type: 'boolean', summary: 'Redo files that look current' }],
    ['quilltap docs reindex Notes Knowledge --force --instance Sandbox'], 'StoreReindex'),
  serverVerb('embed', 'Queue embedding jobs for chunks that have none', '<store> [path] [--force] [--wait]', [MOUNT, PATH],
    [
      { name: 'force', type: 'boolean', summary: 'Re-embed chunks that already have one' },
      { name: 'wait', type: 'boolean', summary: 'Wait for the jobs to finish' },
    ],
    ['quilltap docs embed Notes --wait --instance Sandbox'], 'StoreEmbed'),
  serverVerb('write', 'Write a file from a local file or stdin', '<store> <path> [file] [--force] [--base64]',
    [MOUNT, PATH, { name: 'file', summary: 'A local file (default: stdin)' }],
    [
      { name: 'force', type: 'boolean', summary: 'Overwrite an existing file' },
      { name: 'base64', type: 'boolean', summary: 'Send the bytes as base64 JSON (the file browser\'s route)' },
    ],
    ['quilltap docs write Notes today.md --instance Sandbox < draft.md', 'quilltap docs write Notes today.md draft.md --force --instance Sandbox'], 'StoreWrite'),
  serverVerb('delete', 'Delete a file (a missing file is not an error)', '<store> <path>', [MOUNT, PATH], [],
    ['quilltap docs delete Notes today.md --instance Sandbox'], 'StoreDelete'),
  serverVerb('mkdir', 'Create a folder (an existing one is not an error)', '<store> <path>', [MOUNT, PATH], [],
    ['quilltap docs mkdir Notes 2026/may --instance Sandbox'], 'StoreMkdir'),
  serverVerb('move', 'Move a file (the link moves; no bytes are copied)', '<srcStore> <srcPath> <dstStore> <dstPath>',
    [MOUNT, PATH, { name: 'dstStore', summary: 'Destination store' }, { name: 'dstPath', summary: 'Destination path' }], [],
    ['quilltap docs move Drafts foo.md Notes 2026/foo.md --instance Sandbox'], 'StoreFileOp'),
  serverVerb('copy', 'Copy a file; the copy is independent', '<srcStore> <srcPath> <dstStore> <dstPath> [--force]',
    [MOUNT, PATH, { name: 'dstStore', summary: 'Destination store' }, { name: 'dstPath', summary: 'Destination path' }],
    [{ name: 'force', type: 'boolean', summary: 'Overwrite the destination and copy the bytes' }],
    ['quilltap docs copy Notes today.md Archive 2026-05/today.md --instance Sandbox'], 'StoreFileOp'),
  serverVerb('link', 'Hard-link a file: one file, two paths', '<srcStore> <srcPath> <dstStore> <dstPath>',
    [MOUNT, PATH, { name: 'dstStore', summary: 'Destination store' }, { name: 'dstPath', summary: 'Destination path' }], [],
    ['quilltap docs link Notes today.md Archive 2026-05/today.md --instance Sandbox'], 'StoreLink'),
  serverVerb('rmdir', 'Delete an empty folder', '<store> <path>', [MOUNT, PATH], [],
    ['quilltap docs rmdir Notes 2026/may --instance Sandbox'], 'StoreRmdir'),
  serverVerb('mvdir', 'Rename or move a folder', '<store> <fromPath> <toPath>',
    [MOUNT, { name: 'fromPath', summary: 'The folder' }, { name: 'toPath', summary: 'Its new path' }], [],
    ['quilltap docs mvdir Notes drafts/old drafts/archive --instance Sandbox'], 'StoreMvdir'),
];
