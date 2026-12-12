/**
 * The host lends the plugin SDK, before the plugin's own resolution
 * (refactor-4-17-plugin-contract.md §5.2, §7 Phase 5).
 *
 * A contract-1 plugin marks `@quilltap/plugin-sdk`, its `/runtime` and
 * `/openai-compatible` entries and `zod` external; the lending resolver in
 * `lib/cli-core/plugins/load-module.ts` answers each with the host's copy:
 * the SDK from `plugins/dist/_sdk/` (built by
 * `scripts/build-plugin-sdk-host-copy.mjs`), `zod` from the app. The host's
 * copy wins even over one the plugin ships in its own `node_modules`.
 *
 * Jest replaces Node's module system, so the load runs in a plain Node child
 * (through `tsx`, from the repository root) against a plugin folder in the OS
 * temp directory, where no `node_modules` sits above it.
 *
 * @jest-environment node
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');

/** A contract-1 tool plugin that requires every lent SDK entry and zod, and reports where each came from. */
const PLUGIN_MODULE = `const sdk = require('@quilltap/plugin-sdk');
const runtime = require('@quilltap/plugin-sdk/runtime');
const compatible = require('@quilltap/plugin-sdk/openai-compatible');
const { z } = require('zod');
const where = (request) => require.resolve(request);
module.exports = {
  report: {
    contract: sdk.CONTRACT_VERSION,
    marker: runtime.SDK_RUNTIME_MARKER,
    hasBaseClass: typeof compatible.OpenAICompatibleProvider === 'function',
    zodWorks: z.string().safeParse('x').success,
    paths: {
      sdk: where('@quilltap/plugin-sdk'),
      runtime: where('@quilltap/plugin-sdk/runtime'),
      compatible: where('@quilltap/plugin-sdk/openai-compatible'),
      zod: where('zod'),
    },
  },
};
`;

let root: string;

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-sdk-lending-')));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

interface Report {
  ok: boolean;
  error?: string;
  report?: {
    contract: number;
    marker: string;
    hasBaseClass: boolean;
    zodWorks: boolean;
    paths: Record<'sdk' | 'runtime' | 'compatible' | 'zod', string>;
  };
}

function loadInChild(pluginPath: string): Report {
  const runner = path.join(root, `run-${path.basename(pluginPath)}.ts`);
  fs.writeFileSync(runner, `
import { loadPluginModuleFile, resolvePluginMain } from ${JSON.stringify(path.join(REPO_ROOT, 'lib', 'cli-core', 'plugins', 'load-module'))};
try {
  const mod = loadPluginModuleFile(resolvePluginMain(${JSON.stringify(pluginPath)}, 'index.js'), { fresh: true }) as { report: unknown };
  process.stdout.write(JSON.stringify({ ok: true, report: mod.report }));
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
}
`);
  const child = spawnSync(TSX, [runner], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    env: { ...process.env, LOG_OUTPUT: 'console', LOG_LEVEL: 'error', QUILLTAP_DATA_DIR: path.join(root, 'data') },
    timeout: 60_000,
  });
  const line = child.stdout.trim().split('\n').pop() ?? '';
  try {
    return JSON.parse(line) as Report;
  } catch {
    throw new Error(`child produced no result (status ${child.status}): ${child.stdout}\n${child.stderr}`);
  }
}

const sdkDir = path.join(REPO_ROOT, 'plugins', 'dist', '_sdk');

describe('the lent plugin SDK', () => {
  it('a plugin at an npm-installed path gets the host copy of every SDK entry and zod', () => {
    const pluginPath = path.join(root, 'plugins', 'npm', 'qtap-plugin-sdk-user', 'node_modules', 'qtap-plugin-sdk-user');
    fs.mkdirSync(pluginPath, { recursive: true });
    fs.writeFileSync(path.join(pluginPath, 'index.js'), PLUGIN_MODULE);

    const result = loadInChild(pluginPath);

    expect(result.error).toBeUndefined();
    expect(result.report).toMatchObject({ contract: 1, hasBaseClass: true, zodWorks: true });
    expect(result.report?.marker).toMatch(/^quilltap-plugin-sdk-runtime:/);
    expect(result.report?.paths).toMatchObject({
      sdk: path.join(sdkDir, 'index.js'),
      runtime: path.join(sdkDir, 'runtime.js'),
      compatible: path.join(sdkDir, 'openai-compatible.js'),
    });
    expect(result.report?.paths.zod.startsWith(path.join(REPO_ROOT, 'node_modules', 'zod'))).toBe(true);
  });

  it("the host's copies win over ones the plugin ships", () => {
    const pluginPath = path.join(root, 'plugins', 'dev', 'qtap-plugin-ships-its-own');
    for (const pkg of [['@quilltap', 'plugin-sdk'], ['zod']]) {
      const dir = path.join(pluginPath, 'node_modules', ...pkg);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: pkg.join('/'), main: 'index.js' }));
      fs.writeFileSync(path.join(dir, 'index.js'), "throw new Error('the plugin\\'s own copy was loaded');\n");
    }
    fs.writeFileSync(path.join(pluginPath, 'index.js'), PLUGIN_MODULE);

    const result = loadInChild(pluginPath);

    expect(result.error).toBeUndefined();
    expect(result.report?.paths.sdk).toBe(path.join(sdkDir, 'index.js'));
    expect(result.report?.paths.zod.startsWith(path.join(REPO_ROOT, 'node_modules', 'zod'))).toBe(true);
  });
});
