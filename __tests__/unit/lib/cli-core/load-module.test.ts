/**
 * `loadPluginModuleFile` (`lib/cli-core/plugins/load-module.ts`): a fresh load
 * re-reads the file from disk, a load that is not fresh goes through Node's
 * require cache, the lending resolver is put back after a load that throws,
 * and an ESM-transpiled export is read through `default`.
 *
 * Jest replaces Node's module system (a cleared require cache and a patched
 * `Module._resolveFilename` are invisible in-process), so the loads run in a
 * plain Node child through `tsx`, as `lent-modules.test.ts` does.
 *
 * @jest-environment node
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { readPluginExport } from '@/lib/cli-core/plugins/load-module';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const TSX = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const LOAD_MODULE = path.join(REPO_ROOT, 'lib', 'cli-core', 'plugins', 'load-module');

let root: string;

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-load-module-')));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Run a script body in a plain Node child with the load-module exports in scope; returns its JSON output. */
function runInChild(name: string, body: string): unknown {
  const runner = path.join(root, `${name}.ts`);
  fs.writeFileSync(
    runner,
    `import fs from 'fs';
import Module from 'module';
import { loadPluginModuleFile } from ${JSON.stringify(LOAD_MODULE)};
const out: Record<string, unknown> = {};
${body}
process.stdout.write(JSON.stringify(out));
`,
  );
  const child = spawnSync(TSX, [runner], { cwd: REPO_ROOT, encoding: 'utf-8', timeout: 60_000 });
  const line = child.stdout.trim().split('\n').pop() ?? '';
  try {
    return JSON.parse(line);
  } catch {
    throw new Error(`child produced no result (status ${child.status}): ${child.stdout}\n${child.stderr}`);
  }
}

describe('loadPluginModuleFile', () => {
  it('re-reads the file when fresh, and uses the require cache when not', () => {
    const file = path.join(root, 'fresh', 'index.js');
    fs.mkdirSync(path.dirname(file), { recursive: true });

    const out = runInChild(
      'fresh',
      `const file = ${JSON.stringify(file)};
fs.writeFileSync(file, 'module.exports = { version: 1 };');
out.first = (loadPluginModuleFile(file, { fresh: true }) as { version: number }).version;
fs.writeFileSync(file, 'module.exports = { version: 2 };');
out.cached = (loadPluginModuleFile(file, { fresh: false }) as { version: number }).version;
out.fresh = (loadPluginModuleFile(file, { fresh: true }) as { version: number }).version;`,
    );

    expect(out).toEqual({ first: 1, cached: 1, fresh: 2 });
  });

  it('puts the resolver back after a module that throws while loading', () => {
    const file = path.join(root, 'throws', 'index.js');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "throw new Error('fixture refuses');");

    const out = runInChild(
      'throws',
      `const before = (Module as unknown as { _resolveFilename: unknown })._resolveFilename;
try {
  loadPluginModuleFile(${JSON.stringify(file)}, { fresh: true });
  out.threw = false;
} catch (error) {
  out.threw = (error as Error).message;
}
out.restored = (Module as unknown as { _resolveFilename: unknown })._resolveFilename === before;`,
    );

    expect(out).toEqual({ threw: 'fixture refuses', restored: true });
  });
});

describe('readPluginExport', () => {
  it('reads a CommonJS export and an ESM-transpiled one through default', () => {
    const plugin = { name: 'p' };
    expect(readPluginExport({ plugin }, 'plugin')).toBe(plugin);
    expect(readPluginExport({ default: { moderationPlugin: plugin } }, 'moderationPlugin')).toBe(plugin);
    expect(readPluginExport({}, 'plugin')).toBeUndefined();
    expect(readPluginExport(null, 'plugin')).toBeUndefined();
  });
});
