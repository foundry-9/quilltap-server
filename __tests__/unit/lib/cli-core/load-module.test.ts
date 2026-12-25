/**
 * `loadPluginModuleFile` (`lib/cli-core/plugins/load-module.ts`): a fresh load
 * re-reads the file from disk, a load that is not fresh goes through Node's
 * require cache, the lending resolver is put back after a load that throws,
 * and an ESM-transpiled export is read through `default`.
 *
 * Jest replaces Node's module system (a cleared require cache and a patched
 * `Module._resolveFilename` are invisible in-process), so the loads run in a
 * plain Node child through `tsx`, as `lent-modules.test.ts` does.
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

  /** Child-side helpers: write a two-file plugin at one version, and load its main file. */
  const TWO_FILES = `const write = (dir: string, version: number) => {
  fs.mkdirSync(dir + '/lib', { recursive: true });
  fs.writeFileSync(dir + '/lib/inner.js', 'module.exports = { version: ' + version + ' };');
  fs.writeFileSync(dir + '/index.js', 'module.exports = { main: ' + version + ', inner: require("./lib/inner.js").version };');
};
const load = (dir: string, pluginDir?: string) => loadPluginModuleFile(dir + '/index.js', { fresh: true, pluginDir });
`;

  it('re-reads the files the main file requires when given the plugin folder (#951)', () => {
    const base = path.join(root, 'two-files');
    fs.mkdirSync(base);

    const out = runInChild(
      'two-files',
      `${TWO_FILES}
const dir = ${JSON.stringify(path.join(base, 'qtap-plugin-a'))};
const neighbor = ${JSON.stringify(path.join(base, 'qtap-plugin-ab'))};
write(dir, 1);
write(neighbor, 1);
out.first = load(dir, dir);
load(neighbor, neighbor);
write(dir, 2);
write(neighbor, 2);
out.second = load(dir, dir);
// The neighbor's folder name only starts like the plugin's: it was not dropped.
out.neighbor = (Module.createRequire(neighbor + '/index.js')('./index.js') as { main: number }).main;
// Without the folder only the named file is read afresh.
write(dir, 3);
out.fileOnly = load(dir);`,
    );

    expect(out).toEqual({
      first: { main: 1, inner: 1 },
      second: { main: 2, inner: 2 },
      neighbor: 1,
      fileOnly: { main: 3, inner: 2 },
    });
  });

  it('re-reads the inner files of a plugin reached through a link', () => {
    const base = path.join(root, 'linked');
    fs.mkdirSync(base);

    const out = runInChild(
      'linked',
      `${TWO_FILES}
const dir = ${JSON.stringify(path.join(base, 'source'))};
const link = ${JSON.stringify(path.join(base, 'qtap-plugin-linked'))};
write(dir, 1);
fs.symlinkSync(dir, link, 'dir');
out.first = load(link, link);
write(dir, 2);
out.second = load(link, link);`,
    );

    expect(out).toEqual({ first: { main: 1, inner: 1 }, second: { main: 2, inner: 2 } });
  });

  it('finds an inner module the new version moved to another file', () => {
    const base = path.join(root, 'moved');
    fs.mkdirSync(base);
    // Plain Node, not tsx, whose resolver hides the lookup cache this is about.
    const bundle = path.join(base, 'load-module.cjs');
    const built = spawnSync(
      path.join(REPO_ROOT, 'node_modules', '.bin', 'esbuild'),
      [`${LOAD_MODULE}.ts`, '--bundle', '--platform=node', '--format=cjs', `--outfile=${bundle}`],
      { cwd: REPO_ROOT, encoding: 'utf-8', timeout: 60_000 },
    );
    expect(built.status).toBe(0);
    const runner = path.join(base, 'runner.cjs');
    fs.writeFileSync(
      runner,
      `const fs = require('fs');
const { loadPluginModuleFile } = require('./load-module.cjs');
const dir = ${JSON.stringify(path.join(base, 'qtap-plugin-moved'))};
const load = () => loadPluginModuleFile(dir + '/index.js', { fresh: true, pluginDir: dir }).version;
fs.mkdirSync(dir + '/lib', { recursive: true });
fs.writeFileSync(dir + '/index.js', 'module.exports = require("./lib/inner");');
fs.writeFileSync(dir + '/lib/inner.js', 'module.exports = { version: 1 };');
const first = load();
fs.rmSync(dir + '/lib/inner.js');
fs.mkdirSync(dir + '/lib/inner');
fs.writeFileSync(dir + '/lib/inner/index.js', 'module.exports = { version: 2 };');
// Node remembers every stat until the outermost script has run, so the second
// load waits for that, as a server's would.
setImmediate(() => process.stdout.write(JSON.stringify({ first, second: load() })));
`,
    );

    const child = spawnSync(process.execPath, [runner], { cwd: REPO_ROOT, encoding: 'utf-8', timeout: 60_000 });

    expect(child.stderr).toBe('');
    expect(JSON.parse(child.stdout)).toEqual({ first: 1, second: 2 });
  });

  it('drops the plugin\'s own dependencies, and keeps lent modules and what its links lead to', () => {
    const base = path.join(root, 'kept');
    fs.mkdirSync(base);

    const out = runInChild(
      'kept',
      `const dir = ${JSON.stringify(path.join(base, 'qtap-plugin-kept'))};
const shared = ${JSON.stringify(path.join(base, 'shared-package'))};
const pkg = (at: string) => {
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(at + '/index.js', 'module.exports = {};');
};
pkg(dir + '/node_modules/own-dependency');
pkg(dir + '/node_modules/@quilltap/plugin-sdk');
pkg(shared);
fs.symlinkSync(shared, dir + '/node_modules/shared-package', 'dir');
fs.writeFileSync(
  dir + '/index.js',
  'module.exports = { zod: require("zod"), sdk: require("@quilltap/plugin-sdk"), shared: require("shared-package"), own: require("own-dependency") };',
);
// The SDK is lent from the plugin's own folder, as 'quilltap plugins validate' does.
const load = () =>
  loadPluginModuleFile(dir + '/index.js', { fresh: true, pluginDir: dir, sdkFrom: 'node-modules', appRoot: dir }) as Record<string, unknown>;
fs.symlinkSync(${JSON.stringify(path.join(REPO_ROOT, 'node_modules', 'zod'))}, dir + '/node_modules/zod', 'dir');
const first = load();
const second = load();
for (const name of Object.keys(first)) out[name] = first[name] === second[name];`,
    );

    expect(out).toEqual({ zod: true, sdk: true, shared: true, own: false });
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
