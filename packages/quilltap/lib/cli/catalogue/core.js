'use strict';

/** The server launcher and the commands about the CLI itself. */

module.exports = [
  {
    name: 'start',
    group: 'everyday',
    summary: 'Start the Quilltap server (bare "quilltap" does the same)',
    grammar: '[-p N] [--host <address>] [-o] [--update]',
    details:
      'Downloads this version\'s server files on first run and starts the server. -p/--port sets the port to listen ' +
      'on (default 3000). Which instance: --instance or --data-dir, else QUILLTAP_DATA_DIR, else the platform ' +
      'default. Starting the server never uses the registered default instance.',
    flags: [
      { name: 'host', type: 'string', value: 'address', summary: 'Address to bind (default 127.0.0.1; 0.0.0.0 for every interface; there is no login, so only on a trusted network)' },
      { name: 'open', short: 'o', type: 'boolean', summary: 'Open the browser once the server starts' },
      { name: 'update', type: 'boolean', summary: 'Download the application files again' },
    ],
    effect: 'write',
    needsServer: 'never',
    instance: 'no-registered-default',
    nativeDriver: false,
    json: false,
    examples: [
      'quilltap',
      'quilltap start -p 8080',
      'quilltap start --instance Sandbox -o',
      'quilltap start --data-dir /mnt/data/quilltap',
      'quilltap start --update',
    ],
    handler: ['start-command', 'start'],
  },
  {
    name: 'status',
    group: 'everyday',
    summary: 'Which instance, its lock, and whether its server is running',
    details:
      'Says which instance this command line addresses and how it was chosen, what its lock records, and whether ' +
      'a server answers for it. The server is found as every server-backed command finds it: --server-url (or ' +
      'QUILLTAP_URL), else --port, else the port in the instance\'s lock when a live server holds it. No port is ' +
      'guessed. A server that answers is asked its status and checked against the lock (identity: confirmed, ' +
      'unsupported for a server too old to say, unchecked, wrong-instance, or locked while it waits for its ' +
      'passphrase). Exits 0 whatever it finds. With --json, data is { instance, lock, server, cli }; server is null ' +
      'when none was found.',
    effect: 'read',
    needsServer: 'optional',
    nativeDriver: false,
    output: 'InstanceStatus',
    examples: [
      'quilltap status --instance Sandbox',
      'quilltap status --json --instance Novel',
      'quilltap status --port 3005 --instance Sandbox',
    ],
    handler: ['status-commands', 'status'],
  },
  {
    name: 'doctor',
    group: 'everyday',
    summary: 'Check the CLI, the instance and its server, and say what is wrong',
    details:
      'Runs each check and prints ok, info, warn, FAIL or skip with a hint: node (the Node version), instance (it ' +
      'resolves and its data directory exists), native-driver (the SQLite driver loads), key (the .dbkey file ' +
      'opens), databases (each of the three opens read-only and answers a query), lock (stale and suspect locks ' +
      'warn, an unreadable one fails), server (when one runs: it answers and holds this instance), versions (the ' +
      'CLI against the newest Quilltap that opened the instance, and against the running server), migrations ' +
      '(any not recorded as applied is info: some may have been checked at a start and had nothing to do), cloud-files (macOS: a database file evicted to the cloud fails) and disk (under ' +
      '1 GiB free warns). Changes nothing. Exits 0 with warnings; any failed check exits 8 (PROBLEMS_FOUND), and ' +
      'with --json the report is then error.details.',
    effect: 'read',
    needsServer: 'optional',
    nativeDriver: false,
    output: 'DoctorReport',
    examples: [
      'quilltap doctor --instance Sandbox',
      'quilltap doctor --json --instance Novel',
    ],
    handler: ['status-commands', 'doctor'],
  },
  {
    name: 'help',
    group: 'developer',
    summary: 'Help for a command',
    grammar: '[command ...]',
    details: '"quilltap help db schema", "quilltap db schema --help" and "quilltap db schema -h" print the same text.',
    args: [{ name: 'command', variadic: true, complete: 'command', summary: 'The command words' }],
    flags: [],
    effect: 'read',
    needsServer: 'never',
    instance: 'none',
    nativeDriver: false,
    examples: ['quilltap help', 'quilltap help docs ls'],
    output: 'HelpText',
    handler: ['cli/help', 'help'],
  },
  {
    name: 'commands',
    group: 'developer',
    summary: 'List every command, or describe them all as JSON',
    grammar: '[--json]',
    details: 'With --json, data is { version, globalFlags, exitCodes, commands }: every command with its arguments, flags and examples, and the exit-code table.',
    effect: 'read',
    needsServer: 'never',
    instance: 'none',
    nativeDriver: false,
    examples: ['quilltap commands', 'quilltap commands --json'],
    output: 'Catalogue',
    handler: ['cli/help', 'commands'],
  },
  {
    name: 'mcp',
    group: 'developer',
    summary: 'Serve one instance\'s commands to an MCP client (an AI assistant) over stdio',
    grammar: '--instance <name> [--allow-writes]',
    details:
      'Runs a Model Context Protocol server on stdin and stdout for the instance named by --instance or --data-dir ' +
      '(it will not start without one; the default instance is never used). Each read command becomes a tool ' +
      '(chats_grep, characters_show, …) whose result is the --json envelope. Read-only unless --allow-writes, which ' +
      'adds the commands that change the instance\'s own data (its stores, memories and characters). A tool never ' +
      'takes a file or folder path, never changes the instance registry, themes or plugins, and never fetches from ' +
      'the internet. No destructive command is served, and a write that needs --write on a command line needs ' +
      'write: true. Some tools ask the running server to do work that may call the instance\'s embedding or LLM ' +
      'provider (semantic search, stores embed and reindex). It never asks a ' +
      'question: an instance with a passphrase needs --passphrase-file or QUILLTAP_DB_PASSPHRASE. Serves until stdin ' +
      'closes. A client starts it; see "MCP" in the README.',
    flags: [
      { name: 'allow-writes', type: 'boolean', summary: 'Also serve the commands that write (never those that remove or overwrite data)' },
    ],
    effect: 'read',
    needsServer: 'never',
    instance: 'explicit-only',
    json: false,
    examples: [
      'quilltap mcp --instance Sandbox',
      'quilltap mcp --instance Novel --allow-writes',
      'quilltap mcp --data-dir /srv/quilltap/sandbox',
    ],
    handler: ['cli/mcp-server', 'mcp'],
  },
];
