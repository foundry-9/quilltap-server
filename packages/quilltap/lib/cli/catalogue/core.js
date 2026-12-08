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
    name: 'help',
    group: 'developer',
    summary: 'Help for a command',
    grammar: '[command ...]',
    details: '"quilltap help db schema", "quilltap db schema --help" and "quilltap db schema -h" print the same text.',
    args: [{ name: 'command', variadic: true, summary: 'The command words' }],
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
];
