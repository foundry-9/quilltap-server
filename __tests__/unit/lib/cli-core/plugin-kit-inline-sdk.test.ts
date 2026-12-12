/**
 * A plugin that bundles the SDK inline instead of having it lent carries the
 * runtime's `SDK_RUNTIME_MARKER` (#574), and the plugin check finds it by the
 * marker; a bundle that inlined SDK 1.0.0, whose marker a bundler dropped, is
 * still found by the logger factory's host-service key.
 *
 * Real bundles: esbuild builds a small plugin with the SDK inline, as the
 * kit's `build.mjs` would without its externals, from the SDK's source (this
 * version), from this version built as it is published (tsup, with the
 * options in `packages/plugin-sdk/tsup.config.ts`: its tree-shaking drops a
 * call that does nothing, which esbuild alone keeps), and from the ESM build
 * of the published 1.0.0 (`__tests__/fixtures/plugins/sdk-1.0.0/`).
 *
 * @jest-environment node
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { build, type Plugin } from 'esbuild';

import { SDK_RUNTIME_MARKER } from '@quilltap/plugin-sdk/runtime';
import { findInlineSdk, inlineSdkSignature } from '@/lib/cli-core/plugins/check';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const SDK_SRC = path.join(REPO_ROOT, 'packages', 'plugin-sdk', 'src');
const SDK_100 = path.join(REPO_ROOT, '__tests__', 'fixtures', 'plugins', 'sdk-1.0.0');

/** Where each SDK entry comes from, for one SDK. */
type SdkFiles = Record<'@quilltap/plugin-sdk' | '@quilltap/plugin-sdk/runtime' | '@quilltap/plugin-sdk/openai-compatible', string>;

const THIS_SDK: SdkFiles = {
  '@quilltap/plugin-sdk': path.join(SDK_SRC, 'index.ts'),
  '@quilltap/plugin-sdk/runtime': path.join(SDK_SRC, 'runtime', 'index.ts'),
  '@quilltap/plugin-sdk/openai-compatible': path.join(SDK_SRC, 'openai-compatible.ts'),
};

const PUBLISHED_100: SdkFiles = {
  '@quilltap/plugin-sdk': path.join(SDK_100, 'index.mjs'),
  '@quilltap/plugin-sdk/runtime': path.join(SDK_100, 'runtime.mjs'),
  '@quilltap/plugin-sdk/openai-compatible': path.join(SDK_100, 'openai-compatible.mjs'),
};

/** Resolves the SDK's names to one SDK's files, so the bundle carries it inline. */
function sdkInline(files: SdkFiles): Plugin {
  return {
    name: 'sdk-inline',
    setup(b) {
      b.onResolve({ filter: /^@quilltap\/plugin-sdk(\/runtime|\/openai-compatible)?$/ }, (args) => ({
        path: files[args.path as keyof SdkFiles],
      }));
    },
  };
}

let work: string;

beforeAll(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-inline-sdk-'));
});

afterAll(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

/** The bundle of `source`, built as the kit's build.mjs builds a plugin. */
async function bundle(name: string, source: string, sdk: SdkFiles | 'external', minify = false): Promise<string> {
  const entry = path.join(work, `${name}.ts`);
  fs.writeFileSync(entry, source);
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    minify,
    logLevel: 'silent',
    nodePaths: [path.join(REPO_ROOT, 'node_modules')],
    // openai is a peer the plugin would bundle or not on its own; zod is lent either way.
    external: ['openai', 'zod', ...(sdk === 'external' ? Object.keys(THIS_SDK) : [])],
    plugins: sdk === 'external' ? [] : [sdkInline(sdk)],
  });
  return result.outputFiles[0].text;
}

const LOGGER_TOOL = `import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';
const logger = createPluginLogger('qtap-plugin-brass-tally');
export const plugin = {
  metadata: { toolName: 'brass_tally', displayName: 'Brass Tally', description: 'Counts' },
  getToolDefinitions: async () => [],
  executeByName: async () => { logger.debug('called'); return { success: true, result: null }; },
  validateInput: () => true,
  formatResults: () => '',
};
`;

const ERROR_ONLY_TOOL = `import { PLUGIN_ERROR_CODES } from '@quilltap/plugin-sdk';
import { pluginError } from '@quilltap/plugin-sdk/runtime';
export const plugin = {
  metadata: { toolName: 'brass_gauge', displayName: 'Brass Gauge', description: 'Reads a gauge' },
  getToolDefinitions: async () => [],
  executeByName: async () => { throw pluginError(PLUGIN_ERROR_CODES.NETWORK, 'The gauge is unreachable'); },
  validateInput: () => true,
  formatResults: () => '',
};
`;

const COMPATIBLE_PROVIDER = `import { OpenAICompatibleProvider } from '@quilltap/plugin-sdk/openai-compatible';
export const make = () => new OpenAICompatibleProvider({ baseUrl: 'https://api.example.test/v1', providerName: 'Brass' });
`;

const SEARCH = `import { defineSearchProvider, formatSearchResults } from '@quilltap/plugin-sdk/runtime';
export const plugin = defineSearchProvider({
  pluginName: 'qtap-plugin-brass-search',
  apiName: 'Brass Search',
  metadata: { providerName: 'BRASS', displayName: 'Brass Search', description: 'Searches', abbreviation: 'BRS' },
  config: { requiresApiKey: true, apiKeyLabel: 'Key', requiresBaseUrl: false },
  request: (q, n, key) => ({ url: 'https://search.example.test/?q=' + q + '&n=' + n, method: 'GET', headers: { 'X-Key': key } }),
  parse: () => [],
  statusMessages: {},
});
export const format = formatSearchResults;
`;

