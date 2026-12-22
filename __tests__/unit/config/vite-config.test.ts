/**
 * The invariants of `vite.config.mts` (docs/developer/features/v5-0-server.md
 * §5.7, §5.8). The config is an ES module, which Jest's CommonJS transform
 * cannot load, so Node loads it in a child process, as Vite would, and hands
 * back what it returned for development and for a build (functions dropped),
 * and the order its `buildApp` builds the environments in. It imports nothing
 * from Vite at run time, only types.
 */

import { execFileSync } from 'child_process'
import fs from 'fs'
import { createRequire } from 'module'
import path from 'path'
import { pathToFileURL } from 'url'

import type { EnvironmentOptions, UserConfig } from 'vite'

import { listSourceFiles } from '../../helpers/source-tree'

const REPO_ROOT = path.join(__dirname, '..', '..', '..')

const SCRIPT = `
const { default: viteConfig } = await import(${JSON.stringify(pathToFileURL(path.join(REPO_ROOT, 'vite.config.mts')).href)});
const serve = viteConfig({ command: 'serve', mode: 'development' });
const build = viteConfig({ command: 'build', mode: 'production' });
const built = [];
await build.builder.buildApp({
  environments: { server: { name: 'server' }, jobChild: { name: 'jobChild' }, client: { name: 'client' } },
  build: async (environment) => { built.push(environment.name); },
});
process.stdout.write(JSON.stringify({ serve, build, built }));
`

const evaluated = JSON.parse(
  execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', SCRIPT], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  }),
) as { serve: UserConfig; build: UserConfig; built: string[] }

const { serve, build } = evaluated

const externalsFile = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'server', 'externals.json'), 'utf8')) as {
  external: { name: string }[]
}

describe('vite.config.mts — development (server/dev.mts)', () => {
  it('keeps hot reload and its WebSocket off, so a save never runs server/main.ts again', () => {
    // With HMR on, the module runner's full reload clears every module and
    // re-imports each entry point (reimportEntrypoints in Vite's
    // module-runner.js): server/main.ts, a second listener and start-up.
    expect(serve.server?.hmr).toBe(false)
    expect(serve.server?.ws).toBe(false)
  })

  it('runs in middleware mode with no app of its own and no browser client', () => {
    expect(serve.server?.middlewareMode).toBe(true)
    expect(serve.appType).toBe('custom')
    expect(Object.keys(serve.environments ?? {})).toEqual(['server'])
    expect(serve.environments?.server?.consumer).toBe('server')
  })

  it('leaves the .env files and public/ alone', () => {
    expect(serve.envDir).toBe(false)
    expect(serve.publicDir).toBe(false)
  })

  it("loads every package from node_modules (Vite's default for a server environment)", () => {
    expect(serve.environments?.server?.resolve?.external).toBeUndefined()
    expect(serve.environments?.server?.resolve?.noExternal).toBeUndefined()
  })

  describe("the watcher's ignore list, through Vite's own matcher", () => {
    // Vite hands chokidar its defaults plus ours (resolveChokidarOptions in
    // node_modules/vite/dist/node/chunks/node.js), and chokidar tests each
    // absolute path with anymatch over picomatch, `{ dot: true }`. The
    // picomatch is the one Vite itself resolves.
    const vitePicomatch = createRequire(require.resolve('vite/package.json'))('picomatch') as (
      glob: string,
      options: { dot: boolean },
    ) => (input: string) => boolean
    const ours = serve.server?.watch?.ignored as string[]
    const viteDefaults = ['**/.git/**', '**/node_modules/**', '**/test-results/**', `${REPO_ROOT}/node_modules/.vite/**`]
    const matchers = [...viteDefaults, ...ours].map((glob) => {
      const test = vitePicomatch(glob, { dot: true })
      return (input: string) => input === glob || test(input)
    })
    const isIgnored = (absolute: string) => matchers.some((matches) => matches(absolute))

    /** Every file under `dir` git tracks or would add, and every directory above one, as absolute paths. */
    function entriesUnder(dir: string): string[] {
      const files = listSourceFiles({ roots: [dir], includeTests: true, extensions: [''] })
      const dirs = new Set<string>()
      for (const rel of files) {
        for (let d = path.posix.dirname(rel); d !== '.' && d !== ''; d = path.posix.dirname(d)) dirs.add(d)
      }
      return [...files, ...dirs].map((rel) => path.join(REPO_ROOT, rel))
    }

    it('anchors every pattern to the repository root, so no nested directory of the same name is hidden', () => {
      for (const glob of ours) {
        expect(glob.startsWith(`${REPO_ROOT}/`)).toBe(true)
      }
    })

    it.each(['lib', 'server', 'migrations'])('ignores nothing under %s/', (dir) => {
      const entries = entriesUnder(dir)
      expect(entries.length).toBeGreaterThan(0)
      expect(entries.filter(isIgnored)).toEqual([])
    })

    it.each([
      'node_modules', '.next', '.donor', 'logs', 'dist', '.git', '.claude', 'docs', '__tests__',
      'app', 'components', 'hooks', 'plugins', 'packages', 'public', 'coverage', 'website',
      'web', '.angular',
    ])('ignores the top-level %s/ and what is in it', (dir) => {
      expect(isIgnored(path.join(REPO_ROOT, dir))).toBe(true)
      expect(isIgnored(path.join(REPO_ROOT, dir, 'nested', 'file.ts'))).toBe(true)
    })
  })

  it('resolves the @/ alias from tsconfig.json', () => {
    expect(serve.resolve?.tsconfigPaths).toBe(true)
  })
})

describe('vite.config.mts — production (vite build --app)', () => {
  const env = (name: 'server' | 'jobChild'): EnvironmentOptions => {
    const found = build.environments?.[name]
    if (!found) throw new Error(`no ${name} environment`)
    return found
  }

  it('builds two server environments', () => {
    expect(Object.keys(build.environments ?? {})).toEqual(['server', 'jobChild'])
  })

  it.each(['server', 'jobChild'] as const)('%s: ES modules, not minified, with source maps, into dist/server', (name) => {
    const b = env(name).build!
    expect(env(name).consumer).toBe('server')
    expect(b.outDir).toBe('dist/server')
    expect(b.ssr).toBe(true)
    expect(b.minify).toBe(false)
    expect(b.sourcemap).toBe(true)
    const output = b.rolldownOptions?.output as { format?: string; entryFileNames?: string }
    expect(output.format).toBe('esm')
    expect(output.entryFileNames).toBe('[name].mjs')
    const input = b.rolldownOptions?.input as Record<string, string>
    expect(input).toEqual(
      name === 'server'
        ? { main: path.join(REPO_ROOT, 'server/main.ts') }
        : { 'child-entry': path.join(REPO_ROOT, 'lib/background-jobs/child/child-entry.ts') },
    )
  })

  it('clears dist/server for the server and adds the job child to it', () => {
    expect(env('server').build?.emptyOutDir).toBe(true)
    expect(env('jobChild').build?.emptyOutDir).toBe(false)
  })

  it.each(['server', 'jobChild'] as const)('%s: bundles everything but the one external list', (name) => {
    expect(env(name).resolve?.noExternal).toBe(true)
    expect(env(name).resolve?.external).toEqual(externalsFile.external.map((e) => e.name))
  })

  it('copies no public/ folder into the output', () => {
    expect(build.publicDir).toBe(false)
  })

  it('builds the server, then the job child, and nothing else', () => {
    expect(evaluated.built).toEqual(['server', 'jobChild'])
  })
})
