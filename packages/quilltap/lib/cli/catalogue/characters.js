'use strict';

/**
 * `quilltap characters`: vault readiness and the archive shelf (was
 * `db characters …`; those spellings are hidden aliases until 4.19.0).
 */

const STATUS_FLAGS = [
  { name: 'id', type: 'string', value: 'name|id', summary: 'Only this character' },
  { name: 'diverged', type: 'boolean', summary: 'Only characters whose database columns and vault differ' },
  { name: 'blocked', type: 'boolean', summary: 'Only characters that cannot read from their vault' },
];

module.exports = [
  {
    name: 'characters',
    group: 'data',
    summary: 'Character vaults and the archive shelf',
    details:
      'status and archives read the database and work with the server down. archive and rehydrate run inside the ' +
      'running server (it holds the export pipeline and the passphrase) and need --write; without it they say what ' +
      'would happen and change nothing. export writes a .qtap file.',
    examples: ['quilltap characters status --instance Sandbox', 'quilltap characters archives --instance Sandbox'],
  },
  {
    name: 'characters status',
    summary: 'Per-character vault readiness report',
    grammar: '[--id <name|id>] [--diverged] [--blocked]',
    details:
      'For each character: the vault flag, whether the vault is present, its single-file count, the Prompts/ and ' +
      'Scenarios/ folder counts, and any difference between the database columns and the vault. Every character ' +
      'is scanned and counted in the summary; --limit, --offset and --all page the characters listed, after ' +
      '--diverged and --blocked.',
    flags: STATUS_FLAGS,
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'DbCharacterStatus',
    examples: ['quilltap characters status --diverged --instance Sandbox', 'quilltap characters status --id Lorian --json --instance Sandbox'],
    aliases: [{ spelling: 'db characters' }, { spelling: 'db characters status' }],
    handler: ['db-commands', 'charactersStatus'],
  },
  {
    name: 'characters archives',
    summary: 'Archived characters and the archive bundles on the shelf',
    grammar: '',
    details: 'Loose bundles are listed too. Read-only.',
    flags: [],
    effect: 'read',
    needsServer: 'never',
    output: 'DbCharacterArchives',
    examples: ['quilltap characters archives --instance Sandbox'],
    aliases: [{ spelling: 'db characters archives' }],
    handler: ['db-commands', 'charactersArchives'],
  },
  {
    name: 'characters archive',
    summary: 'Archive a character through the running server',
    grammar: '<name|id> [--write | --dry-run]',
    details:
      'The running server holds the export pipeline and the passphrase. Without --write the command finds the ' +
      'character, says what would happen and changes nothing: on a terminal it asks whether to go ahead; ' +
      'elsewhere it exits 2 (WRITE_REQUIRED), or 0 with --dry-run. With --json, data is the server\'s answer.',
    args: [{ name: 'character', required: true, summary: 'A name or id' }],
    flags: [],
    effect: 'write',
    writeGuard: true,
    needsServer: 'always',
    output: 'DbServerAnswer',
    examples: ['quilltap characters archive Lorian --dry-run --instance Sandbox', 'quilltap characters archive Lorian --write --instance Sandbox'],
    aliases: [{ spelling: 'db characters archive' }],
    handler: ['db-commands', 'charactersArchive'],
  },
  {
    name: 'characters rehydrate',
    summary: 'Wake an archived character through the running server',
    grammar: '<name|id> [--write | --dry-run]',
    details:
      'Without --write the command finds the character, says what would happen and changes nothing: on a terminal ' +
      'it asks whether to go ahead; elsewhere it exits 2 (WRITE_REQUIRED), or 0 with --dry-run. With --json, data ' +
      'is the server\'s answer.',
    args: [{ name: 'character', required: true, summary: 'A name or id' }],
    flags: [],
    effect: 'write',
    writeGuard: true,
    needsServer: 'always',
    output: 'DbServerAnswer',
    examples: ['quilltap characters rehydrate Lorian --write --instance Sandbox'],
    aliases: [{ spelling: 'db characters rehydrate' }],
    handler: ['db-commands', 'charactersRehydrate'],
  },
  {
    name: 'characters export',
    summary: 'Write a plaintext .qtap for a character',
    grammar: '<name|id> [--out <path>]',
    details:
      "An archived character's bundle is decrypted offline (asking for the passphrase on a protected instance); this " +
      'is the only way to reach its packed-away mail, photos and summaries without rehydrating it. A live character ' +
      "is exported by the running server's export pipeline. It writes a file, so --read-only refuses it.",
    args: [{ name: 'character', required: true, summary: 'A name or id' }],
    flags: [{ name: 'out', type: 'string', value: 'path', summary: 'Where to write (default <name>.qtap)' }],
    effect: 'write',
    needsServer: 'optional',
    output: 'DbCharacterExport',
    examples: ['quilltap characters export Lorian --out lorian.qtap --instance Sandbox'],
    aliases: [{ spelling: 'db characters export' }],
    handler: ['db-commands', 'charactersExport'],
  },
];
