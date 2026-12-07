/**
 * Modules the host lends to plugins (#482): a plugin outside the app — at an
 * npm-installed path in the data directory, or in the dev folder — that
 * requires `zod` (or a `zod/…` subpath) gets the app's copy.
 *
 * Jest replaces Node's module system, so patching `Module._resolveFilename`
 * cannot be observed in-process. The load itself runs in a plain Node child
 * (through `tsx`, from the repository root) against plugin folders in the OS
 * temp directory, where no `node_modules` sits above them: there a plain
 * `require('zod')` can only succeed through the lent copy.
 *
 * Both loader copies lend the same set: `lib/plugins/dynamic-loader.ts` (the
 * hot-load) and the startup copy in `lib/startup/plugin-initialization.ts`,
 * which is held to the shared predicate by a source check.
 *
 * @jest-environment node
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

import { isHostLentModule, lendsHostModules } from '@/lib/plugins/dynamic-loader';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');

/** A tool plugin whose module needs the lent `zod` (root and `zod/v4`) to load. */
function zodToolModule(toolName: string): string {
  return `const { z } = require('zod');
const v4 = require('zod/v4');
const schema = z.object({ q: z.string() });
if (typeof v4.z.object !== 'function') throw new Error('zod/v4 did not resolve');
module.exports = { plugin: {
  metadata: { toolName: '${toolName}' },
  validateInput: (input) => schema.safeParse(input).success,
} };\n`;
}

let root: string;

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-lent-modules-')));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Lay out a plugin folder and load it through `loadPluginModule` in a plain Node child. */
function loadInChild(pluginPath: string, toolName: string): { ok: boolean; toolName?: string; valid?: boolean; invalid?: boolean; error?: string } {
  fs.mkdirSync(pluginPath, { recursive: true });
  fs.writeFileSync(path.join(pluginPath, 'index.js'), zodToolModule(toolName));

  const runner = path.join(root, `run-${toolName}.ts`);
  fs.writeFileSync(runner, `
import { loadPluginModule } from ${JSON.stringify(path.join(REPO_ROOT, 'lib', 'plugins', 'dynamic-loader'))};
try {
  const mod = loadPluginModule(${JSON.stringify(pluginPath)}, { name: 'fixture', main: 'index.js' } as never) as
    { plugin: { metadata: { toolName: string }; validateInput: (i: unknown) => boolean } };
  process.stdout.write(JSON.stringify({
    ok: true,
    toolName: mod.plugin.metadata.toolName,
    valid: mod.plugin.validateInput({ q: 'x' }),
    invalid: mod.plugin.validateInput({ q: 1 }),
  }));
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
    return JSON.parse(line);
  } catch {
    throw new Error(`child produced no result (status ${child.status}): ${child.stdout}\n${child.stderr}`);
  }
}

describe('the lent modules (#482)', () => {
  it('names zod and its subpaths, and not an arbitrary package', () => {
    expect(isHostLentModule('zod')).toBe(true);
    expect(isHostLentModule('zod/v4')).toBe(true);
    expect(isHostLentModule('react')).toBe(true);
    expect(isHostLentModule('react/jsx-runtime')).toBe(true);
    expect(isHostLentModule('zodiac')).toBe(false);
    expect(isHostLentModule('@quilltap/plugin-utils')).toBe(false);
  });

  it('lends to every plugin outside the app, and not to bundled ones', () => {
    expect(lendsHostModules('npm')).toBe(true);
    expect(lendsHostModules('manual')).toBe(true);
    expect(lendsHostModules('git')).toBe(true);
    expect(lendsHostModules('included')).toBe(false);
  });

  it('a plugin at an npm-installed path resolves zod and zod/v4', () => {
    const pluginPath = path.join(root, 'plugins', 'npm', 'qtap-plugin-lent', 'node_modules', 'qtap-plugin-lent');
    const result = loadInChild(pluginPath, 'lent_npm');

    expect(result).toEqual({ ok: true, toolName: 'lent_npm', valid: true, invalid: false });
  });

  it('a plugin in the dev folder resolves zod', () => {
    const pluginPath = path.join(root, 'plugins', 'dev', 'qtap-plugin-lent-dev');
    const result = loadInChild(pluginPath, 'lent_dev');

    expect(result).toEqual({ ok: true, toolName: 'lent_dev', valid: true, invalid: false });
  });

  it('the startup loader copy lends through the same predicate', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'lib', 'startup', 'plugin-initialization.ts'), 'utf-8');

    expect(source).not.toMatch(/PEER_DEPENDENCIES/);
    expect(source).toMatch(/isHostLentModule\(request\)/);
    expect(source).not.toMatch(/source === 'npm'/);
    expect(source.match(/lendsHostModules\(loadedPlugin\.source\)/g)).toHaveLength(5);
  });
});
