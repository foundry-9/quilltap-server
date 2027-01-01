'use strict';

/**
 * `quilltap stores`: the document stores (the Scriptorium). `docs` is a
 * permanent second name for it.
 */

const uri = { name: 'uri', type: 'boolean', summary: 'Show each row\'s qtap:// URI instead of the store and path columns' };
const MOUNT = { name: 'store', required: true, complete: 'store', summary: 'A store name or id, or a qtap:// URI for <store> <path>' };
const PATH = { name: 'path', summary: 'A path inside the store' };

function serverVerb(name, summary, grammar, args, extraFlags, examples, output, extra = {}) {
  return {
    name: `stores ${name}`,
    summary,
    grammar,
    args,
    flags: extraFlags,
    effect: 'write',
    needsServer: 'always',
    examples,
    output,
    handler: ['docs-commands', name],
    ...extra,
  };
}

/** The guard paragraph of a destructive store verb. */
const GUARD =
  'Without --write the command looks the path up in the store (no server needed), says what it would change, ' +
  'and changes nothing: on a terminal it asks whether to go ahead; elsewhere it exits 2 (WRITE_REQUIRED, the ' +
  'preview in error.details), or 0 with --dry-run.';

/** The same, for a verb that is destructive only under --force. */
const FORCE_GUARD = `With --force, ${GUARD.charAt(0).toLowerCase()}${GUARD.slice(1)}`;

