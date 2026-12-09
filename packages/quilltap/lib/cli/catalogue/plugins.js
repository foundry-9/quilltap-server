'use strict';

/**
 * `quilltap plugins`: the plugin author's kit (refactor-4-17-plugin-contract.md
 * §5.10). The classes, by §5.5 of the CLI spec:
 *
 *   create    write: it writes files (a new plugin folder), as `themes create`
 *   validate  read: it loads and calls the plugin but writes nothing
 *   link      write: it adds a link (and the folder for it) inside the
 *             instance and asks its server to reload; --force raises it to
 *             destructive, since it overwrites a link already there
 *   unlink    write: it removes only a link the kit could have made, never a
 *             folder or stored data, and the plugin's own folder is untouched;
 *             `link` puts it back
 */

/** The plugin kinds `create` takes (the kit's PLUGIN_KINDS; checked by completion-coverage.test.js). */
const KIND_LIST = ['tool', 'provider', 'search', 'moderation', 'system-prompt'];
const KINDS = KIND_LIST.join(' | ');

module.exports = [
  {
    name: 'plugins',
    group: 'developer',
    summary: 'Write, check and try out a Quilltap plugin',
    details: 'For plugin authors. create writes a new plugin built against @quilltap/plugin-sdk; validate checks a plugin folder the way Quilltap will; link makes an instance load a plugin from its folder while you work on it.',
    examples: [
      'quilltap plugins create tool ./qtap-plugin-word-count',
      'quilltap plugins validate ./qtap-plugin-word-count',
      'quilltap plugins link ./qtap-plugin-word-count --instance Sandbox',
    ],
  },
  {
    name: 'plugins create',
    summary: 'Write a new plugin folder from a template',
    grammar: '<kind> [dir] [--name <name>]',
    details: `<kind> is one of ${KINDS}. The folder gets package.json, manifest.json, tsconfig.json, build.mjs, src/index.ts, test/plugin.test.mjs and a README; run "npm install" and "npm test" in it. The name defaults to the folder's name (made into qtap-plugin-<words>). Exits 7 when the folder exists and is not empty.`,
    args: [
      { name: 'kind', required: true, complete: KIND_LIST, summary: `What the plugin provides: ${KINDS}` },
      { name: 'dir', complete: 'dir', summary: 'The folder to write (default ./<name>)' },
    ],
    flags: [
      { name: 'name', type: 'string', value: 'name', summary: 'The package name: qtap-plugin-<words> or @scope/qtap-plugin-<words>' },
    ],
    effect: 'write',
    instance: 'none',
    nativeDriver: false,
    handler: ['plugin-commands', 'create'],
    output: 'PluginCreated',
    examples: [
      'quilltap plugins create tool ./qtap-plugin-word-count',
      'quilltap plugins create provider --name qtap-plugin-brass-models',
    ],
  },
  {
    name: 'plugins validate',
    summary: 'Check a plugin folder the way Quilltap will load it',
    grammar: '[dir]',
    details: 'Checks the manifest against the schema, the contract stamp (and that package.json carries the same one), the main file, the export each capability needs, provider parts against their capabilities, one family per plugin, and a tool plugin\'s tool names and effects. It loads the built plugin, lending it @quilltap/plugin-sdk and zod from the plugin\'s own node_modules (inside a Quilltap checkout, from the checkout), so build it first. It runs the plugin\'s code, as building or testing it does: run it only on a folder you trust. Prints the declared permissions. Exits 8 when it finds an error (under --json the report is then the error\'s details), and 3 when nothing is at the path.',
    args: [{ name: 'dir', complete: 'dir', summary: 'The plugin folder (default the current folder)' }],
    effect: 'read',
    instance: 'none',
    nativeDriver: false,
    handler: ['plugin-commands', 'validate'],
    output: 'PluginValidation',
    examples: ['quilltap plugins validate', 'quilltap plugins validate ./qtap-plugin-word-count --json'],
  },
  {
    name: 'plugins link',
    summary: 'Load a plugin from its folder in an instance, for development',
    grammar: '[dir] [--force]',
    details: 'Validates the plugin (which runs its code, as building or testing it does: link only a folder you trust), then links its folder into the instance\'s plugins/dev/ folder under the plugin\'s name. If the instance\'s server is running (its lock records the port, or --port names one), it is asked to reload its plugins; otherwise the plugin loads at the next start. Run it again after a rebuild to reload. A link already there to another folder is replaced only with --force, which needs --write; anything that is not a link is never touched (exit 7). A Docker instance needs the folder bind-mounted into plugins/dev/ instead.',
    args: [{ name: 'dir', complete: 'dir', summary: 'The plugin folder (default the current folder)' }],
    flags: [{ name: 'force', type: 'boolean', summary: 'Replace a link to another folder (needs --write)' }],
    effect: 'write',
    raises: { force: 'destructive' },
    needsServer: 'optional',
    nativeDriver: false,
    handler: ['plugin-commands', 'link'],
    output: 'PluginLinked',
    examples: [
      'quilltap plugins link ./qtap-plugin-word-count --instance Sandbox',
      'quilltap plugins link . --force --write --instance Sandbox',
    ],
  },
  {
    name: 'plugins unlink',
    summary: 'Remove a development link from an instance',
    grammar: '<name>',
    details: 'Removes <instance>/plugins/dev/<name> when it is a link, then asks a running server to reload. The plugin\'s own folder is untouched. Exits 3 when the plugin is not linked and 7 when the entry is not a link.',
    args: [{ name: 'name', required: true, summary: 'The plugin name from its manifest' }],
    effect: 'write',
    needsServer: 'optional',
    nativeDriver: false,
    handler: ['plugin-commands', 'unlink'],
    output: 'PluginUnlinked',
    examples: ['quilltap plugins unlink qtap-plugin-word-count --instance Sandbox'],
  },
];
