/**
 * A bundled plugin loads its built `index.js` in the job child under tsx.
 *
 * The dev server runs under tsx, and the background-job child is forked with
 * the parent's `execArgv`, so it carries tsx's resolver. That resolver answers
 * a `.js` request with a sibling `.ts` when the requester is not in
 * `node_modules` and the root tsconfig sets `allowJs`. A bundled plugin keeps
 * its sources beside its bundle, so the host ran `index.ts`, whose SDK
 * imports are installed nowhere once the plugins build from the root (S2.P3):
 * the job child failed to load 16 plugins. `loadPluginModuleFile` now loads the
 * main file the manifest names, exactly.
 *
 * Jest replaces Node's module system, so this runs the real runtime: a tsx
 * parent forks a child with `execArgv: process.execArgv`, as
 * `lib/background-jobs/host/processor-host.ts` does, and the child loads
 * through `loadPluginModuleFile`.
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
const PLUGINS_DIST = path.join(REPO_ROOT, 'plugins', 'dist');

interface LoadReport {
  file: string;
  ok: boolean;
  error?: string;
  /** Every cached module from the file's directory. */
  cached: string[];
}

let root: string;

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-load-module-tsx-')));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Fork a child the way the job host does and load each file in it. */
function loadInForkedChild(files: string[]): LoadReport[] {
  const child = path.join(root, 'child.ts');
  fs.writeFileSync(
    child,
    `import path from 'path';
import { loadPluginModuleFile } from ${JSON.stringify(LOAD_MODULE)};
const reports = [];
for (const file of ${JSON.stringify(files)}) {
  const dir = path.dirname(file) + path.sep;
  try {
    loadPluginModuleFile(file, { fresh: true });
    reports.push({ file, ok: true, cached: Object.keys(require.cache).filter((k) => k.startsWith(dir)) });
  } catch (error) {
    reports.push({ file, ok: false, error: String((error as Error).message).split('\\n')[0], cached: Object.keys(require.cache).filter((k) => k.startsWith(dir)) });
  }
}
process.send!(reports);
`,
  );
  const parent = path.join(root, 'parent.ts');
  fs.writeFileSync(
    parent,
    `import { fork } from 'child_process';
const child = fork(${JSON.stringify(child)}, [], { execArgv: process.execArgv, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'advanced' });
child.on('message', (reports) => { process.stdout.write(JSON.stringify(reports)); child.kill(); });
`,
  );
  const run = spawnSync(TSX, [parent], { cwd: REPO_ROOT, encoding: 'utf-8', timeout: 120_000 });
  const line = run.stdout.trim().split('\n').pop() ?? '';
  try {
    return JSON.parse(line) as LoadReport[];
  } catch {
    throw new Error(`forked child produced no result (status ${run.status}): ${run.stdout}\n${run.stderr}`);
  }
}

describe('loadPluginModuleFile in a tsx-forked child', () => {
  it('loads the named index.js, not a sibling index.ts', () => {
    const dir = path.join(root, 'qtap-plugin-sibling');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.js'), "module.exports = { from: 'js' };");
    fs.writeFileSync(path.join(dir, 'index.ts'), "throw new Error('the TypeScript source was loaded');\n");

    const [report] = loadInForkedChild([path.join(dir, 'index.js')]);
    expect(report).toEqual({ file: path.join(dir, 'index.js'), ok: true, cached: [path.join(dir, 'index.js')] });
  });

  it('loads every bundled plugin from its built bundle', () => {
    const files = fs
      .readdirSync(PLUGINS_DIST)
      .filter((entry) => entry.startsWith('qtap-plugin-') && fs.existsSync(path.join(PLUGINS_DIST, entry, 'index.js')))
      .sort()
      .map((entry) => path.join(PLUGINS_DIST, entry, 'index.js'));
    expect(files.length).toBeGreaterThanOrEqual(17);

    const reports = loadInForkedChild(files);
    expect(reports).toEqual(files.map((file) => ({ file, ok: true, cached: [file] })));
  });
});
