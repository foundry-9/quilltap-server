/**
 * The host and its plugins share one copy of `zod`
 * (docs/developer/features/v5-0-server.md §5.8 and §9 V5; `server/externals.json`).
 *
 * `zod` ships an ES-module build and a CommonJS build, and Node keeps one
 * instance of each. The server imports the ES-module build (Vite's module
 * runner in development, the Rolldown bundle in production); a plugin is a
 * CommonJS file that `require`s it. The plugin loader lends the build the host
 * itself loaded (`hostFormat`, decided by `hostLentModuleFormat` in
 * `lib/plugins/loader.ts`), so a plugin's `require('zod')` returns the very
 * instance the host imported.
 *
 * Proved in real processes, because Jest's module registry is a copy of its
 * own. Each host loads a stand-in plugin through `loadPluginModuleFile` and
 * crosses the boundary both ways: the same `z`, a plugin's schema parsed by
 * the host, the host's schema parsed by the plugin, and `instanceof ZodError`
 * each way. The hosts are the three the app has:
 *
 * - the production server: plain Node importing an ES-module bundle of the
 *   loader (esbuild here; Rolldown in `dist/server/`), zod imported;
 * - the development server: Vite's module runner (`server/dev.mts`, no tsx),
 *   zod and the loader imported through it;
 * - the development job child: tsx, zod required.
 *
 * An ES-module host lending the CommonJS build is the control: two copies.
 * So is the same host with tsx loaded, whose `require` hook compiles the
 * ES-module build into a CommonJS copy of its own; that is why the
 * development server runs without tsx.
 */

import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'

import { hostLentModuleFormat } from '@/lib/plugins/loader'

const REPO_ROOT = process.cwd()
const LOAD_MODULE = path.join(REPO_ROOT, 'lib', 'cli-core', 'plugins', 'load-module.ts')

const PLUGIN = `
const { z, ZodError } = require('zod');
const v4 = require('zod/v4');
exports.z = z;
exports.ZodError = ZodError;
exports.v4z = v4.z;
exports.schema = z.object({ name: z.string() });
exports.parse = (schema, value) => schema.safeParse(value).success;
exports.makeError = () => { try { z.string().parse(1); } catch (error) { return error; } };
`

const probe = (hostZod: string, load: string, after = '') => `
${hostZod}
${load}
const plugin = loadPluginModuleFile(process.env.PLUGIN_MAIN, {
  fresh: true,
  appRoot: process.env.APP_ROOT,
  hostFormat: process.env.HOST_FORMAT || undefined,
});
let hostError;
try { hostZod.z.string().parse(1); } catch (error) { hostError = error; }
process.stdout.write(JSON.stringify({
  tag: Object.prototype.toString.call(hostZod),
  sameZ: plugin.z === hostZod.z,
  sameSubpath: plugin.v4z === hostZod.z,
  hostParsesPluginSchema: hostZod.z.object({ inner: plugin.schema }).safeParse({ inner: { name: 'Mira' } }).success,
  pluginParsesHostSchema: plugin.parse(hostZod.z.object({ n: hostZod.z.number() }), { n: 1 }),
  pluginErrorIsHostZodError: plugin.makeError() instanceof hostZod.ZodError,
  hostErrorIsPluginZodError: hostError instanceof plugin.ZodError,
}));
${after}
`

const ESM_HOST = probe(
  "import * as hostZod from 'zod';",
  "import { loadPluginModuleFile } from './load-module.bundle.mjs';",
)
const VITE_RUNNER_HOST = probe(
  // zod as the server's source sees it: imported by a module of the app, which
  // the runner loads from node_modules as it loads every package (a bare
  // \`runner.import('zod')\` would be run inline instead).
  `import { createServer } from 'vite';
const vite = await createServer({ configFile: ${JSON.stringify(path.join(REPO_ROOT, 'vite.config.mts'))}, logLevel: 'error' });
const runner = vite.environments.server.runner;
await runner.import('/lib/schemas/provider-kind.ts');
const hostZod = [...runner.evaluatedModules.idToModuleMap.values()].find(
  (m) => m.meta && 'externalize' in m.meta && /\\/node_modules\\/zod\\/index\\.js$/.test(m.id),
).exports;`,
  "const { loadPluginModuleFile } = await runner.import('/lib/cli-core/plugins/load-module.ts');",
  // The dev server's watcher would keep the process alive.
  'await vite.close();',
)

