/**
 * `sdkFrom: 'node-modules'` (refactor-4-17-plugin-contract.md §8): `quilltap
 * plugins validate` checks a plugin outside a Quilltap checkout against the
 * SDK its author built with, so the lending resolver answers the SDK's entries
 * from the app root's `node_modules`, like `zod`, instead of from the host's
 * `plugins/dist/_sdk/`. The host's default stays the host copy.
 *
 * Jest replaces Node's module system, so the load runs in a plain Node child
 * (through `tsx`), against a plugin folder in the OS temp directory.
 * `resolveModuleFrom`, which finds that copy for the kit, is not checked here:
 * under `tsx` the repository's tsconfig `paths` answer the SDK's name. The
 * CLI tests (`plugin-commands.test.js`) see it find a plugin's own copy.
 *
 * @jest-environment node
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const LOAD_MODULE = path.join(REPO_ROOT, 'lib', 'cli-core', 'plugins', 'load-module');

let plugin: string;

beforeAll(() => {
  plugin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-sdk-from-modules-')));
  // The plugin's own SDK: a stand-in with the real package's entry names.
  const sdk = path.join(plugin, 'node_modules', '@quilltap', 'plugin-sdk');
  fs.mkdirSync(path.join(sdk, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(sdk, 'package.json'), JSON.stringify({
    name: '@quilltap/plugin-sdk',
    version: '1.0.0',
    exports: { '.': { require: './dist/index.js' }, './runtime': { require: './dist/runtime.js' } },
  }));
  fs.writeFileSync(path.join(sdk, 'dist', 'index.js'), "exports.copy = 'the plugin\\'s own';\n");
  fs.writeFileSync(path.join(sdk, 'dist', 'runtime.js'), "exports.copy = 'the plugin\\'s own runtime';\n");
  fs.writeFileSync(path.join(plugin, 'index.js'), [
    "const sdk = require('@quilltap/plugin-sdk');",
    "const runtime = require('@quilltap/plugin-sdk/runtime');",
    "module.exports = { sdk: sdk.copy, runtime: runtime.copy, where: require.resolve('@quilltap/plugin-sdk') };",
  ].join('\n'));
});

afterAll(() => fs.rmSync(plugin, { recursive: true, force: true }));

function load(options: string): { ok: boolean; result?: Record<string, string>; error?: string } {
  const runner = path.join(plugin, `run-${Math.random().toString(36).slice(2)}.ts`);
  fs.writeFileSync(runner, `
import { loadPluginModuleFile } from ${JSON.stringify(LOAD_MODULE)};
try {
  const result = loadPluginModuleFile(${JSON.stringify(path.join(plugin, 'index.js'))}, ${options}) as Record<string, string>;
  process.stdout.write(JSON.stringify({ ok: true, result }));
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
}
`);
  const r = spawnSync(TSX, [runner], { cwd: REPO_ROOT, encoding: 'utf8' });
  return JSON.parse(r.stdout);
}

describe("lending the SDK from the app root's node_modules", () => {
  it('answers the SDK entries from the plugin\'s own install', () => {
    const r = load(`{ fresh: true, appRoot: ${JSON.stringify(plugin)}, sdkFrom: 'node-modules' }`);
    expect(r.ok).toBe(true);
    expect(r.result).toMatchObject({
      sdk: "the plugin's own",
      runtime: "the plugin's own runtime",
      where: path.join(plugin, 'node_modules', '@quilltap', 'plugin-sdk', 'dist', 'index.js'),
    });
  });

  it('by default the host copy still wins, from the app root given', () => {
    const r = load(`{ fresh: true, appRoot: ${JSON.stringify(REPO_ROOT)} }`);
    expect(r.ok).toBe(true);
    expect(r.result?.where).toBe(path.join(REPO_ROOT, 'plugins', 'dist', '_sdk', 'index.js'));
  });
});
