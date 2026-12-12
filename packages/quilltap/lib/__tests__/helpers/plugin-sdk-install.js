'use strict';

/**
 * Give a plugin folder a node_modules with the in-tree plugin SDK, as
 * `npm install` would give it the published one, without the network.
 *
 * `@quilltap/plugin-sdk` is built from packages/plugin-sdk/src with esbuild
 * (CommonJS and ESM for each of the four entries, the SDK's own name and zod
 * external, as its tsup config has them) and written with the package's own
 * `exports`. zod and esbuild are links to the repository's copies. Nothing is
 * written inside the repository.
 */

const fs = require('fs');
const path = require('path');
const { buildSync } = require('esbuild');

const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const SDK_SRC = path.join(REPO, 'packages', 'plugin-sdk');

const ENTRIES = {
  index: 'src/index.ts',
  runtime: 'src/runtime/index.ts',
  'openai-compatible': 'src/openai-compatible.ts',
  testing: 'src/testing/index.ts',
};

const EXTERNAL = ['@quilltap/plugin-sdk', '@quilltap/plugin-sdk/runtime', 'zod', 'openai'];

let built = null;

/** The SDK package, built once per process into `cacheDir`. */
function buildSdk(cacheDir) {
  if (built && fs.existsSync(built)) return built;
  const out = path.join(cacheDir, 'plugin-sdk');
  const dist = path.join(out, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  for (const [name, entry] of Object.entries(ENTRIES)) {
    for (const [format, ext] of [['cjs', '.js'], ['esm', '.mjs']]) {
      buildSync({
        entryPoints: [path.join(SDK_SRC, entry)],
        outfile: path.join(dist, name + ext),
        bundle: true,
        platform: 'node',
        target: 'node20',
        format,
        external: EXTERNAL,
        logLevel: 'error',
      });
    }
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(SDK_SRC, 'package.json'), 'utf8'));
  const { name, version, main, module, exports, peerDependencies } = pkg;
  fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({ name, version, main, module, exports, peerDependencies }, null, 2));
  built = out;
  return out;
}

/**
 * Install the SDK (copied), zod and esbuild (linked) into `pluginDir`'s
 * node_modules. `cacheDir` holds the one SDK build.
 */
function installPluginSdk(pluginDir, cacheDir) {
  const sdk = buildSdk(cacheDir);
  const modules = path.join(pluginDir, 'node_modules');
  const scope = path.join(modules, '@quilltap');
  fs.mkdirSync(scope, { recursive: true });
  fs.cpSync(sdk, path.join(scope, 'plugin-sdk'), { recursive: true });
  for (const dep of ['zod', 'esbuild']) {
    fs.symlinkSync(path.join(REPO, 'node_modules', dep), path.join(modules, dep), 'dir');
  }
}

/** The CommonJS and ESM builds of the published @quilltap/plugin-sdk 1.0.0, as npm installed them. */
const PUBLISHED_100 = path.join(REPO, '__tests__', 'fixtures', 'plugins', 'sdk-1.0.0');

/**
 * Install the published SDK 1.0.0 (its three lent entries, from the fixture)
 * into `pluginDir`'s node_modules, with zod, openai and esbuild linked from
 * the repository: a plugin folder whose author built against 1.0.0.
 */
function installPublishedSdk100(pluginDir) {
  const modules = path.join(pluginDir, 'node_modules');
  const sdk = path.join(modules, '@quilltap', 'plugin-sdk');
  fs.mkdirSync(path.join(sdk, 'dist'), { recursive: true });
  for (const file of fs.readdirSync(PUBLISHED_100)) {
    if (file === 'package.published.json') fs.copyFileSync(path.join(PUBLISHED_100, file), path.join(sdk, 'package.json'));
    else fs.copyFileSync(path.join(PUBLISHED_100, file), path.join(sdk, 'dist', file));
  }
  for (const dep of ['zod', 'openai', 'esbuild']) {
    fs.symlinkSync(path.join(REPO, 'node_modules', dep), path.join(modules, dep), 'dir');
  }
}

module.exports = { installPluginSdk, installPublishedSdk100, REPO };
