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

  /** Bundle load-module for plain Node: tsx's resolver hides Node's own lookup caches. */
  let plainBundle: string | undefined;
  function runInPlainNode(name: string, steps: string[], setup = ''): unknown {
    if (!plainBundle) {
      const outfile = path.join(root, 'load-module-plain.cjs');
      const built = spawnSync(
        path.join(REPO_ROOT, 'node_modules', '.bin', 'esbuild'),
        [`${LOAD_MODULE}.ts`, '--bundle', '--platform=node', '--format=cjs', `--outfile=${outfile}`],
        { cwd: REPO_ROOT, encoding: 'utf-8', timeout: 60_000 },
      );
      expect(built.status).toBe(0);
      plainBundle = outfile;
    }
    const runner = path.join(root, `${name}.cjs`);
    fs.writeFileSync(
      runner,
      `const fs = require('fs');
const path = require('path');
const { loadPluginModuleFile, checkHeldFiles } = require(${JSON.stringify(plainBundle)});
const out = {};
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const appRoot = ${JSON.stringify(REPO_ROOT)};
const held = new Map();
/** Load the plugin's main file afresh; returns what it exports and which files are stale. */
const load = (dir) => {
  let value;
  let failure;
  try {
    value = loadPluginModuleFile(dir + '/index.js', { fresh: true, pluginDir: dir, appRoot }).value;
  } catch (error) {
    failure = { error };
    value = 'failed';
  }
  const stale = checkHeldFiles(dir + '/index.js', dir, held, failure).map((file) => path.relative(fs.realpathSync(dir), file));
  return { value, stale };
};
${setup}
const steps = [${steps.map((step) => `() => {\n${step}\n}`).join(',\n')}];
// Node remembers every stat until the outermost script has run, so each step
// runs on its own, as a server's loads do.
const next = () => {
  const step = steps.shift();
  if (!step) return process.stdout.write(JSON.stringify(out));
  step();
  setImmediate(next);
};
setImmediate(next);
`,
    );
    const child = spawnSync(process.execPath, ['--no-warnings', runner], { cwd: REPO_ROOT, encoding: 'utf-8', timeout: 60_000 });
    expect(child.stderr).toBe('');
    return JSON.parse(child.stdout);
  }

  it('loads the new folder when a development link is pointed at another one (#1074)', () => {
    const base = path.join(root, 'relinked');
    const setup = `const base = ${JSON.stringify(base)};
const link = base + '/qtap-plugin-relinked';
for (const name of ['a', 'b']) {
  put(base + '/' + name + '/lib/inner.js', 'module.exports = "' + name + '";');
  put(base + '/' + name + '/index.js', 'exports.value = ["' + name + '", require("./lib/inner.js"), typeof require("zod").z.object, typeof require("@quilltap/plugin-sdk")];');
  put(base + '/' + name + '/handler.js', 'exports.value = ["' + name + '", require("./lib/inner.js")];');
}
const point = (to) => {
  fs.rmSync(link, { force: true });
  fs.symlinkSync(base + '/' + to, link, 'dir');
};
const handler = () => loadPluginModuleFile(link + '/handler.js', { fresh: true, appRoot }).value;`;
    const out = runInPlainNode(
      'relinked',
      [
        `point('a'); out.first = load(link).value; out.firstHandler = handler();`,
        `point('b'); out.second = load(link).value; out.secondHandler = handler();`,
        `point('a'); out.back = load(link).value; out.backHandler = handler();`,
      ],
      setup,
    );

    const lent = ['function', 'object'];
    expect(out).toEqual({
      first: ['a', 'a', ...lent],
      firstHandler: ['a', 'a'],
      second: ['b', 'b', ...lent],
      secondHandler: ['b', 'b'],
      back: ['a', 'a', ...lent],
      backHandler: ['a', 'a'],
    });
  });

  it('loads the new folder of a re-pointed link under tsx too (#1074)', () => {
    const base = path.join(root, 'relinked-tsx');
    fs.mkdirSync(base);

    const out = runInChild(
      'relinked-tsx',
      `${TWO_FILES}
const base = ${JSON.stringify(base)};
const link = base + '/qtap-plugin-relinked';
write(base + '/a', 1);
write(base + '/b', 2);
// A plugin's source beside its build is not what runs.
fs.writeFileSync(base + '/b/index.ts', 'throw new Error("the source ran");');
fs.symlinkSync(base + '/a', link, 'dir');
out.first = load(link, link);
fs.rmSync(link);
fs.symlinkSync(base + '/b', link, 'dir');
out.second = load(link, link);`,
    );

    expect(out).toEqual({ first: { main: 1, inner: 1 }, second: { main: 2, inner: 2 } });
  });

  describe('checkHeldFiles (#1074)', () => {
    const setupFor = (name: string): string => `const dir = ${JSON.stringify(path.join(root, name))};`;

    it('names a changed ES module, at any depth, until it is put back', () => {
      const out = runInPlainNode(
        'held-esm',
        [
          `put(dir + '/index.js', 'exports.value = require("./lib/engine.mjs").value;');
put(dir + '/lib/engine.mjs', 'export { value } from "./gear.mjs";');
put(dir + '/lib/gear.mjs', 'export const value = 1;');
put(dir + '/eslint.config.mjs', 'export default 1;');
out.first = load(dir);`,
          `put(dir + '/lib/gear.mjs', 'export const value = 2;'); out.changed = load(dir);`,
          `out.again = load(dir);`,
          `put(dir + '/lib/gear.mjs', 'export const value = 1;'); put(dir + '/eslint.config.mjs', 'export default 2;'); out.back = load(dir);`,
          `put(dir + '/index.js', 'exports.value = 5;'); put(dir + '/lib/gear.mjs', 'export const value = 3;'); out.unused = load(dir);`,
        ],
        setupFor('held-esm-plugin'),
      );

      const stale = { value: 1, stale: ['lib/gear.mjs'] };
      expect(out).toEqual({
        first: { value: 1, stale: [] },
        changed: stale,
        again: stale,
        back: { value: 1, stale: [] },
        unused: { value: 5, stale: [] },
      });
    });

    it('names the main file of a plugin whose package.json says "type": "module"', () => {
      const out = runInPlainNode(
        'held-type',
        [
          `put(dir + '/package.json', '{"type":"module","version":"1.0.0"}');
put(dir + '/index.js', 'export const value = 1;');
out.first = load(dir);`,
          `put(dir + '/package.json', '{"type":"module","version":"1.0.1"}');
put(dir + '/index.js', 'export const value = 2;');
out.changed = load(dir);`,
        ],
        setupFor('held-type-plugin'),
      );

      expect(out).toEqual({ first: { value: 1, stale: [] }, changed: { value: 1, stale: ['index.js'] } });
    });

    it('names a nested package.json whose main changed, not one whose version did', () => {
      const manifest = `dir + '/node_modules/cog/package.json'`;
      const out = runInPlainNode(
        'held-manifest',
        [
          `put(dir + '/package.json', '{"version":"1.0.0","main":"index.js"}');
put(dir + '/index.js', 'exports.value = require("cog");');
put(${manifest}, '{"version":"1.0.0","main":"x.js"}');
put(dir + '/node_modules/cog/x.js', 'module.exports = "x";');
put(dir + '/node_modules/cog/y.js', 'module.exports = "y";');
out.first = load(dir);`,
          `put(dir + '/package.json', '{"version":"1.0.1","main":"./index.js"}');
put(${manifest}, '{"version":"1.0.1","main":"x.js"}');
out.versionOnly = load(dir);`,
          `put(${manifest}, '{"version":"2.0.0","main":"y.js"}'); out.changed = load(dir);`,
          `fs.rmSync(dir + '/node_modules/cog/x.js'); out.removed = load(dir);`,
        ],
        setupFor('held-manifest-plugin'),
      );

      const stale = ['node_modules/cog/package.json'];
      expect(out).toEqual({
        first: { value: 'x', stale: [] },
        versionOnly: { value: 'x', stale: [] },
        changed: { value: 'x', stale },
        removed: { value: 'failed', stale },
      });
    });

    it('after a failed load, names a module that ran, not one Node reads again', () => {
      const out = runInPlainNode(
        'held-failed',
        [
          `put(dir + '/index.js', 'exports.value = require("./lib/a.js");');
put(dir + '/lib/a.js', 'module.exports = require("./b.mjs").value;');
put(dir + '/lib/b.mjs', 'export const value = ;');
out.syntax = load(dir);`,
          `put(dir + '/lib/b.mjs', 'throw new Error("jammed"); export const value = 1;'); out.throws = load(dir);`,
          `put(dir + '/lib/b.mjs', 'export const value = 2;'); out.mended = load(dir);`,
        ],
        setupFor('held-failed-plugin'),
      );

      expect(out).toEqual({
        syntax: { value: 'failed', stale: [] },
        throws: { value: 'failed', stale: [] },
        mended: { value: 'failed', stale: ['lib/b.mjs'] },
      });
    });

    it('names the CommonJS and JSON files an ES module loaded, and what those required', () => {
      const files = ['g.js', 'g.cjs', 'g.json', 'deep.js'];
      const write = (version: number): string => `put(dir + '/lib/g.js', 'module.exports = ${version};');
put(dir + '/lib/g.cjs', 'module.exports = require("./deep");// ${version}');
put(dir + '/lib/g.json', '{"v":${version}}');
put(dir + '/lib/deep.js', 'module.exports = ${version};');
put(dir + '/plain.js', 'module.exports = ${version};');`;
      const out = runInPlainNode(
        'held-from-esm',
        [
          `put(dir + '/index.js', 'exports.value = [...require("./lib/e.mjs").value, require("./lib/g.js"), require("./plain.js")];');
put(dir + '/lib/e.mjs', 'import a from "./g.js"; import b from "./g.cjs"; import c from "./g.json" with { type: "json" }; export const value = [a, b, c.v];');
${write(1)}
out.first = load(dir);`,
          `${write(2)} out.changed = load(dir);`,
          `out.again = load(dir);`,
          `${write(1)} out.back = load(dir);`,
        ],
        setupFor('held-from-esm-plugin'),
      );

      const stale = files.map((file) => `lib/${file}`).sort();
      expect(out).toEqual({
        first: { value: [1, 1, 1, 1, 1], stale: [] },
        changed: { value: [1, 1, 1, 2, 2], stale },
        again: { value: [1, 1, 1, 2, 2], stale },
        back: { value: [1, 1, 1, 1, 1], stale: [] },
      });
    });

    it('names a .cjs file imported by a plugin whose package.json says "type": "module"', () => {
      const out = runInPlainNode(
        'held-type-cjs',
        [
          `put(dir + '/package.json', '{"type":"module"}');
put(dir + '/index.js', 'import g from "./g.cjs"; export const value = g;');
put(dir + '/g.cjs', 'module.exports = 1;');
out.first = load(dir);`,
          `put(dir + '/g.cjs', 'module.exports = 2;'); out.changed = load(dir);`,
        ],
        setupFor('held-type-cjs-plugin'),
      );

      expect(out).toEqual({ first: { value: 1, stale: [] }, changed: { value: 1, stale: ['g.cjs'] } });
    });

    it('names nothing for a CommonJS build that tags its exports as a module', () => {
      const build = (version: number): string =>
        `put(dir + '/index.js', 'Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" }); exports.value = ${version};');`;
      const out = runInPlainNode(
        'held-tagged',
        [`${build(1)} out.first = load(dir);`, `${build(2)} out.second = load(dir);`],
        setupFor('held-tagged-plugin'),
      );

      expect(out).toEqual({ first: { value: 1, stale: [] }, second: { value: 2, stale: [] } });
    });

    it('names nothing for a plugin of CommonJS files', () => {
      const out = runInPlainNode(
        'held-none',
        [
          `put(dir + '/index.js', 'exports.value = require("./inner.js");'); put(dir + '/inner.js', 'module.exports = 1;'); out.first = load(dir);`,
          `put(dir + '/inner.js', 'module.exports = 2;'); out.second = load(dir);`,
        ],
        setupFor('held-none-plugin'),
      );

      expect(out).toEqual({ first: { value: 1, stale: [] }, second: { value: 2, stale: [] } });
    });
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
