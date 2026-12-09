'use strict';

/** `quilltap profiles`: connection, image and embedding profiles (spec 4.17 CLI surface, §5.8). */

module.exports = [
  {
    name: 'profiles',
    group: 'data',
    summary: 'Connection, image and embedding profiles',
    examples: ['quilltap profiles ls --instance Sandbox'],
  },
  {
    name: 'profiles ls',
    summary: 'Every profile, by kind and name',
    grammar: '[--kind chat|image|embedding]',
    details:
      'Chat (connection) profiles first, then image, then embedding profiles. hasKey says whether a profile names an ' +
      'API key; no key is read or shown. With --json, each profile is { id, kind, name, provider, modelName, ' +
      'isDefault, hasKey }.',
    flags: [{ name: 'kind', type: 'enum', values: ['chat', 'image', 'embedding'], value: 'chat|image|embedding', summary: 'Only this kind' }],
    effect: 'read',
    needsServer: 'never',
    list: true,
    output: 'ProfileList',
    examples: ['quilltap profiles ls --instance Sandbox', 'quilltap profiles ls --kind embedding --json --instance Sandbox'],
    handler: ['profiles-commands', 'ls'],
  },
  {
    // A follow-up (§5.8): kept out of help until the server's connection
    // probe is settled, and refused with NOT_AVAILABLE when run.
    name: 'profiles test',
    hidden: true,
    summary: "Check a profile's connection (not available yet)",
    grammar: '<name>',
    args: [{ name: 'profile', required: true, summary: 'A profile name or id' }],
    effect: 'read',
    needsServer: 'always',
    output: 'NotAvailable',
    examples: ['quilltap profiles test "Brass Engine" --instance Sandbox'],
    handler: ['profiles-commands', 'test'],
  },
];