const COMMONJS_HOST = probe(
  "const hostZod = require('zod');",
  `const { loadPluginModuleFile } = require(${JSON.stringify(LOAD_MODULE)});`,
)

/** Prints what `checkLentModuleIdentity` finds; with IGNORE_CONDITIONS, as a Node whose resolver ignores `conditions`. */
const IDENTITY_HOST = `
import NodeModule from 'node:module';
import * as hostZod from 'zod';
import { checkLentModuleIdentity } from './load-module.bundle.mjs';
if (process.env.IGNORE_CONDITIONS) {
  const original = NodeModule._resolveFilename;
  NodeModule._resolveFilename = function (request, parent, isMain, options) {
    const rest = options ? { ...options } : undefined;
    if (rest) delete rest.conditions;
    return original.call(this, request, parent, isMain, rest);
  };
}
process.stdout.write(JSON.stringify(checkLentModuleIdentity('zod', hostZod, { appRoot: process.env.APP_ROOT, hostFormat: 'esm' })));
`

const IDENTITY_VITE_HOST = `
import { createServer } from 'vite';
const vite = await createServer({ configFile: ${JSON.stringify(path.join(REPO_ROOT, 'vite.config.mts'))}, logLevel: 'error' });
const runner = vite.environments.server.runner;
await runner.import('/lib/schemas/provider-kind.ts');
const hostZod = [...runner.evaluatedModules.idToModuleMap.values()].find(
  (m) => m.meta && 'externalize' in m.meta && /\\/node_modules\\/zod\\/index\\.js$/.test(m.id),
).exports;
const { checkLentModuleIdentity } = await runner.import('/lib/cli-core/plugins/load-module.ts');
process.stdout.write(JSON.stringify(checkLentModuleIdentity('zod', hostZod, { appRoot: process.env.APP_ROOT, hostFormat: 'esm' })));
await vite.close();
`

interface Result {
  tag: string
  sameZ: boolean
  sameSubpath: boolean
  hostParsesPluginSchema: boolean
  pluginParsesHostSchema: boolean
  pluginErrorIsHostZodError: boolean
  hostErrorIsPluginZodError: boolean
}

let dir: string
let pluginMain: string

beforeAll(() => {
  // Under the repository's node_modules, so the hosts resolve `zod` the way
  // the app does (and nothing is left in the tree: node_modules is ignored).
  const cache = path.join(REPO_ROOT, 'node_modules', '.cache')
  fs.mkdirSync(cache, { recursive: true })
  dir = fs.mkdtempSync(path.join(cache, 'qt-lent-zod-'))
  fs.mkdirSync(path.join(dir, 'plugin'))
  pluginMain = path.join(dir, 'plugin', 'index.js')
  fs.writeFileSync(pluginMain, PLUGIN)
  fs.writeFileSync(path.join(dir, 'esm-host.mjs'), ESM_HOST)
  fs.writeFileSync(path.join(dir, 'vite-runner-host.mjs'), VITE_RUNNER_HOST)
  fs.writeFileSync(path.join(dir, 'commonjs-host.cjs'), COMMONJS_HOST)
  fs.writeFileSync(path.join(dir, 'identity-host.mjs'), IDENTITY_HOST)
  fs.writeFileSync(path.join(dir, 'identity-vite-host.mjs'), IDENTITY_VITE_HOST)
  // The loader as the production server has it: bundled into an ES module.
  const esbuild = require('esbuild') as typeof import('esbuild')
  esbuild.buildSync({
    entryPoints: [LOAD_MODULE],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: path.join(dir, 'load-module.bundle.mjs'),
    logLevel: 'error',
  })
})

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