const lentKey = () => inlineSdkSignature(fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'dist', '_sdk', 'index.js'), 'utf8'));
const signs = () => ({ marker: SDK_RUNTIME_MARKER, legacyKey: lentKey() });

describe('the runtime marker survives bundling (#574)', () => {
  it.each([
    ['a tool that logs', LOGGER_TOOL],
    ['a tool that only throws a coded error', ERROR_ONLY_TOOL],
    ['a provider on OpenAICompatibleProvider', COMPATIBLE_PROVIDER],
    ['a search provider on defineSearchProvider', SEARCH],
  ])('%s, with the SDK inline, carries the marker', async (_what, source) => {
    expect(await bundle('plain', source, THIS_SDK)).toContain(SDK_RUNTIME_MARKER);
  });

  it.each([
    ['a tool that logs', LOGGER_TOOL],
    ['a tool that only throws a coded error', ERROR_ONLY_TOOL],
  ])('%s carries it minified too', async (_what, source) => {
    expect(await bundle('minified', source, THIS_SDK, true)).toContain(SDK_RUNTIME_MARKER);
  });

  it('a bundle that leaves the SDK to the host carries neither the marker nor the key', async () => {
    const text = await bundle('lent', LOGGER_TOOL, 'external');
    expect(text).not.toContain(SDK_RUNTIME_MARKER);
    expect(findInlineSdk(text, signs())).toBeNull();
  });
});

describe('the SDK built as it is published keeps the marker in a bundle that inlines it', () => {
  let published: SdkFiles;
  let configDir: string | undefined;

  afterAll(() => {
    if (configDir) fs.rmSync(configDir, { recursive: true, force: true });
  });

  beforeAll(() => {
    // tsup is ESM-only, which Jest cannot load: run it as the SDK's build
    // does, with the SDK's own tsup.config.ts, into a temp folder.
    // The config imports the SDK's, which imports tsup: it must sit where the
    // repository's node_modules is found, so it goes in node_modules/.cache.
    const outDir = path.join(work, 'published-sdk');
    const cacheDir = path.join(REPO_ROOT, 'node_modules', '.cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    configDir = fs.mkdtempSync(path.join(cacheDir, 'qt-inline-sdk-'));
    const config = path.join(configDir, 'tsup.published.config.mjs');
    fs.writeFileSync(
      config,
      `import base from ${JSON.stringify(path.join(REPO_ROOT, 'packages', 'plugin-sdk', 'tsup.config.ts'))};\n` +
        `export default { ...base, entry: { index: 'src/index.ts', runtime: 'src/runtime/index.ts' }, format: ['esm'], ` +
        `outDir: ${JSON.stringify(outDir)}, dts: false, sourcemap: false, silent: true };\n`,
    );
    const run = spawnSync(path.join(REPO_ROOT, 'node_modules', '.bin', 'tsup'), ['--config', config], {
      cwd: path.join(REPO_ROOT, 'packages', 'plugin-sdk'),
      encoding: 'utf8',
      timeout: 120_000,
    });
    if (run.status !== 0) throw new Error(`tsup failed (${run.status}):\n${run.stdout}\n${run.stderr}`);
    published = {
      '@quilltap/plugin-sdk': path.join(outDir, 'index.mjs'),
      '@quilltap/plugin-sdk/runtime': path.join(outDir, 'runtime.mjs'),
      '@quilltap/plugin-sdk/openai-compatible': path.join(SDK_SRC, 'openai-compatible.ts'),
    };
  }, 120_000);

  it.each([
    ['a tool that logs', LOGGER_TOOL],
    ['a tool that only throws a coded error', ERROR_ONLY_TOOL],
    ['a search provider on defineSearchProvider', SEARCH],
  ])('%s', async (_what, source) => {
    expect(await bundle('from-published', source, published)).toContain(SDK_RUNTIME_MARKER);
    expect(await bundle('from-published-min', source, published, true)).toContain(SDK_RUNTIME_MARKER);
  });
});

describe('the plugin check finds an inlined SDK', () => {
  it('by the marker alone, where the bundle carries no host-service key', async () => {
    const text = await bundle('error-only', ERROR_ONLY_TOOL, THIS_SDK);
    expect(text).not.toContain(lentKey());
    expect(findInlineSdk(text, signs())).toBe('marker');
  });

  it('by the marker first, where it carries both', async () => {
    expect(findInlineSdk(await bundle('logger', LOGGER_TOOL, THIS_SDK), signs())).toBe('marker');
  });

  it('SDK 1.0.0 inlined: no marker survived, and the host-service key still finds it', async () => {
    const text = await bundle('published-100', LOGGER_TOOL, PUBLISHED_100);
    expect(text).not.toContain(SDK_RUNTIME_MARKER);
    expect(findInlineSdk(text, signs())).toBe('legacy-key');
  });

  it('finds nothing with no signs to look for', () => {
    expect(findInlineSdk(`const x = '${SDK_RUNTIME_MARKER}';`, { marker: null, legacyKey: null })).toBeNull();
  });
});
