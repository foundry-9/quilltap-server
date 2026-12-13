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
    summary: 'Characters, their vaults and the archive shelf',
    details:
      'ls, show, status and archives read the database and work with the server down. archive and rehydrate run inside the ' +
      'running server (it holds the export pipeline and the passphrase) and need --write; without it they say what ' +
      'would happen and change nothing. export writes a .qtap file.',
    examples: ['quilltap characters ls --instance Sandbox', 'quilltap characters show Lorian --instance Sandbox'],
  },
  {
    name: 'characters ls',
    summary: 'List characters by name',
    grammar: '[query] [--archived]',
    details:
      'query matches part of a name or of an alias, in any case. Archived characters are left out unless --archived. ' +
      'With --json, each character is { id, name, aliases, controlledBy, archived }.',
    args: [{ name: 'query', summary: 'Part of a name or alias' }],
    flags: [{ name: 'archived', type: 'boolean', summary: 'Include archived characters' }],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'CharacterList',
    examples: ['quilltap characters ls --instance Sandbox', 'quilltap characters ls lor --json --instance Sandbox'],
    handler: ['characters-commands', 'ls'],
  },
  {
    name: 'characters show',
    summary: 'One character: aliases, pronouns, profile, vault, chats and memories',
    grammar: '<name|id> [--vault]',
    details:
      'The name matches as "characters ls" does; more than one match exits 4 with the candidates. With --json, data ' +
      'is { id, name, aliases, pronouns, controlledBy, archived, defaultConnectionProfile, vault: { storeId, ' +
      'storeName }, chats: { count, lastAt }, memories: { count } }. --vault prints only the vault\'s store name, ' +
      'for "quilltap stores" (data { storeId, storeName }); a character with no vault exits 3.',
    args: [{ name: 'character', required: true, summary: 'A name, alias or id' }],
    flags: [{ name: 'vault', type: 'boolean', summary: "Print only the name of the character's vault store" }],
    effect: 'read',
    needsServer: 'never',
    output: 'CharacterShow',
    examples: [
      'quilltap characters show Lorian --instance Sandbox',
      'quilltap characters show Lorian --vault --instance Sandbox',
    ],
    handler: ['characters-commands', 'show'],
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
    details: 'Bundles are read from their bundle.json records under files/. Loose bundles are listed too, and an archived ' +
      'character whose bundle has no record is flagged. Read-only.',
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
    flags: [{ name: 'out', type: 'string', value: 'path', complete: 'file', summary: 'Where to write (default <name>.qtap)' }],
    effect: 'write',
    needsServer: 'optional',
    // Not a tool of `quilltap mcp`: it writes a host file (default <name>.qtap).
    mcp: false,
    output: 'DbCharacterExport',
    examples: ['quilltap characters export Lorian --out lorian.qtap --instance Sandbox'],
    aliases: [{ spelling: 'db characters export' }],
    handler: ['db-commands', 'charactersExport'],
  },
];