module.exports = [
  {
    name: 'stores',
    aliases: ['docs'],
    group: 'data',
    summary: 'Inspect, read, change, sync and export document stores',
    details:
      'A store is named by its name or UUID. Names are case-insensitive; an ambiguous name prints the candidates and ' +
      'exits 4 (an unknown one exits 3). A renamed store still answers to a name it used to carry, until another store takes that name. ' +
      'Anywhere a <store> <path> pair is taken you may pass one qtap:// URI instead (qtap://Notes/today.md); the CLI ' +
      'addresses document stores only, so qtap://self/, qtap://project/ and qtap://general/ are refused. ' +
      'Reads (list, show, files, ls, tree, read, export, find, grep, status, docker-mounts) open the mount-index ' +
      'database directly and work with the server down. Anything that changes a store or uses the search index ' +
      '(write, delete, mkdir, move, copy, link, rmdir, mvdir, sync, scan, reindex, embed, grep --semantic, read --base64) ' +
      'needs the running Quilltap server; without it the command changes nothing and exits with status 6. ' +
      'Every write computes a SHA-256 on both ends and compares them before reporting success. delete, rmdir, and ' +
      'write or copy with --force remove or overwrite data and need --write; without it they preview and change ' +
      'nothing. "docs" is another name for "stores".',
    examples: [
      'quilltap stores list --instance Sandbox',
      'quilltap stores ls Notes --instance Sandbox',
      'quilltap stores read qtap://Notes/today.md --instance Sandbox',
    ],
  },
  {
    name: 'stores list',
    summary: 'List every store',
    grammar: '',
    flags: [{ name: 'names-only', type: 'boolean', hidden: true, summary: 'Print only the names (for shell completion)' }],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap stores list --instance Sandbox'],
    output: 'StoreList',
    handler: ['docs-commands', 'list'],
  },
  {
    name: 'stores show',
    summary: 'Details for one store',
    grammar: '<store>',
    args: [MOUNT],
    flags: [],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap stores show Notes --instance Sandbox'],
    output: 'StoreShow',
    handler: ['docs-commands', 'show'],
  },
  {
    name: 'stores files',
    summary: 'List the files in a store',
    grammar: '<store> [--folder <path>] [--uri]',
    args: [MOUNT],
    flags: [{ name: 'folder', type: 'string', value: 'path', summary: 'Only files under this folder' }, uri],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap stores files Notes --folder 2026 --instance Sandbox'],
    output: 'StoreFiles',
    handler: ['docs-commands', 'files'],
  },
  {
    name: 'stores ls',
    aliases: ['dir'],
    summary: 'ls-style listing of one folder or file',
    grammar: '<store> [path] [-R] [--sort name|time|size|links] [-r] [--links]',
    details:
      'The "text" column: = the file is text, T extracted text is stored, ~ extraction pending, ! extraction failed, ' +
      '- none. The "emb" column: Y every chunk has an embedding, ~ some do, - no chunks. --links counts deliberate ' +
      'links made with "stores link", not unrelated files that happen to share bytes.',
    args: [MOUNT, PATH],
    flags: [
      { name: 'recursive', short: 'R', type: 'boolean', summary: 'List every file below, grouped by folder' },
      { name: 'sort', type: 'string', value: 'name|time|size|links', complete: ['name', 'time', 'size', 'links'], summary: 'Sort by name (default), time, size or hard-link count' },
      { name: 'reverse', short: 'r', type: 'boolean', summary: 'Reverse the sort' },
      { name: 'links', type: 'boolean', summary: 'Under each file with more than one hard link, list its other paths' },
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap stores ls Notes 2026/may --links --instance Sandbox', 'quilltap docs dir Notes today.md --json --instance Sandbox'],
    output: 'StoreLs',
    handler: ['docs-commands', 'ls'],
  },
  {
    name: 'stores tree',
    summary: 'Tree view of a folder hierarchy',
    grammar: '<store> [path] [--depth N] [--max-nodes N]',
    args: [MOUNT, PATH],
    flags: [
      { name: 'depth', type: 'integer', min: 0, value: 'n', summary: 'Deepest level to show (default 20)' },
      { name: 'max-nodes', type: 'integer', min: 0, value: 'n', summary: 'Most entries to show (default 1000)' },
      { name: 'long', type: 'boolean', summary: 'Reserved; accepted and ignored' },
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap stores tree Notes --depth 2 --instance Sandbox'],
    output: 'StoreTree',
    handler: ['docs-commands', 'tree'],
  },
  {
    name: 'stores read',
    summary: "Print a file's contents",
    grammar: '<store> <path> [--rendered | --base64] [--force]',
    details:
      'A binary file is not printed to a terminal unless --force is given; redirect it to a file instead. ' +
      '--base64 fetches the raw bytes from the running server. With --json the content is in data.content: ' +
      'text as a string, binary bytes as a blob (add --blobs base64 for the bytes), --base64 as a base64 string. ' +
      'A text file on disk that is not UTF-8 is given as binary; with --rendered it is given as text marked notUtf8.',
    args: [MOUNT, PATH],
    flags: [
      { name: 'rendered', type: 'boolean', summary: 'Print the extracted plain text' },
      { name: 'base64', type: 'boolean', summary: 'Fetch the raw bytes through the running server' },
      { name: 'force', type: 'boolean', summary: 'Print a binary file to the terminal anyway' },
    ],
    effect: 'read',
    needsServer: 'optional',
    examples: ['quilltap stores read Notes today.md --instance Sandbox', 'quilltap stores read --base64 Notes image.png --instance Sandbox > image.png'],
    output: 'StoreRead',
    handler: ['docs-commands', 'read'],
  },
  {
    name: 'stores export',
    summary: 'Export a whole store to a directory',
    grammar: '<store> <outputDir>',
    args: [{ name: 'store', required: true, complete: 'store', summary: 'A store name or id' }, { name: 'outputDir', required: true, complete: 'dir', summary: 'A directory on disk' }],
    flags: [],
    details: 'Writes files on disk, so --read-only refuses it.',
    effect: 'write',
    needsServer: 'never',
    // Not a tool of `quilltap mcp`: it writes to a host folder.
    mcp: false,
    examples: ['quilltap stores export Notes ~/notes-export --instance Sandbox'],
    output: 'StoreExport',
    handler: ['docs-commands', 'export'],
  },
  {
    name: 'stores find',
    summary: 'Find files (or folders) whose name contains a pattern',
    grammar: '<pattern> [--mount <name|id|all>] [--type file|folder] [--ext <ext>] [--limit N] [--offset N] [--all] [--uri]',
    args: [{ name: 'pattern', required: true, summary: 'Text to find in names' }],
    flags: [
      { name: 'mount', type: 'string', value: 'name|id|all', complete: 'store', summary: 'Search one store (a qtap://store/ URI works too)' },
      { name: 'type', type: 'string', value: 'file|folder', complete: ['file', 'folder'], summary: 'Find files (default) or folders' },
      { name: 'ext', type: 'string', value: 'ext', summary: 'Only files with this extension' },
      uri,
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    examples: ['quilltap stores find Manifesto --instance Sandbox', 'quilltap stores find Knowledge --mount Notes --ext md --instance Sandbox'],
    output: 'StoreFind',
    handler: ['docs-commands', 'find'],
  },
  {
    name: 'stores which',
    summary: 'Show where a file\'s contents are already stored',
    grammar: '<file|sha256> [--uri]',
    details:
      'Hashes the local file (SHA-256), or takes a hash of 64 hex digits, and lists every place in every store that ' +
      'holds exactly those bytes, oldest first. "filed" says whether Quilltap filed it (it has a category and shows ' +
      'among the Library\'s files and pickers). Nothing listed means the contents are not stored here. A picture ' +
      'Quilltap converted to WebP when it was stored matches its stored WebP, not the original you uploaded.',
    args: [{ name: 'target', required: true, complete: 'file', summary: 'A local file, or its SHA-256' }],
    flags: [uri],
    effect: 'read',
    needsServer: 'never',
    // Not a tool of `quilltap mcp`: its argument may be a host file.
    mcp: false,
    examples: ['quilltap stores which ~/Pictures/lighthouse.webp --instance Sandbox', 'quilltap stores which 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 --instance Sandbox'],
    output: 'StoreWhich',
    handler: ['docs-commands', 'which'],
  },
  {
    name: 'stores grep',
    summary: 'Search inside extracted text, or by meaning with --semantic',
    grammar: '<pattern> [--mount <name|id|all>] [-I] [-l] [--max N] [--context N] [--uri]\n' +
      '<query> --semantic [--mount <name|id|all>] [--top N] [--threshold 0..1]',
    details: '--semantic searches the embedded chunks through the running server (default --top 20, --threshold 0.5); ' +
      'its --json data is the server\'s answer, { results, count, query, embeddingModel, embeddingDimensions }.',
    args: [{ name: 'pattern', required: true, summary: 'Text to find' }],
    flags: [
      { name: 'mount', type: 'string', value: 'name|id|all', complete: 'store', summary: 'Search one store (a qtap://store/ URI works too)' },
      { name: 'ignore-case', short: 'I', type: 'boolean', summary: 'Match regardless of case' },
      { name: 'paths-only', short: 'l', type: 'boolean', summary: 'Print only the matching files' },
      { name: 'max', type: 'integer', min: 0, value: 'n', summary: 'Most matches per file' },
      { name: 'context', type: 'integer', min: 0, value: 'n', summary: 'Lines of context around a match' },
      { name: 'semantic', type: 'boolean', summary: 'Search by meaning through the running server' },
      { name: 'top', type: 'integer', min: 0, value: 'n', summary: 'With --semantic: most results (default 20)' },
      { name: 'threshold', type: 'number', min: 0, max: 1, value: '0..1', summary: 'With --semantic: lowest similarity (default 0.5)' },
      uri,
    ],
    effect: 'read',
    needsServer: 'optional',
    examples: [
      'quilltap stores grep "brass key" --mount Notes --ignore-case --instance Sandbox',
      'quilltap stores grep TODO --mount Notes -l --instance Sandbox',
      'quilltap stores grep "what did we decide about pricing" --semantic --mount Notes --top 10 --instance Sandbox',
    ],
    output: 'StoreGrep',
    handler: ['docs-commands', 'grep'],
  },
  {
    name: 'stores status',
    summary: 'Extraction and embedding rollup per store',
    grammar: '[--mount <name|id>] [--top N]',
    details: 'Without --mount or --top, one summary row per store (the file and chunk counts); under --json the ' +
      'oldest-pending and oldest-failed lists are then empty. --mount <store> or --top N adds the per-store ' +
      'detail: the N (default 5) oldest pending and failed extractions.',
    flags: [
      { name: 'mount', type: 'string', value: 'name|id', complete: 'store', summary: 'Only this store, with its detail' },
      { name: 'top', type: 'integer', min: 0, value: 'n', summary: 'How many files to list per problem (default 5; asks for the detail)' },
    ],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap stores status --instance Sandbox', 'quilltap stores status --mount Notes --top 10 --instance Sandbox'],
    output: 'StoreStatus',
    handler: ['docs-commands', 'status'],
  },
  {
    name: 'stores docker-mounts',
    summary: "The bind mounts this instance's filesystem stores need under Docker",
    grammar: '[--format args]',
    details: '--format args prints only the docker run flags, one per line. With --json, data is { binds, skipped, ' +
      'warnings, unsupported }.',
    // --format is a text-mode choice: not an input of `quilltap mcp`.
    flags: [{ name: 'format', type: 'enum', values: ['args'], value: 'args', mcp: false, summary: 'args: only the docker run flags; default: a table' }],
    effect: 'read',
    needsServer: 'never',
    examples: ['quilltap stores docker-mounts --format args --instance Sandbox'],
    output: 'DockerMountPlan',
    handler: ['docs-commands', 'dockerMounts'],
  },
  serverVerb('scan', 'Rescan a store through the running server', '<store>', [MOUNT], [],
    ['quilltap stores scan Notes --instance Sandbox'], 'StoreScan'),
  serverVerb('reindex', 'Re-extract text and re-chunk files', '<store> [path] [--force]', [MOUNT, PATH],
    [{ name: 'force', type: 'boolean', summary: 'Redo files that look current' }],
    ['quilltap stores reindex Notes Knowledge --force --instance Sandbox'], 'StoreReindex'),
  serverVerb('embed', 'Queue embedding jobs for chunks that have none', '<store> [path] [--force] [--wait]', [MOUNT, PATH],
    [
      { name: 'force', type: 'boolean', summary: 'Re-embed chunks that already have one' },
      { name: 'wait', type: 'boolean', summary: 'Wait for the jobs to finish' },
    ],
    ['quilltap stores embed Notes --wait --instance Sandbox'], 'StoreEmbed'),
  serverVerb('write', 'Write a file from a local file, inline text or stdin', '<store> <path> [file | --content <text>] [--force [--write]] [--base64]',
    // `file` is not an input of `quilltap mcp` (it takes a host path); --content is.
    [MOUNT, PATH, { name: 'file', complete: 'file', mcp: false, summary: 'A local file (default: --content, else stdin)' }],
    [
      { name: 'content', type: 'string', value: 'text', summary: 'The file\'s content as text (UTF-8), instead of a file or stdin' },
      { name: 'force', type: 'boolean', summary: 'Overwrite an existing file (destructive: needs --write)' },
      { name: 'base64', type: 'boolean', summary: 'Send the bytes as base64 JSON (the file browser\'s route)' },
    ],
    ['quilltap stores write Notes today.md --instance Sandbox < draft.md', 'quilltap stores write Notes today.md draft.md --force --write --instance Sandbox', 'quilltap stores write Notes todo.md --content "Wind the chronometer." --instance Sandbox'], 'StoreWrite',
    { raises: { force: 'destructive' }, details: `Without --force an existing file is refused (exit 7, DEST_EXISTS). --force overwrites it, which is destructive. ${FORCE_GUARD}` }),
  serverVerb('delete', 'Delete a file (a missing file is not an error)', '<store> <path> [--dissociate] [--write | --dry-run]', [MOUNT, PATH],
    [{ name: 'dissociate', type: 'boolean', summary: 'Delete a file that is in use, and clear those uses first' }],
    ['quilltap stores delete Notes today.md --dry-run --instance Sandbox', 'quilltap stores delete Notes today.md --write --instance Sandbox'], 'StoreDelete',
    { effect: 'destructive', details: 'Deleting is permanent. A file that a character uses as a portrait or a chat avatar, or that is attached to a ' +
      'message, is refused (exit 7), and the error names the uses. --dissociate clears them and deletes the file. The server ' +
      `checks the uses when the delete runs; the preview does not. ${GUARD}` }),
  serverVerb('mkdir', 'Create a folder (an existing one is not an error)', '<store> <path>', [MOUNT, PATH], [],
    ['quilltap stores mkdir Notes 2026/may --instance Sandbox'], 'StoreMkdir'),
  serverVerb('move', 'Move a file (the link moves; no bytes are copied)', '<srcStore> <srcPath> <dstStore> <dstPath>',
    [MOUNT, PATH, { name: 'dstStore', complete: 'store', summary: 'Destination store' }, { name: 'dstPath', summary: 'Destination path' }], [],
    ['quilltap stores move Drafts foo.md Notes 2026/foo.md --instance Sandbox'], 'StoreFileOp'),
  serverVerb('copy', 'Copy a file; the copy is independent', '<srcStore> <srcPath> <dstStore> <dstPath> [--force [--write]]',
    [MOUNT, PATH, { name: 'dstStore', complete: 'store', summary: 'Destination store' }, { name: 'dstPath', summary: 'Destination path' }],
    [{ name: 'force', type: 'boolean', summary: 'Overwrite the destination (destructive: needs --write)' }],
    ['quilltap stores copy Notes today.md Archive 2026-05/today.md --instance Sandbox'], 'StoreFileOp',
    { raises: { force: 'destructive' }, details: `Without --force an existing destination is refused (exit 7). --force overwrites it, which is destructive. ${FORCE_GUARD}` }),
  serverVerb('link', 'Hard-link a file: one file, two paths', '<srcStore> <srcPath> <dstStore> <dstPath>',
    [MOUNT, PATH, { name: 'dstStore', complete: 'store', summary: 'Destination store' }, { name: 'dstPath', summary: 'Destination path' }], [],
    ['quilltap stores link Notes today.md Archive 2026-05/today.md --instance Sandbox'], 'StoreLink'),
  serverVerb('rmdir', 'Delete an empty folder', '<store> <path> [--write | --dry-run]', [MOUNT, PATH], [],
    ['quilltap stores rmdir Notes 2026/may --write --instance Sandbox'], 'StoreRmdir',
    { effect: 'destructive', details: `A folder that still holds anything is refused (exit 7). ${GUARD}` }),
  serverVerb('mvdir', 'Rename or move a folder', '<store> <fromPath> <toPath>',
    [MOUNT, { name: 'fromPath', summary: 'The folder' }, { name: 'toPath', summary: 'Its new path' }], [],
    ['quilltap stores mvdir Notes drafts/old drafts/archive --instance Sandbox'], 'StoreMvdir'),
  {
    name: 'stores sync',
    summary: 'Mirror a database-backed document store and a directory, both ways',
    grammar: '<store|qtap://store/> <path> [--dry-run] [--direction both|to-disk|to-store] [--prefer newer|store|disk] [--no-delete] [--no-manifest]',
    details:
      'The two sides are compared by SHA-256 first and by modification time second. Whichever side changed is ' +
      'copied to the other; when both changed since the last run, or one side edited what the other deleted, it is a ' +
      'conflict and neither side changes. --prefer store or disk settles a difference in contents; for a file deleted ' +
      'on one side, naming the side that still has it copies it back, and no preference deletes an edited file. The directory ' +
      'is created if it is missing; a store is never created. Names beginning with a dot are skipped on both sides, ' +
      'except .quilltap-sync.json, the record of the last run. A binary file\'s description travels beside it as ' +
      '<file>.description.md. The server must be running; <path> is resolved on the server (under Docker it must ' +
      'sit inside a bind mount). What is on disk but cannot be read is never taken for a deletion: it is left alone on ' +
      'both sides and counted as failed. Exit status: 0 clean, 1 an error or a failed action, 7 an unresolved conflict ' +
      '(SYNC_CONFLICT); --dry-run uses the same codes. With --json, data is the server\'s report (summary, actions, ' +
      'warnings); on a failure or a conflict the report is the error\'s details.',
    args: [
      { name: 'store', required: true, complete: 'store', summary: 'A store name or id, or a qtap://store/ URI' },
      { name: 'path', required: true, complete: 'dir', summary: 'A directory' },
    ],
    flags: [
      { name: 'dry-run', type: 'boolean', summary: 'Plan and print; change nothing on either side' },
      { name: 'direction', type: 'string', value: 'which', complete: ['both', 'to-disk', 'to-store'], summary: 'both (default), to-disk or to-store' },
      { name: 'prefer', type: 'string', value: 'which', complete: ['newer', 'store', 'disk'], summary: 'Which side wins when contents differ: newer (default; a conflict stays one), store or disk (also settle conflicts)' },
      { name: 'no-delete', type: 'boolean', summary: 'Never carry a deletion to the other side' },
      { name: 'no-manifest', type: 'boolean', summary: 'Ignore .quilltap-sync.json (first-run rules every time)' },
    ],
    effect: 'write',
    needsServer: 'always',
    // Not a tool of `quilltap mcp`: it reads and writes a host folder.
    mcp: false,
    output: 'SyncReport',
    examples: [
      'quilltap stores sync Lore ~/Documents/lore --dry-run --instance Sandbox',
      'quilltap stores sync Lore ~/Documents/lore --prefer disk --instance Sandbox',
      'quilltap stores sync qtap://Lore/ ~/Documents/lore --direction to-disk --instance Sandbox',
    ],
    handler: ['sync-command', 'sync'],
  },
];
