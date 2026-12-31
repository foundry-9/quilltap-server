'use strict';

/** `quilltap themes`: theme bundles and the registries they come from. */

const SERVER_OPTIONAL_DETAILS =
  'When Quilltap is running for the instance, the server makes the change itself so it takes effect at once; when no server is running, the files are changed directly.';

function themeVerb(name, summary, grammar, args, flags, examples, extra = {}) {
  return {
    name: `themes ${name}`,
    summary,
    grammar,
    args,
    flags,
    effect: 'write',
    needsServer: 'never',
    examples,
    // `quilltap mcp` serves the reads only: a theme write acts outside the pinned instance's data.
    ...(extra.effect === 'read' ? {} : { mcp: false }),
    ...extra,
  };
}

module.exports = [
  {
    name: 'themes',
    group: 'maintenance',
    summary: 'Install, check and manage theme bundles',
    details: 'Themes live in the instance\'s themes/ folder. A .qtap-theme file is a zip of a bundle directory.',
    examples: ['quilltap themes list --instance Sandbox', 'quilltap themes validate my-theme.qtap-theme'],
  },
  themeVerb('list', 'List the installed theme bundles', '', [], [],
    ['quilltap themes list --instance Sandbox'],
    { effect: 'read', handler: ['theme-commands', 'list'], output: 'ThemeList' }),
  themeVerb('install', 'Install a .qtap-theme bundle', '<file>',
    [{ name: 'file', required: true, complete: 'file', summary: 'A .qtap-theme file' }], [],
    ['quilltap themes install my-theme.qtap-theme --instance Sandbox'],
    { needsServer: 'optional', details: SERVER_OPTIONAL_DETAILS, handler: ['theme-commands', 'install'], output: 'ThemeInstalled' }),
  themeVerb('uninstall', 'Uninstall a theme bundle', '<id>',
    [{ name: 'id', required: true, summary: 'The theme id' }], [],
    ['quilltap themes uninstall my-theme --instance Sandbox'],
    { needsServer: 'optional', details: SERVER_OPTIONAL_DETAILS, handler: ['theme-commands', 'uninstall'], output: 'ThemeUninstalled' }),
  themeVerb('validate', 'Check a .qtap-theme file or a bundle directory', '<file|dir>',
    [{ name: 'path', required: true, complete: 'file', summary: 'A .qtap-theme file or a bundle directory' }], [],
    ['quilltap themes validate my-theme.qtap-theme', 'quilltap themes validate ./my-theme/'],
    {
      effect: 'read',
      instance: 'none',
      // Not a tool of `quilltap mcp`: it reads a host path the caller names.
      mcp: false,
      handler: ['theme-commands', 'validate'],
      output: 'ThemeValidation',
      details: 'Exits 8 when the bundle has problems (under --json the report is then the error\'s details), and 3 when nothing is at the path.',
    }),
  themeVerb('export', 'Export an installed theme as a .qtap-theme file', '<id> [-o <path>]',
    [{ name: 'id', required: true, summary: 'The theme id' }],
    [{ name: 'output', short: 'o', type: 'string', value: 'path', complete: 'file', summary: 'Where to write it (default <id>.qtap-theme)' }],
    ['quilltap themes export my-theme --output ./my-theme.qtap-theme --instance Sandbox'],
    { handler: ['theme-commands', 'export'], output: 'ThemeExported' }),
  themeVerb('create', 'Create a blank theme bundle in ./<id>/', '<name>',
    [{ name: 'name', required: true, variadic: true, summary: 'The theme name (several words are joined)' }], [],
    ['quilltap themes create sunset'],
    { instance: 'none', handler: ['theme-commands', 'create'], output: 'ThemeCreated' }),
  themeVerb('search', 'Search the registries for themes', '<query>',
    [{ name: 'query', required: true, summary: 'Words to look for' }], [],
    ['quilltap themes search steampunk --instance Sandbox'],
    { effect: 'read', handler: ['theme-commands', 'search'], output: 'ThemeSearchResults' }),
  themeVerb('update', 'Update one theme, or all, from the registries', '[id]',
    [{ name: 'id', summary: 'The theme id (default all)' }], [],
    ['quilltap themes update my-theme --instance Sandbox'],
    { needsServer: 'optional', details: SERVER_OPTIONAL_DETAILS, handler: ['theme-commands', 'update'], output: 'ThemeUpdates' }),
  {
    name: 'themes registry',
    summary: 'The registries themes are searched and installed from',
    examples: ['quilltap themes registry list --instance Sandbox'],
  },
  themeVerb('registry list', 'List the configured registries', '', [], [],
    ['quilltap themes registry list --instance Sandbox'],
    { effect: 'read', handler: ['theme-commands', 'registryList'], output: 'ThemeRegistryList' }),
  themeVerb('registry add', 'Add a registry', '<url> [--key <pubkey>] [--name <name>]',
    [{ name: 'url', required: true, summary: "The registry's index.json URL" }],
    [
      { name: 'key', short: 'k', type: 'string', value: 'pubkey', summary: 'Ed25519 public key to verify it with' },
      { name: 'name', short: 'n', type: 'string', value: 'name', summary: 'Display name (default: from the URL)' },
    ],
    ['quilltap themes registry add https://themes.example.com/index.json --name example --instance Sandbox'],
    { needsServer: 'optional', details: SERVER_OPTIONAL_DETAILS, handler: ['theme-commands', 'registryAdd'], output: 'ThemeRegistry' }),
  themeVerb('registry remove', 'Remove a registry', '<name>',
    [{ name: 'name', required: true, summary: 'The registry name' }], [],
    ['quilltap themes registry remove example --instance Sandbox'],
    { needsServer: 'optional', details: SERVER_OPTIONAL_DETAILS, handler: ['theme-commands', 'registryRemove'], output: 'ThemeRegistry' }),
  themeVerb('registry refresh', 'Refresh every registry index', '', [], [],
    ['quilltap themes registry refresh --instance Sandbox'],
    { needsServer: 'optional', details: SERVER_OPTIONAL_DETAILS, handler: ['theme-commands', 'registryRefresh'], output: 'ThemeRegistryRefresh' }),
  themeVerb('registry keygen', 'Generate an Ed25519 key pair (for registry operators)', '[--output <dir>]', [],
    [{ name: 'output', short: 'o', type: 'string', value: 'dir', complete: 'dir', summary: 'Where to write the keys' }],
    ['quilltap themes registry keygen --output ./keys'],
    { instance: 'none', handler: ['theme-commands', 'registryKeygen'], output: 'ThemeRegistryKeys' }),
  themeVerb('registry sign', 'Sign a registry directory (for registry operators)', '<dir> --key <private-key>',
    [{ name: 'dir', required: true, complete: 'dir', summary: 'The registry directory' }],
    [{ name: 'key', short: 'k', type: 'string', value: 'private-key', complete: 'file', summary: 'The Ed25519 private key' }],
    ['quilltap themes registry sign ./registry --key <private-key>'],
    { instance: 'none', handler: ['theme-commands', 'registrySign'], output: 'ThemeRegistrySignature' }),
];
