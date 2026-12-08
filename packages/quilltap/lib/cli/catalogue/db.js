'use strict';

/** `quilltap db`: raw SQL, the lock commands, and the high-level verbs. */

const TARGETS = { name: 'target', variadic: true, summary: 'main, llm-logs, mount-points or all (default all)' };

module.exports = [
  {
    name: 'db',
    group: 'maintenance',
    summary: 'Query the encrypted databases',
    grammar: '[sql] [--write] [--llm-logs | --mount-points]',
    details:
      'Raw SQL runs against the main database unless --llm-logs or --mount-points picks another. ' +
      'The database opens read-only; --write opens it read-write and holds the instance lock while it runs, ' +
      'and refuses while a running server or another instance holds it. With no SQL and no flag, prints this help. ' +
      'The verbs below pick the right database themselves. If a passphrase is needed and not given, the tool reads ' +
      'QUILLTAP_DB_PASSPHRASE, then asks on the terminal. With --json, a query\'s data is its rows (a BLOB as ' +
      '{ blob: { bytes } }; --blobs base64|hex adds the bytes), --tables the table names, --count { table, count }, ' +
      'a statement that changes rows { changes, lastInsertRowid }, and --lock-status the lock\'s assessment. ' +
      '--repl has no JSON form. A failed statement exits 1 (SQL_ERROR); a held lock exits 5 (LOCKED).',
    args: [{ name: 'sql', summary: 'One SQL statement; quote it' }],
    flags: [
      { name: 'tables', type: 'boolean', summary: 'List the tables of the database' },
      { name: 'count', type: 'string', value: 'table', summary: 'Print the row count of a table' },
      { name: 'repl', type: 'boolean', summary: 'Interactive SQL prompt (.tables, .schema, .cols, .find); read-only unless --write' },
      { name: 'write', type: 'boolean', summary: 'Open read-write and hold the instance lock while it runs' },
      { name: 'llm-logs', type: 'boolean', summary: 'Use the LLM logs database' },
      { name: 'mount-points', type: 'boolean', summary: 'Use the document mount-index database' },
      { name: 'lock-status', type: 'boolean', summary: 'Show the instance lock' },
      { name: 'lock-clean', type: 'boolean', summary: 'Remove a stale or damaged lock (never a held one)' },
      { name: 'lock-override', type: 'boolean', summary: 'Remove the lock even if it is still held (warns first)' },
    ],
    effect: 'destructive',
    needsServer: 'never',
    output: 'DbRaw',
    examples: [
      'quilltap db "SELECT count(*) FROM characters" --instance Sandbox',
      'quilltap db --tables --instance Sandbox',
      'quilltap db --count chat_messages --instance Sandbox',
      'quilltap db --repl --instance Sandbox',
      'quilltap db --write "UPDATE characters SET title = \'rival\' WHERE id = \'<id>\'" --instance Sandbox',
      'quilltap db --lock-status --instance Sandbox',
    ],
    handler: ['db-raw', 'raw'],
  },
  {
    name: 'db schema',
    summary: 'List the tables, or show one table',
    grammar: '[table] [--grep <text>]',
    details:
      'With no table, lists the tables of each database. With a table, looks in the main database, then the LLM logs, ' +
      'then the mount index, and prints the columns, foreign keys and indexes of the first that holds it. ' +
      '--grep finds tables and columns whose name contains the text.',
    args: [{ name: 'table', summary: 'A table name' }],
    flags: [{ name: 'grep', type: 'string', value: 'text', summary: 'Tables and columns whose name contains this' }],
    effect: 'read',
    needsServer: 'never',
    output: 'DbSchema',
    examples: ['quilltap db schema --instance Sandbox', 'quilltap db schema chat_messages --instance Sandbox'],
    handler: ['db-commands', 'schema'],
  },
  {
    name: 'db find',
    summary: 'List, or look up by name or id, characters, chats or projects',
    grammar: '<character|chat|project> [query]',
    details: 'Character names match aliases too.',
    args: [{ name: 'kind', summary: 'character, chat or project' }, { name: 'query', variadic: true, summary: 'A name, title or id' }],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'DbFindRows',
    examples: ['quilltap db find character Lorian --instance Sandbox'],
    handler: ['db-commands', 'find'],
  },
  {
    name: 'db chats',
    summary: 'List chats, newest first',
    grammar: '[--character <name|id> | --project <name|id>]',
    details: 'All chats, the chats a character takes part in, or the chats in a project.',
    flags: [
      { name: 'character', type: 'string', value: 'name|id', summary: 'Chats this character takes part in' },
      { name: 'project', type: 'string', value: 'name|id', summary: 'Chats in this project' },
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'DbChatRows',
    examples: ['quilltap db chats --character Lorian --instance Sandbox'],
    handler: ['db-commands', 'chats'],
  },
  {
    name: 'db messages',
    summary: 'The most recent messages of a chat, oldest first',
    grammar: '--chat <id|title> [--last N] [--from <participantId>] [--type <type>]',
    details:
      'Default --last 20. The table cuts each message at 120 characters; the global --full prints them whole. ' +
      'With --json, data is { chat, total, returned, messages }, every message whole.',
    flags: [
      { name: 'chat', type: 'string', value: 'id|title', summary: 'The chat' },
      { name: 'last', type: 'string', value: 'n', summary: 'How many messages (default 20)' },
      { name: 'from', type: 'string', value: 'participantId', summary: 'Only messages from this participant' },
      { name: 'type', type: 'string', value: 'type', summary: 'Only messages of this type' },
    ],
    effect: 'read',
    needsServer: 'never',
    output: 'DbMessages',
    examples: ['quilltap db messages --chat "Sunday Coffee" --last 50 --full --instance Sandbox'],
    handler: ['db-commands', 'messages'],
  },
  {
    name: 'db logs',
    summary: 'LLM request logs for a chat, a message or a character, or the most recent ones',
    grammar: '(--chat <id|title> | --message <id> | --character <name|id> | --tail N)',
    details:
      'Newest first. --tail N is the most recent N logs of any kind: N is its limit, and --limit and --all do not ' +
      'apply to it (--offset does).',
    flags: [
      { name: 'chat', type: 'string', value: 'id|title', summary: 'Logs for this chat' },
      { name: 'message', type: 'string', value: 'id', summary: 'Logs for this message' },
      { name: 'character', type: 'string', value: 'name|id', summary: 'Logs for this character' },
      { name: 'tail', type: 'string', value: 'n', summary: 'The most recent N logs' },
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'DbLogRows',
    examples: ['quilltap db logs --chat "Sunday Coffee" --instance Sandbox', 'quilltap db logs --tail 5 --instance Sandbox'],
    handler: ['db-commands', 'logs'],
  },
  {
    name: 'db message',
    summary: 'One chat message in full',
    grammar: '<id> [--rendered]',
    args: [{ name: 'id', required: true, summary: 'The message id' }],
    flags: [{ name: 'rendered', type: 'boolean', summary: 'Also print its rendered HTML' }],
    effect: 'read',
    needsServer: 'never',
    output: 'DbMessage',
    examples: ['quilltap db message <message-id> --instance Sandbox'],
    handler: ['db-commands', 'message'],
  },
  {
    name: 'db log',
    summary: "One LLM log's request and response in full",
    grammar: '<id> [--field request|response|both]',
    args: [{ name: 'id', required: true, summary: 'The log id' }],
    flags: [{ name: 'field', type: 'string', value: 'request|response|both', summary: 'Which part to print (default both)' }],
    effect: 'read',
    needsServer: 'never',
    output: 'DbLog',
    examples: ['quilltap db log <log-id> --instance Sandbox'],
    handler: ['db-commands', 'log'],
  },
  {
    name: 'db memories',
    summary: 'Memories held by a character, newest first',
    grammar: '--character <name|id> [--about <name|id>] [--source AUTO|MANUAL|CONSOLIDATED] [--tier hot|cold]',
    details: 'A memory with no tier counts as hot. "quilltap memories" has fuller tools.',
    flags: [
      { name: 'character', type: 'string', value: 'name|id', summary: 'The holder' },
      { name: 'about', type: 'string', value: 'name|id', summary: 'Only memories about this character' },
      { name: 'source', type: 'string', value: 'AUTO|MANUAL|CONSOLIDATED', summary: 'Only this source' },
      { name: 'tier', type: 'string', value: 'hot|cold', summary: 'Only this recall tier' },
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'DbMemories',
    examples: ['quilltap db memories --character Lorian --limit 10 --instance Sandbox'],
    handler: ['db-commands', 'memories'],
  },
  {
    name: 'db characters',
    summary: 'Character vault readiness, and the archive verbs',
    grammar: '[status] [--id <name|id>] [--diverged] [--blocked]',
    details: 'With no verb, runs "db characters status".',
    flags: [
      { name: 'id', type: 'string', value: 'name|id', summary: 'Only this character' },
      { name: 'diverged', type: 'boolean', summary: 'Only characters whose database columns and vault differ' },
      { name: 'blocked', type: 'boolean', summary: 'Only characters that cannot read from their vault' },
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'DbCharacterStatus',
    examples: ['quilltap db characters --diverged --instance Sandbox'],
    handler: ['db-commands', 'charactersStatus'],
  },
  {
    name: 'db characters status',
    summary: 'Per-character vault readiness report',
    grammar: '[--id <name|id>] [--diverged] [--blocked]',
    details:
      'For each character: the vault flag, whether the vault is present, its single-file count, the Prompts/ and ' +
      'Scenarios/ folder counts, and any difference between the database columns and the vault. Every character ' +
      'is scanned and counted in the summary; --limit, --offset and --all page the characters listed, after ' +
      '--diverged and --blocked.',
    flags: [
      { name: 'id', type: 'string', value: 'name|id', summary: 'Only this character' },
      { name: 'diverged', type: 'boolean', summary: 'Only characters whose database columns and vault differ' },
      { name: 'blocked', type: 'boolean', summary: 'Only characters that cannot read from their vault' },
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'DbCharacterStatus',
    examples: ['quilltap db characters status --id Lorian --json --instance Sandbox'],
    handler: ['db-commands', 'charactersStatus'],
  },
  {
    name: 'db characters archives',
    summary: 'Archived characters and the archive bundles on the shelf',
    grammar: '',
    details: 'Loose bundles are listed too. Read-only.',
    flags: [],
    effect: 'read',
    needsServer: 'never',
    output: 'DbCharacterArchives',
    examples: ['quilltap db characters archives --instance Sandbox'],
    handler: ['db-commands', 'charactersArchives'],
  },
  {
    name: 'db characters archive',
    summary: 'Archive a character through the running server',
    grammar: '<name|id> --write',
    details:
      'The running server holds the export pipeline and the passphrase. Without --write, nothing is changed ' +
      '(exit 2, WRITE_REQUIRED). With --json, data is the server\'s answer.',
    args: [{ name: 'character', required: true, summary: 'A name or id' }],
    flags: [{ name: 'write', type: 'boolean', summary: 'Archive it (without this, nothing changes)' }],
    effect: 'write',
    needsServer: 'always',
    output: 'DbServerAnswer',
    examples: ['quilltap db characters archive Lorian --write --instance Sandbox'],
    handler: ['db-commands', 'charactersArchive'],
  },
  {
    name: 'db characters rehydrate',
    summary: 'Wake an archived character through the running server',
    grammar: '<name|id> --write',
    details: 'Without --write, nothing is changed (exit 2, WRITE_REQUIRED). With --json, data is the server\'s answer.',
    args: [{ name: 'character', required: true, summary: 'A name or id' }],
    flags: [{ name: 'write', type: 'boolean', summary: 'Rehydrate it (without this, nothing changes)' }],
    effect: 'write',
    needsServer: 'always',
    output: 'DbServerAnswer',
    examples: ['quilltap db characters rehydrate Lorian --write --instance Sandbox'],
    handler: ['db-commands', 'charactersRehydrate'],
  },
  {
    name: 'db characters export',
    summary: 'Write a plaintext .qtap for a character',
    grammar: '<name|id> [--out <path>]',
    details:
      "An archived character's bundle is decrypted offline (asking for the passphrase on a protected instance); this " +
      'is the only way to reach its packed-away mail, photos and summaries without rehydrating it. A live character ' +
      "is exported by the running server's export pipeline.",
    args: [{ name: 'character', required: true, summary: 'A name or id' }],
    flags: [{ name: 'out', type: 'string', value: 'path', summary: 'Where to write (default <name>.qtap)' }],
    effect: 'write',
    needsServer: 'optional',
    output: 'DbCharacterExport',
    examples: ['quilltap db characters export Lorian --out lorian.qtap --instance Sandbox'],
    handler: ['db-commands', 'charactersExport'],
  },
  {
    name: 'db optimize',
    summary: 'VACUUM, ANALYZE and PRAGMA optimize on the databases',
    grammar: '[main|llm-logs|mount-points|all ...]',
    details: 'Takes the instance lock and refuses (exit 5, LOCKED) while a live instance holds it. Default: every database.',
    args: [TARGETS],
    flags: [],
    effect: 'destructive',
    needsServer: 'never',
    output: 'DbOptimize',
    examples: ['quilltap db optimize --instance Sandbox', 'quilltap db optimize llm-logs --instance Sandbox'],
    handler: ['db-commands', 'optimize'],
  },
  {
    name: 'db backup',
    summary: 'A consistent snapshot of the encrypted databases',
    grammar: '[main|llm-logs|mount-points|all ...] [--out <dir>]',
    details:
      'Safe while the server runs. Default destination <dataDir>/backups/<timestamp>/. Each snapshot is reopened with ' +
      'the same key and checked with PRAGMA quick_check. Exit status 1 if any snapshot failed or was skipped, the ' +
      'report then in error.details under --json.',
    args: [TARGETS],
    flags: [{ name: 'out', type: 'string', value: 'dir', summary: 'Where to write the snapshot' }],
    effect: 'write',
    needsServer: 'never',
    output: 'DbBackup',
    examples: ['quilltap db backup --instance Sandbox', 'quilltap db backup main --out /tmp/qtap-snap --instance Sandbox'],
    handler: ['db-commands', 'backup'],
  },
  {
    name: 'db integrity',
    summary: 'PRAGMA integrity_check on the encrypted databases',
    grammar: '[main|llm-logs|mount-points|all ...]',
    details:
      'Read-only and safe beside a running instance. Every page read is decrypted and its Poly1305 tag checked, so a ' +
      'tampered page counts as an issue. Exit status: 0 ok, 8 issues found (PROBLEMS_FOUND), 1 a database could not ' +
      'be opened (DB_OPEN_FAILED); under --json the report is then error.details.',
    args: [TARGETS],
    flags: [],
    effect: 'read',
    needsServer: 'never',
    output: 'DbIntegrity',
    examples: ['quilltap db integrity --instance Sandbox'],
    handler: ['db-commands', 'integrity'],
  },
];
