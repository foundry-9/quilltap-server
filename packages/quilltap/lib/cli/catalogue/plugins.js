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
 *   ls        read: the server's plugin list and its start-up update check
 *   check     read: the server asks npm and answers; nothing is recorded
 *             (the Upgrades view's own read)
 *   upgrade   write, guarded: the server's install route replaces plugin
 *             code, which then runs in the server; it downloads it from npm,
 *             a run without a name can change several plugins, and the
 *             Upgrades view asks before a new major. So it previews and
 *             needs --write, like the four §5.5 writes that kept the guard
 */

/** The plugin kinds `create` takes (the kit's PLUGIN_KINDS; checked by completion-coverage.test.js). */
const KIND_LIST = ['tool', 'provider', 'search', 'moderation', 'system-prompt'];
const KINDS = KIND_LIST.join(' | ');

module.exports = [
  {
    name: 'plugins',
    group: 'developer',
    summary: 'List, check and upgrade plugins; write and try out your own',
    details: 'ls, check and upgrade ask the instance\'s running server about its installed plugins and their updates. For plugin authors: create writes a new plugin built against @quilltap/plugin-sdk; validate checks a plugin folder the way Quilltap will; link makes an instance load a plugin from its folder while you work on it.',
    examples: [
      'quilltap plugins ls --instance Sandbox',
      'quilltap plugins check --instance Sandbox',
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
  {
    name: 'plugins ls',
    summary: 'The installed plugins, as the running server has loaded them',
    details: 'Asks the instance\'s running server, which knows what loaded: each plugin\'s version, source (bundled, npm or linked), state (loaded; off; failed, switched on but its code did not load; not loaded, refused when the plugins were scanned), the contract it was built for, its capabilities, and the update the start-up check found for an npm plugin ("quilltap plugins check" asks npm again). A failed or refused plugin\'s reason is printed under the table. With --json, each plugin is { name, title, packageName, version, source, enabled, state, reason, contract, capabilities, registryErrors, update }.',
    effect: 'read',
    needsServer: 'always',
    nativeDriver: false,
    list: true,
    handler: ['plugin-server-commands', 'ls'],
    output: 'PluginList',
    examples: ['quilltap plugins ls --instance Sandbox', 'quilltap plugins ls --json --instance Novel'],
  },
  {
    name: 'plugins check',
    summary: 'Ask npm, through the server, for newer versions of the npm plugins',
    details: 'Runs the same update check as the Upgrades view in Settings > Plugins: for each plugin installed from npm, the newest version this Quilltap can run (by the contract stamp each version carries), whether it is a new major version, and the newest version that is not offered with why (it needs a newer Quilltap, or was built for an older plugin contract). It installs nothing and records nothing. Bundled plugins are updated with Quilltap itself. A plugin npm could not be asked about (the registry was unreachable, or does not list it) is reported as "check failed", with the reason and a CHECK_FAILED warning, never as "no update found".',
    effect: 'read',
    needsServer: 'always',
    nativeDriver: false,
    handler: ['plugin-server-commands', 'check'],
    output: 'PluginUpdateCheck',
    examples: ['quilltap plugins check --instance Sandbox', 'quilltap plugins check --json --instance Novel'],
  },
  {
    name: 'plugins upgrade',
    summary: 'Upgrade one npm plugin, or every one with an update, through the server',
    grammar: '[name] [--to <version>]',
    details: 'Without a name, installs every update "plugins check" offers; with one, that plugin\'s; with --to, exactly that version (an older one too). The preview lists each plugin with its current and new version, and it needs --write (or a "y" at the terminal) to go ahead. Each install is the server\'s safe install, the one the Upgrade button uses: the new version is downloaded and checked beside the old one and replaces it only once it has loaded, so a failed upgrade keeps the old version loaded. Bundled and development (linked) plugins are refused (exit 7). Plugins are installed one at a time; when any fails the others still run, every result is reported, and the command exits 1. This downloads and runs plugin code from npm in the server.',
    args: [{ name: 'name', summary: 'The plugin (its npm name); default every npm plugin with an update' }],
    // Not --version: that word is the global -v/--version, which the parser reads first.
    flags: [{ name: 'to', type: 'string', value: 'version', summary: 'Install this version of the named plugin (an older one too)' }],
    effect: 'write',
    writeGuard: true,
    needsServer: 'always',
    nativeDriver: false,
    handler: ['plugin-server-commands', 'upgrade'],
    output: 'PluginUpgrade',
    examples: [
      'quilltap plugins upgrade --dry-run --instance Sandbox',
      'quilltap plugins upgrade --write --instance Sandbox',
      'quilltap plugins upgrade qtap-plugin-word-count --to 1.2.0 --write --instance Novel',
    ],
  },
];
