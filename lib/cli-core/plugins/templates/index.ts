/**
 * The files `quilltap plugins create` writes for a new contract-1 plugin
 * (refactor-4-17-plugin-contract.md §5.10): `package.json`, `manifest.json`,
 * `tsconfig.json`, `build.mjs` (esbuild with the lent modules and Node
 * built-ins external, then both contract stamps), `src/index.ts`,
 * `test/plugin.test.mjs` (`node --test` against the built bundle with the
 * SDK's test host) and `README.md`.
 *
 * Text only: the CLI writes the files, so nothing here touches the disk.
 *
 * @module cli-core/plugins/templates
 */

import { kindSource, type PluginIdentity } from './sources';
import {
  type PluginKind,
  pluginAbbreviation,
  pluginProviderName,
  pluginTitle,
  pluginToolName,
} from './names';

export {
  PLUGIN_KINDS,
  PLUGIN_NAME_PATTERN,
  isPluginName,
  pluginFolderName,
  pluginNameFromFolder,
  type PluginKind,
} from './names';

/**
 * The devDependencies a new plugin starts with. The SDK's range follows
 * `packages/plugin-sdk/package.json` (major and minor), `zod`'s the SDK's peer
 * range; a unit test (`plugin-kit-templates.test.ts`) holds them to those.
 */
export const TEMPLATE_DEV_DEPENDENCIES: Readonly<Record<string, string>> = {
  '@quilltap/plugin-sdk': '^1.1.0',
  esbuild: '^0.28.0',
  typescript: '^6.0.0',
  zod: '^4.0.0',
};

/** One file of a new plugin, by its path inside the plugin folder. */
export interface TemplateFile {
  path: string;
  text: string;
}

export interface PluginTemplateOptions {
  kind: PluginKind;
  /** The package name (`qtap-plugin-x` or `@scope/qtap-plugin-x`); checked by the caller. */
  name: string;
  /** The author's name for `package.json` and the manifest (default `Your Name`). */
  author?: string;
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

const BUILD_MJS = `// Builds index.js from src/index.ts, then stamps manifest.json and
// package.json with the plugin contract and the SDK version this build
// compiled against. Quilltap refuses a plugin without the stamps.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_PROVIDED_MODULES, stampManifest, stampPackageJson } from '@quilltap/plugin-sdk';

const root = dirname(fileURLToPath(import.meta.url));

// Quilltap lends the SDK and zod to every plugin it loads, so the bundle
// must not carry its own copy. Node's built-in modules are never bundled.
const external = [
  ...HOST_PROVIDED_MODULES,
  'zod/*',
  ...builtinModules,
  ...builtinModules.map((name) => 'node:' + name),
];

await build({
  entryPoints: [join(root, 'src', 'index.ts')],
  outfile: join(root, 'index.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external,
  logLevel: 'warning',
});

for (const [file, stamp] of [['manifest.json', stampManifest], ['package.json', stampPackageJson]]) {
  const path = join(root, file);
  const stamped = JSON.stringify(stamp(JSON.parse(readFileSync(path, 'utf8'))), null, 2) + '\\n';
  writeFileSync(path, stamped);
}

console.log('Built index.js and stamped manifest.json and package.json');
`;

const TSCONFIG = {
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    lib: ['ES2022', 'DOM'],
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    esModuleInterop: true,
  },
  include: ['src'],
};

const GITIGNORE = `node_modules/
index.js
*.tgz
`;

function testFile(exportName: string, kindTests: string): string {
  return `// Run with \`npm test\`, which builds first: these tests load the built
// index.js, as Quilltap does, with the SDK's stand-in for the host.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { checkExportShape, createTestHost, loadManifest } from '@quilltap/plugin-sdk/testing';

const root = fileURLToPath(new URL('..', import.meta.url));

// The host's services are in place before the plugin loads, as in Quilltap.
const host = createTestHost();
after(() => host.withdraw());

const manifest = loadManifest(root);
const pluginModule = createRequire(import.meta.url)('../index.js');
const ${exportName} = pluginModule.${exportName};

test('the bundle has what Quilltap reads for each capability', () => {
  for (const capability of manifest.capabilities) {
    assert.deepEqual(checkExportShape(capability, pluginModule), { ok: true }, capability);
  }
});

${kindTests}`;
}

