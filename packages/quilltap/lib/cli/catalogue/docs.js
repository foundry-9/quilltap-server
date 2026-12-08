'use strict';

/** `quilltap docs`: the document stores (the Scriptorium). */

const json = { name: 'json', type: 'boolean', summary: 'Machine-readable output' };
const uri = { name: 'uri', type: 'boolean', summary: 'Show each row\'s qtap:// URI instead of the store and path columns' };
const MOUNT = { name: 'store', required: true, summary: 'A store name or id, or a qtap:// URI for <store> <path>' };
const PATH = { name: 'path', summary: 'A path inside the store' };

function serverVerb(name, summary, grammar, args, extraFlags, examples, details) {
  return {
    name: `docs ${name}`,
    summary,
    grammar,
    details,
    args,
    flags: [...extraFlags, json],
    effect: 'write',
    needsServer: 'always',
    examples,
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
      'exits non-zero. A renamed store still answers to a name it used to carry, until another store takes that name. ' +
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
    grammar: '[--json]',
    flags: [json, { name: 'names-only', type: 'boolean', hidden: true, summary: 'Print only the names (for shell completion)' }],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs list --instance Sandbox'],
    handler: ['docs-commands', 'list'],
  },
  {
    name: 'docs show',
    summary: 'Details for one store',
    grammar: '<store> [--json]',
    args: [MOUNT],
    flags: [json],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs show Notes --instance Sandbox'],
    handler: ['docs-commands', 'show'],
  },
  {
    name: 'docs files',
    summary: 'List the files in a store',
    grammar: '<store> [--folder <path>] [--uri] [--json]',
    args: [MOUNT],
    flags: [{ name: 'folder', type: 'string', value: 'path', summary: 'Only files under this folder' }, uri, json],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs files Notes --folder 2026 --instance Sandbox'],
    handler: ['docs-commands', 'files'],
  },
  {
    name: 'docs ls',
    aliases: ['dir'],
    summary: 'ls-style listing of one folder or file',
    grammar: '<store> [path] [-R] [--sort name|time|size|links] [-r] [--links] [--json]',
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
      json,
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs ls Notes 2026/may --links --instance Sandbox', 'quilltap docs dir Notes today.md --json --instance Sandbox'],
    handler: ['docs-commands', 'ls'],
  },
  {
    name: 'docs tree',
    summary: 'Tree view of a folder hierarchy',
    grammar: '<store> [path] [--depth N] [--max-nodes N] [--json]',
    args: [MOUNT, PATH],
    flags: [
      { name: 'depth', type: 'string', value: 'n', summary: 'Deepest level to show (default 20)' },
      { name: 'max-nodes', type: 'string', value: 'n', summary: 'Most entries to show (default 1000)' },
      { name: 'long', type: 'boolean', summary: 'Reserved; accepted and ignored' },
      json,
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs tree Notes --depth 2 --instance Sandbox'],
    handler: ['docs-commands', 'tree'],
  },
  {
    name: 'docs read',
    summary: "Print a file's contents",
    grammar: '<store> <path> [--rendered | --base64] [--force]',
    details:
      'A binary file is not printed to a terminal unless --force is given; redirect it to a file instead. ' +
      '--base64 fetches the raw bytes from the running server.',
    args: [MOUNT, PATH],
    flags: [
      { name: 'rendered', type: 'boolean', summary: 'Print the extracted plain text' },
      { name: 'base64', type: 'boolean', summary: 'Fetch the raw bytes through the running server' },
      { name: 'force', type: 'boolean', summary: 'Print a binary file to the terminal anyway' },
    ],
    effect: 'read',
    needsServer: 'optional',
    examples: ['quilltap docs read Notes today.md --instance Sandbox', 'quilltap docs read --base64 Notes image.png --instance Sandbox > image.png'],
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
    handler: ['docs-commands', 'export'],
  },
  {
    name: 'docs find',
    summary: 'Find files (or folders) whose name contains a pattern',
    grammar: '<pattern> [--mount <name|id|all>] [--type file|folder] [--ext <ext>] [--limit N] [--uri] [--json]',
    args: [{ name: 'pattern', required: true, summary: 'Text to find in names' }],
    flags: [
      { name: 'mount', type: 'string', value: 'name|id|all', summary: 'Search one store (a qtap://store/ URI works too)' },
      { name: 'type', type: 'string', value: 'file|folder', summary: 'Find files (default) or folders' },
      { name: 'ext', type: 'string', value: 'ext', summary: 'Only files with this extension' },
      { name: 'limit', type: 'string', value: 'n', summary: 'Most rows (default 100)' },
      uri,
      json,
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs find Manifesto --instance Sandbox', 'quilltap docs find Knowledge --mount Notes --ext md --instance Sandbox'],
    handler: ['docs-commands', 'find'],
  },
  {
    name: 'docs grep',
    summary: 'Search inside extracted text, or by meaning with --semantic',
    grammar: '<pattern> [--mount <name|id|all>] [-I] [-l] [--max N] [--context N] [--uri] [--json]\n' +
      '<query> --semantic [--mount <name|id|all>] [--top N] [--threshold 0..1] [--json]',
    details: '--semantic searches the embedded chunks through the running server (default --top 20, --threshold 0.5).',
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
      json,
    ],
    effect: 'read',
    needsServer: 'optional',
    examples: [
      'quilltap docs grep "brass key" --mount Notes --ignore-case --instance Sandbox',
      'quilltap docs grep TODO --mount Notes -l --instance Sandbox',
      'quilltap docs grep "what did we decide about pricing" --semantic --mount Notes --top 10 --instance Sandbox',
    ],
    handler: ['docs-commands', 'grep'],
  },
  {
    name: 'docs status',
    summary: 'Extraction and embedding rollup per store',
    grammar: '[--mount <name|id>] [--top N] [--json]',
    flags: [
      { name: 'mount', type: 'string', value: 'name|id', summary: 'Only this store' },
      { name: 'top', type: 'string', value: 'n', summary: 'How many files to list per problem' },
      json,
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs status --instance Sandbox', 'quilltap docs status --mount Notes --top 10 --instance Sandbox'],
    handler: ['docs-commands', 'status'],
  },
  {
    name: 'docs docker-mounts',
    summary: "The bind mounts this instance's filesystem stores need under Docker",
    grammar: '[--format args|json]',
    flags: [{ name: 'format', type: 'string', value: 'args|json', summary: 'docker run flags, or JSON (default: a table)' }, json],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap docs docker-mounts --format args --instance Sandbox'],
    handler: ['docs-commands', 'dockerMounts'],
  },
  serverVerb('scan', 'Rescan a store through the running server', '<store> [--json]', [MOUNT], [],
    ['quilltap docs scan Notes --instance Sandbox']),
  serverVerb('reindex', 'Re-extract text and re-chunk files', '<store> [path] [--force] [--json]', [MOUNT, PATH],
    [{ name: 'force', type: 'boolean', summary: 'Redo files that look current' }],
    ['quilltap docs reindex Notes Knowledge --force --instance Sandbox']),
  serverVerb('embed', 'Queue embedding jobs for chunks that have none', '<store> [path] [--force] [--wait] [--json]', [MOUNT, PATH],
    [
      { name: 'force', type: 'boolean', summary: 'Re-embed chunks that already have one' },
      { name: 'wait', type: 'boolean', summary: 'Wait for the jobs to finish' },
    ],
    ['quilltap docs embed Notes --wait --instance Sandbox']),
  serverVerb('write', 'Write a file from a local file or stdin', '<store> <path> [file] [--force] [--base64] [--json]',
    [MOUNT, PATH, { name: 'file', summary: 'A local file (default: stdin)' }],
    [
      { name: 'force', type: 'boolean', summary: 'Overwrite an existing file' },
      { name: 'base64', type: 'boolean', summary: 'Send the bytes as base64 JSON (the file browser\'s route)' },
    ],
    ['quilltap docs write Notes today.md --instance Sandbox < draft.md', 'quilltap docs write Notes today.md draft.md --force --instance Sandbox']),
  serverVerb('delete', 'Delete a file (a missing file is not an error)', '<store> <path> [--json]', [MOUNT, PATH], [],
    ['quilltap docs delete Notes today.md --instance Sandbox']),
  serverVerb('mkdir', 'Create a folder (an existing one is not an error)', '<store> <path> [--json]', [MOUNT, PATH], [],
    ['quilltap docs mkdir Notes 2026/may --instance Sandbox']),
  serverVerb('move', 'Move a file (the link moves; no bytes are copied)', '<srcStore> <srcPath> <dstStore> <dstPath> [--json]',
    [MOUNT, PATH, { name: 'dstStore', summary: 'Destination store' }, { name: 'dstPath', summary: 'Destination path' }], [],
    ['quilltap docs move Drafts foo.md Notes 2026/foo.md --instance Sandbox']),
  serverVerb('copy', 'Copy a file; the copy is independent', '<srcStore> <srcPath> <dstStore> <dstPath> [--force] [--json]',
    [MOUNT, PATH, { name: 'dstStore', summary: 'Destination store' }, { name: 'dstPath', summary: 'Destination path' }],
    [{ name: 'force', type: 'boolean', summary: 'Overwrite the destination and copy the bytes' }],
    ['quilltap docs copy Notes today.md Archive 2026-05/today.md --instance Sandbox']),
  serverVerb('link', 'Hard-link a file: one file, two paths', '<srcStore> <srcPath> <dstStore> <dstPath> [--json]',
    [MOUNT, PATH, { name: 'dstStore', summary: 'Destination store' }, { name: 'dstPath', summary: 'Destination path' }], [],
    ['quilltap docs link Notes today.md Archive 2026-05/today.md --instance Sandbox']),
  serverVerb('rmdir', 'Delete an empty folder', '<store> <path> [--json]', [MOUNT, PATH], [],
    ['quilltap docs rmdir Notes 2026/may --instance Sandbox']),
  serverVerb('mvdir', 'Rename or move a folder', '<store> <fromPath> <toPath> [--json]',
    [MOUNT, { name: 'fromPath', summary: 'The folder' }, { name: 'toPath', summary: 'Its new path' }], [],
    ['quilltap docs mvdir Notes drafts/old drafts/archive --instance Sandbox']),
];