/** Runs a host script from the repository root, with tsx loaded or not. */
function run(script: string, hostFormat: string, tsx: boolean): Result {
  const out = execFileSync(process.execPath, [...(tsx ? ['--import', 'tsx'] : []), path.join(dir, script)], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, PLUGIN_MAIN: pluginMain, APP_ROOT: REPO_ROOT, HOST_FORMAT: hostFormat },
  })
  return JSON.parse(out) as Result
}

/** Runs an identity host script from the repository root and returns what it printed. */
function identity(script: string, ignoreConditions: boolean): unknown {
  const out = execFileSync(process.execPath, [path.join(dir, script)], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, APP_ROOT: REPO_ROOT, ...(ignoreConditions ? { IGNORE_CONDITIONS: '1' } : {}) },
  })
  return JSON.parse(out)
}

const ONE_COPY = {
  sameZ: true,
  sameSubpath: true,
  hostParsesPluginSchema: true,
  pluginParsesHostSchema: true,
  pluginErrorIsHostZodError: true,
  hostErrorIsPluginZodError: true,
}

describe('zod lent across the plugin boundary', () => {
  it('the production server (plain Node, ES-module bundle) lends the ES-module build: one copy, both ways', () => {
    expect(run('esm-host.mjs', 'esm', false)).toEqual({ tag: '[object Module]', ...ONE_COPY })
  }, 60000)

  it("the development server (Vite's module runner) lends the ES-module build: one copy, both ways", () => {
    expect(run('vite-runner-host.mjs', 'esm', false)).toEqual({ tag: '[object Module]', ...ONE_COPY })
  }, 60000)

  it('the development job child (tsx) lends the CommonJS build: one copy, both ways', () => {
    expect(run('commonjs-host.cjs', 'commonjs', true)).toEqual({ tag: '[object Object]', ...ONE_COPY })
  }, 60000)

  it('control: an ES-module host lending the CommonJS build gets a second copy', () => {
    const result = run('esm-host.mjs', 'commonjs', false)
    expect(result.sameZ).toBe(false)
    expect(result.sameSubpath).toBe(false)
  }, 60000)

  it('control: with tsx loaded, an ES-module host lending the ES-module build gets a second copy', () => {
    const result = run('esm-host.mjs', 'esm', true)
    expect(result.sameZ).toBe(false)
  }, 60000)

  describe("the start-up check of what plugins are lent (load-module's checkLentModuleIdentity)", () => {
    const zodFile = (name: string) => path.join(REPO_ROOT, 'node_modules', 'zod', name)

    it('holds on this Node, in the production host: an ES-module host is lent its very own copy', () => {
      expect(identity('identity-host.mjs', false)).toEqual({
        request: 'zod',
        lentPath: zodFile('index.js'),
        hostPath: zodFile('index.js'),
        identical: true,
      })
    }, 60000)

    it('holds on this Node, under the development server (Vite\'s module runner)', () => {
      expect(identity('identity-vite-host.mjs', false)).toEqual({
        request: 'zod',
        lentPath: zodFile('index.js'),
        hostPath: zodFile('index.js'),
        identical: true,
      })
    }, 60000)

    it('names both files when the resolver ignores its conditions option', () => {
      expect(identity('identity-host.mjs', true)).toEqual({
        request: 'zod',
        lentPath: zodFile('index.cjs'),
        hostPath: zodFile('index.js'),
        identical: false,
      })
    }, 60000)
  })

  it('decides the format from how the host loaded zod', () => {
    expect(hostLentModuleFormat({ [Symbol.toStringTag]: 'Module' })).toBe('esm')
    expect(hostLentModuleFormat({ z: {} })).toBe('commonjs')
  })

  it('no host code imports openai: the lent SDK is its only user, so there is one copy', () => {
    const offenders: string[] = []
    const walk = (d: string): void => {
      for (const entry of fs.readdirSync(path.join(REPO_ROOT, d), { withFileTypes: true })) {
        const rel = path.join(d, entry.name)
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(rel)
        } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
          if (/from\s+['"]openai(?:\/[^'"]*)?['"]|import\(\s*['"]openai|require\(\s*['"]openai/.test(text)) offenders.push(rel)
        }
      }
    }
    for (const root of ['lib', 'server', 'migrations']) walk(root)
    expect(offenders).toEqual([])
  })
})