function readme(id: PluginIdentity, kind: PluginKind, description: string): string {
  return `# ${id.title}

${description}

A Quilltap plugin (${kind}), built against [@quilltap/plugin-sdk](https://www.npmjs.com/package/@quilltap/plugin-sdk), plugin contract 1.

## Develop

\`\`\`sh
npm install
npm run build      # src/index.ts -> index.js, and stamps manifest.json and package.json
npm test           # builds, then runs test/plugin.test.mjs against index.js
npm run validate   # quilltap plugins validate .
\`\`\`

\`npm run validate\` needs the Quilltap CLI (\`npm install -g quilltap\`, or \`npx quilltap plugins validate .\`).

## Try it in Quilltap

\`\`\`sh
quilltap plugins link . --instance <name>
\`\`\`

This links the folder into the instance's \`plugins/dev/\` folder. If that instance's server is running it reloads its plugins; otherwise the plugin loads at the next start. Rebuild after each change and run \`link\` again to reload. \`quilltap plugins unlink ${id.name} --instance <name>\` removes the link.

A Docker instance cannot follow a link to a folder outside the container: bind-mount the plugin folder into the container's \`/app/quilltap/plugins/dev/${id.name.replace('/', '--')}\` instead.

## Publish

\`npm publish\` from this folder after \`npm run build\`. The package ships \`index.js\`, \`manifest.json\` and this README.
`;
}

/** The files of a new plugin of `kind` named `name`. */
export function pluginTemplateFiles(options: PluginTemplateOptions): TemplateFile[] {
  const { kind, name } = options;
  const author = options.author ?? 'Your Name';
  const id: PluginIdentity = {
    name,
    title: pluginTitle(name),
    toolName: pluginToolName(name),
    providerName: pluginProviderName(name),
    abbreviation: pluginAbbreviation(name),
  };
  const part = kindSource(kind, id);

  const manifest = {
    $schema: 'https://raw.githubusercontent.com/foundry-9/quilltap-server/main/public/schemas/plugin-manifest.schema.json',
    name,
    title: id.title,
    description: part.description,
    version: '0.1.0',
    author,
    license: 'MIT',
    main: 'index.js',
    ...part.manifest,
    permissions: { network: part.network, fileSystem: [], environment: [], database: false, userData: false },
    keywords: ['quilltap', 'quilltap-plugin', kind],
    enabledByDefault: true,
    status: 'ALPHA',
  };

  const packageJson = {
    name,
    version: '0.1.0',
    description: part.description,
    main: 'index.js',
    files: ['index.js', 'manifest.json', 'README.md'],
    keywords: ['quilltap', 'quilltap-plugin'],
    author,
    license: 'MIT',
    scripts: {
      build: 'node build.mjs',
      typecheck: 'tsc --noEmit',
      test: 'npm run build && node --test test/plugin.test.mjs',
      validate: 'quilltap plugins validate .',
    },
    devDependencies: { ...TEMPLATE_DEV_DEPENDENCIES },
  };

  return [
    { path: 'package.json', text: json(packageJson) },
    { path: 'manifest.json', text: json(manifest) },
    { path: 'tsconfig.json', text: json(TSCONFIG) },
    { path: 'build.mjs', text: BUILD_MJS },
    { path: 'src/index.ts', text: part.source },
    { path: 'test/plugin.test.mjs', text: testFile(part.exportName, part.tests) },
    { path: 'README.md', text: readme(id, kind, part.description) },
    { path: '.gitignore', text: GITIGNORE },
  ];
}
