'use strict';

/** `quilltap db`: raw SQL, tables, counts, the REPL, and the high-level verbs. */

const TARGETS = { name: 'target', variadic: true, summary: 'main, llm-logs, mount-points or all (default all)' };

/** --database, on the raw commands; --llm-logs and --mount-points are its hidden old spellings. */
const DATABASE = { name: 'database', type: 'enum', values: ['main', 'logs', 'mounts'], value: 'main|logs|mounts', summary: 'Which database (default main; db count finds the table itself)' };
const OLD_DATABASE = [
  { name: 'llm-logs', type: 'boolean', hidden: true, summary: 'Old spelling of --database logs' },
  { name: 'mount-points', type: 'boolean', hidden: true, summary: 'Old spelling of --database mounts' },
];

module.exports = [
  {
    name: 'db',
    group: 'maintenance',
    summary: 'Query the encrypted databases',
    details:
      'The verbs below pick the right database themselves; "db sql", "db tables", "db count" and "db repl" take ' +
      '--database main|logs|mounts. Reads open the database read-only and work beside a running server. A SQL ' +
      'statement that changes something needs --write, and holds the instance lock while it runs. If a passphrase ' +
      'is needed and not given, the tool reads QUILLTAP_DB_PASSPHRASE, then asks on the terminal.',
    // The 4.16 spellings (`db "<SQL>"`, `db --tables`, `db --count T`,
    // `db --repl`, the `--lock-*` flags) are read here and turned into the
    // new commands by lib/cli/aliases.js; with none of them, this is the help.
    legacy: true,
    args: [{ name: 'sql', hidden: true, summary: 'Old spelling of "db sql <SQL>"' }],
    flags: [
      { name: 'tables', type: 'boolean', hidden: true, summary: 'Old spelling of "db tables"' },
      { name: 'count', type: 'string', value: 'table', hidden: true, summary: 'Old spelling of "db count <table>"' },
      { name: 'repl', type: 'boolean', hidden: true, summary: 'Old spelling of "db repl"' },
      { name: 'write', type: 'boolean', hidden: true, summary: 'Old place of --write' },
      { name: 'dry-run', type: 'boolean', hidden: true, summary: 'Passed to the command an old spelling maps to' },
      ...OLD_DATABASE,
      { name: 'lock-status', type: 'boolean', hidden: true, summary: 'Old spelling of "lock status"' },
      { name: 'lock-clean', type: 'boolean', hidden: true, summary: 'Old spelling of "lock clean"' },
      { name: 'lock-override', type: 'boolean', hidden: true, summary: 'Old spelling of "lock override --write"' },
    ],
    examples: [
      'quilltap db sql "SELECT count(*) FROM characters" --instance Sandbox',
      'quilltap db schema chat_messages --instance Sandbox',
    ],
  },
  {
    name: 'db sql',
    summary: 'Run one SQL statement',
    grammar: '"<SQL>" [--database main|logs|mounts] [--write | --dry-run]',
    details:
      'A statement that reads runs on a read-only connection and prints its rows (a BLOB as { blob: { bytes } } ' +
      'under --json; --blobs base64|hex adds the bytes). A statement that changes anything is destructive: ' +
      'without --write it runs inside a transaction that is rolled back, reports how many rows it would change, ' +
      'and changes nothing. On a terminal it then asks whether to apply it; elsewhere it exits 2 ' +
      '(WRITE_REQUIRED, the preview in error.details), or 0 with --dry-run. With --write it runs for real. Both ' +
      'hold the instance lock while they run, and refuse (exit 5, LOCKED) while a running server holds it. ' +
      '--read-only refuses a statement that changes anything. A statement that cannot run inside a transaction ' +
      '(VACUUM) cannot be previewed; the preview says so. A failed statement exits 1 (SQL_ERROR).',
    args: [{ name: 'sql', required: true, summary: 'One SQL statement; quote it' }],
    flags: [DATABASE, ...OLD_DATABASE],
    effect: 'destructive',
    dynamicEffect: true,
    needsServer: 'never',
    output: 'DbSql',
    examples: [
      'quilltap db sql "SELECT count(*) FROM characters" --instance Sandbox',
      'quilltap db sql "SELECT id, model FROM llm_logs LIMIT 5" --database logs --instance Sandbox',
      'quilltap db sql "UPDATE characters SET title = \'rival\' WHERE id = \'<id>\'" --dry-run --instance Sandbox',
      'quilltap db sql "UPDATE characters SET title = \'rival\' WHERE id = \'<id>\'" --write --instance Sandbox',
    ],
    aliases: [],
    handler: ['db-raw', 'sql'],
  },
  {
    name: 'db tables',
    summary: 'List the tables of one database',
    grammar: '[--database main|logs|mounts]',
    flags: [DATABASE, ...OLD_DATABASE],
    effect: 'read',
    needsServer: 'never',
    output: 'DbTables',
    examples: ['quilltap db tables --instance Sandbox', 'quilltap db tables --database logs --instance Sandbox'],
    handler: ['db-raw', 'tables'],
  },
  {
    name: 'db count',
    summary: 'The row count of a table',
    grammar: '<table> [--database main|logs|mounts]',
    details:
      'Without --database it looks for the table in the main database, then the LLM logs, then the mount index, ' +
      'as "db schema <table>" does, and counts the first that holds it. With --json, data is { table, database, count }.',
    args: [{ name: 'table', required: true, summary: 'A table name' }],
    flags: [DATABASE, ...OLD_DATABASE],
    effect: 'read',
    needsServer: 'never',
    output: 'DbCount',
    examples: ['quilltap db count chat_messages --instance Sandbox', 'quilltap db count llm_logs --instance Sandbox'],
    handler: ['db-raw', 'count'],
  },
  {
    name: 'db repl',
    summary: 'An interactive SQL prompt',
    grammar: '[--database main|logs|mounts] [--write]',
    details:
      'Dot commands: .tables, .schema <table>, .cols <table>, .find <text>; anything else is SQL. Read-only unless ' +
      '--write, which opens the database read-write and holds the instance lock until you leave (Ctrl+D); --write ' +
      'makes it destructive, so --read-only refuses it. It needs a person at the keyboard: --no-input (on whenever ' +
      'stdin is not a terminal) refuses it. No JSON form.',
    flags: [
      DATABASE,
      ...OLD_DATABASE,
      { name: 'write', type: 'boolean', summary: 'Open read-write and hold the instance lock while it runs (also --yes)' },
    ],
    effect: 'read',
    raises: { write: 'destructive' },
    needsServer: 'never',
    needsInput: true,
    json: false,
    examples: ['quilltap db repl --instance Sandbox', 'quilltap db repl --database mounts --instance Sandbox'],
    handler: ['db-raw', 'repl'],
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
    flags: [{ name: 'field', type: 'string', value: 'request|response|both', complete: ['request', 'response', 'both'], summary: 'Which part to print (default both)' }],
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
    details:
      'A memory with no tier counts as hot. It prints a one-line pointer to "quilltap memories ls", which lists ' +
      'memories with more filters and sorts.',
    flags: [
      { name: 'character', type: 'string', value: 'name|id', summary: 'The holder' },
      { name: 'about', type: 'string', value: 'name|id', summary: 'Only memories about this character' },
      { name: 'source', type: 'string', value: 'AUTO|MANUAL|CONSOLIDATED', complete: ['AUTO', 'MANUAL', 'CONSOLIDATED'], summary: 'Only this source' },
      { name: 'tier', type: 'string', value: 'hot|cold', complete: ['hot', 'cold'], summary: 'Only this recall tier' },
    ],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'DbMemories',
    examples: ['quilltap db memories --character Lorian --limit 10 --instance Sandbox'],
    handler: ['db-commands', 'memories'],
  },
  {
    name: 'db optimize',
    summary: 'VACUUM, ANALYZE and PRAGMA optimize on the databases',
    details:
      'VACUUM rewrites each database file, so this is destructive and needs --write. Without it, the command lists ' +
      'the databases it would rewrite and their sizes, changes nothing, and asks on a terminal; elsewhere it exits 2 ' +
      '(WRITE_REQUIRED), or 0 with --dry-run. With --write it takes the instance lock and refuses (exit 5, LOCKED) ' +
      'while a live instance holds it. Default: every database.',
    args: [TARGETS],
    flags: [],
    effect: 'destructive',
    needsServer: 'never',
    output: 'DbOptimize',
    grammar: '[main|llm-logs|mount-points|all ...] [--write | --dry-run]',
    examples: ['quilltap db optimize --write --instance Sandbox', 'quilltap db optimize llm-logs --dry-run --instance Sandbox'],
    handler: ['db-commands', 'optimize'],
  },
  {
    name: 'db backup',
    summary: 'A consistent snapshot of the encrypted databases',
    grammar: '[main|llm-logs|mount-points|all ...] [--out <dir>]',
    details:
      'Safe while the server runs. It writes files, so --read-only refuses it. Default destination <dataDir>/backups/<timestamp>/. Each snapshot is reopened with ' +
      'the same key and checked with PRAGMA quick_check. Exit status 1 if any snapshot failed or was skipped, the ' +
      'report then in error.details under --json.',
    args: [TARGETS],
    flags: [{ name: 'out', type: 'string', value: 'dir', complete: 'dir', summary: 'Where to write the snapshot' }],
    effect: 'write',
    needsServer: 'never',
    // Not a tool of `quilltap mcp`: each run copies every database.
    mcp: false,
    output: 'DbBackup',
    examples: ['quilltap db backup --instance Sandbox', 'quilltap db backup main --out /tmp/qtap-snap --instance Sandbox'],
    handler: ['db-commands', 'backup'],
  },
  {
    name: 'db backups',
    summary: 'Every backup in data/backups and the version that last opened it',
    grammar: '',
    details:
      'Read-only and safe beside a running instance. Lists the start-up backups and the db backup snapshots, oldest ' +
      'first. For a main-database backup it reads the version stamp (the version that made the backup, or the one ' +
      'that started just before it; written since 3.3.0) and the newest migration record (the last version that ran ' +
      'a migration, a lower bound). LLM-logs and mount-index backups share the main backup of the same start. ' +
      '"pending" counts migrations this CLI knows that the backup has not recorded. A backup still in the cloud is ' +
      'listed and not downloaded.',
    args: [],
    flags: [],
    effect: 'read',
    needsServer: 'never',
    output: 'DbBackups',
    examples: ['quilltap db backups --instance Sandbox', 'quilltap db backups --instance Sandbox --json'],
    handler: ['backups-report-command', 'backups'],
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
