'use strict';

/** `quilltap instances`: the registry of named instances. */

module.exports = [
  {
    name: 'instances',
    group: 'everyday',
    summary: 'Register and inspect named instances',
    details:
      'An instance is a folder holding data/, files/ and logs/. Registered instances are kept in instances.json: ' +
      '~/Library/Application Support/Quilltap/ on macOS, ~/.quilltap/ on Linux, %APPDATA%\\Quilltap\\ on Windows. ' +
      'The file is created with mode 0600 and refused if group or other permissions are set. With no verb, lists ' +
      'the instances. When no --instance or --data-dir is given, commands use QUILLTAP_DATA_DIR (a leading ~ is your ' +
      'home folder; ignored inside the Docker image), then the registered default, then the platform default. A ' +
      'registered default that cannot be used prints one warning line and is skipped. Starting the server never ' +
      'uses the registered default.',
    flags: [],
    effect: 'read',
    needsServer: 'never',
    instance: 'none',
    examples: ['quilltap instances'],
    handler: ['instances-commands', 'list'],
  },
  {
    name: 'instances list',
    aliases: ['ls'],
    summary: 'List the registered instances (* marks the default)',
    grammar: '[--json]',
    flags: [
      { name: 'json', type: 'boolean', summary: 'Print JSON' },
      { name: 'names-only', type: 'boolean', hidden: true, summary: 'Print only the names (for shell completion)' },
    ],
    effect: 'read',
    needsServer: 'never',
    instance: 'none',
    examples: ['quilltap instances list --json'],
    handler: ['instances-commands', 'list'],
  },
  {
    name: 'instances show',
    summary: 'One instance (whether a passphrase is stored, not the passphrase)',
    grammar: '<name>',
    args: [{ name: 'name', required: true, summary: 'A registered name' }],
    flags: [],
    effect: 'read',
    needsServer: 'never',
    instance: 'none',
    examples: ['quilltap instances show Sandbox'],
    handler: ['instances-commands', 'show'],
  },
  {
    name: 'instances path',
    aliases: ['where'],
    summary: 'Print the path to instances.json',
    flags: [],
    effect: 'read',
    needsServer: 'never',
    instance: 'none',
    examples: ['quilltap instances path'],
    handler: ['instances-commands', 'path'],
  },
  {
    name: 'instances add',
    aliases: ['create'],
    summary: 'Register an instance (asks for what is missing)',
    grammar: '[name] [path]',
    details: 'Asks for a missing name or path, whether to save a path that does not exist, and whether to record a passphrase.',
    args: [{ name: 'name', summary: 'A name for it' }, { name: 'path', summary: 'The instance folder (holding data/, files/, logs/)' }],
    flags: [],
    effect: 'write',
    needsServer: 'never',
    instance: 'none',
    interactive: true,
    examples: ['quilltap instances add Sandbox ~/Quilltap/Sandbox', 'quilltap instances add Novel ~/Quilltap/Novel'],
    handler: ['instances-commands', 'add'],
  },
  {
    name: 'instances remove',
    aliases: ['rm', 'delete'],
    summary: 'Forget an instance (its files are left alone)',
    grammar: '<name>',
    args: [{ name: 'name', required: true, summary: 'A registered name' }],
    flags: [],
    effect: 'write',
    needsServer: 'never',
    instance: 'none',
    examples: ['quilltap instances remove Novel'],
    handler: ['instances-commands', 'remove'],
  },
  {
    name: 'instances set-passphrase',
    aliases: ['passphrase'],
    summary: 'Change or clear the stored passphrase',
    grammar: '<name>',
    args: [{ name: 'name', required: true, summary: 'A registered name' }],
    flags: [],
    effect: 'write',
    needsServer: 'never',
    instance: 'none',
    interactive: true,
    examples: ['quilltap instances set-passphrase Sandbox'],
    handler: ['instances-commands', 'setPassphrase'],
  },
  {
    name: 'instances default',
    summary: 'Show, set or clear the default instance',
    grammar: '[name] [--clear] [--json]',
    args: [{ name: 'name', summary: 'A registered name' }],
    flags: [
      { name: 'clear', type: 'boolean', summary: 'Clear the default' },
      { name: 'json', type: 'boolean', summary: 'Print the current default as JSON' },
    ],
    effect: 'write',
    needsServer: 'never',
    instance: 'none',
    examples: ['quilltap instances default', 'quilltap instances default Sandbox', 'quilltap instances default --clear'],
    handler: ['instances-commands', 'default'],
  },
  {
    name: 'instances rename',
    summary: 'Rename an instance (keeps its passphrase)',
    grammar: '<old> <new>',
    args: [{ name: 'old', required: true, summary: 'The current name' }, { name: 'new', required: true, summary: 'The new name' }],
    flags: [],
    effect: 'write',
    needsServer: 'never',
    instance: 'none',
    examples: ['quilltap instances rename Sandbox Scratch'],
    handler: ['instances-commands', 'rename'],
  },
  {
    name: 'instances restore-key',
    aliases: ['rebuild-key'],
    summary: 'Rebuild a lost or locked .dbkey from the pepper',
    grammar: '<name> | --data-dir <instance-root> [--passphrase <pass> | --no-passphrase] [--force] [--yes]',
    details:
      'The .dbkey file only wraps the pepper, which is the database key, so an operator who still has the pepper ' +
      'can rebuild a lost file or one whose passphrase is forgotten. The pepper is read from ENCRYPTION_MASTER_PEPPER ' +
      'or asked for, never passed as a flag. It is proved against the encrypted databases before anything is ' +
      'written, and the command refuses while the instance lock is held, so run it with the server down. ' +
      '--passphrase (global) sets the new passphrase. Only an instance named on the line is used: never ' +
      'QUILLTAP_DATA_DIR or the default.',
    args: [{ name: 'name', summary: 'A registered name' }],
    flags: [
      { name: 'no-passphrase', type: 'boolean', summary: 'Write the file with no passphrase; do not ask' },
      { name: 'force', type: 'boolean', summary: 'Write even with no encrypted database to prove the pepper against' },
      { name: 'yes', short: 'y', type: 'boolean', summary: 'Answer yes to the confirmations' },
    ],
    effect: 'destructive',
    needsServer: 'never',
    instance: 'explicit-only',
    interactive: true,
    examples: ['quilltap instances restore-key Sandbox', 'quilltap instances restore-key Sandbox --no-passphrase --yes'],
    handler: ['instances-commands', 'restoreKey'],
  },
];
