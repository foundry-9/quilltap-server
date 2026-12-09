'use strict';

/** `quilltap settings`: the instance's settings (spec 4.17 CLI surface, §5.8). */

module.exports = [
  {
    name: 'settings',
    group: 'data',
    summary: "The instance's settings",
    examples: ['quilltap settings get --instance Sandbox'],
  },
  {
    name: 'settings get',
    summary: 'Every setting, or one by key',
    grammar: '[key]',
    details:
      'Reads the instance settings and the instance\'s chat settings, and lists them as { key, value, source }; a ' +
      'JSON value is shown as JSON. When both hold the same key, the instance setting is shown and a ' +
      'SETTING_SHADOWED warning says so. With a key, prints only its value (data is that one { key, value, source }); ' +
      'an unknown key exits 3.',
    args: [{ name: 'key', summary: 'One setting' }],
    effect: 'read',
    needsServer: 'never',
    output: 'SettingsGet',
    examples: ['quilltap settings get --instance Sandbox', 'quilltap settings get dataRetention --json --instance Sandbox'],
    handler: ['settings-commands', 'get'],
  },
  {
    // A follow-up (§5.8): kept out of help until its server route exists, and
    // refused with NOT_AVAILABLE when run.
    name: 'settings set',
    hidden: true,
    summary: 'Change one setting (not available yet)',
    grammar: '<key> <value>',
    args: [{ name: 'key', required: true, summary: 'The setting' }, { name: 'value', required: true, summary: 'Its new value' }],
    effect: 'write',
    needsServer: 'always',
    output: 'NotAvailable',
    examples: ['quilltap settings set timezone Europe/Lisbon --instance Sandbox'],
    handler: ['settings-commands', 'set'],
  },
];
