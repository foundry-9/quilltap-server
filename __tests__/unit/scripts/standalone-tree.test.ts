/**
 * The shipped tree's scripts (docs/developer/features/v5-0-server.md §5.9):
 * which packages a production install gives it, and what the portability check
 * refuses. The real build, staging and start are CI's Build and Start check
 * jobs; here each rule is shown on a small tree.
 *
 * The scripts are ES modules that read import.meta.url, so they run in a plain
 * Node child, as in typecheck-tests.test.ts.
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'

const REPO_ROOT = path.resolve(__dirname, '../../..')
const url = (file: string): string => JSON.stringify(pathToFileURL(path.join(REPO_ROOT, 'scripts', file)).href)

function run<T>(body: string): T {
  const program = `
    import * as tree from ${url('lib/standalone-tree.mjs')}
    import * as assertion from ${url('assert-standalone-portable.mjs')}
    const attempt = (fn) => { try { return fn() } catch (error) { return { error: error.message } } }
    process.stdout.write(JSON.stringify(${body}))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { cwd: REPO_ROOT, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`child failed: ${result.stderr}`)
  return JSON.parse(result.stdout) as T
}

let work: string

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'quilltap-standalone-tree-'))
})

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true })
})

function write(file: string, content: string | Buffer = 'x'): void {
  const full = path.join(work, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
}

function writePackage(at: string, manifest: Record<string, unknown>): void {
  write(`${at}/package.json`, JSON.stringify(manifest))
}

describe('installedClosure', () => {
  interface Entry { name: string; version: string; path: string }
  const closure = (names: string[], options = {}): Entry[] | { error: string } =>
    run(`attempt(() => tree.installedClosure(${JSON.stringify(work)}, ${JSON.stringify(names)}, ${JSON.stringify(options)}))`)

  beforeEach(() => {
    writePackage('node_modules/a', { version: '1.0.0', dependencies: { b: '^2.0.0' }, optionalDependencies: { 'a-linux': '1', 'a-darwin': '1' } })
    writePackage('node_modules/a/node_modules/b', { version: '2.0.0' })
    writePackage('node_modules/b', { version: '1.0.0', dependencies: { c: '1' } })
    writePackage('node_modules/c', { version: '1.0.0', dependencies: { a: '1' } })
    writePackage('node_modules/a-darwin', { version: '1.0.0' })
  })

  it('resolves each dependency from the package that asks for it', () => {
    // a's own nested b@2 needs nothing; the root's b@1, which needs c, is not a's.
    expect(closure(['a'])).toEqual([
      { name: 'a', version: '1.0.0', path: 'node_modules/a' },
      { name: 'b', version: '2.0.0', path: 'node_modules/a/node_modules/b' },
    ])
  })

  it('takes the platform packages that are installed only when asked', () => {
    expect(closure(['a'], { platformPackages: true })).toEqual(
      expect.arrayContaining([{ name: 'a-darwin', version: '1.0.0', path: 'node_modules/a-darwin' }]),
    )
    expect(JSON.stringify(closure(['a'], { platformPackages: true }))).not.toContain('a-linux')
  })

  it('leaves out a skipped package with what only it needs, and survives a cycle', () => {
    expect((closure(['b']) as Entry[]).map((entry) => entry.path)).toEqual([
      'node_modules/a',
      'node_modules/a/node_modules/b',
      'node_modules/b',
      'node_modules/c',
    ])
    expect((closure(['b'], { skip: ['c'] }) as Entry[]).map((entry) => entry.path)).toEqual(['node_modules/b'])
  })

  it('fails on a dependency that is not installed', () => {
    fs.rmSync(path.join(work, 'node_modules/c'), { recursive: true })
    expect(closure(['b'])).toEqual({ error: expect.stringContaining('c, needed by b, is not installed') })
  })
})

describe('shipsPackageFile', () => {
  const ships = (file: string, files?: string[]): boolean =>
    run(`tree.shipsPackageFile(${JSON.stringify(file)}, ${JSON.stringify(files) ?? 'undefined'})`)

  it('drops declarations, source maps and what a native build leaves beside its result', () => {
    expect(['index.js', 'build/Release/pty.node', 'build/Release/spawn-helper', 'build/compress_binding.js'].map((file) => ships(file))).toEqual([true, true, true, true])
    expect(['index.d.ts', 'index.js.map', 'build/Makefile', 'build/config.gypi', 'build/pty.target.mk', 'build/Release/obj.target/pty.o'].map((file) => ships(file))).toEqual([false, false, false, false, false, false])
  })

  it("narrows to an entry's `files`", () => {
    const files = ['**/*.js', '**/package.json']
    expect(['lib/a.js', 'package.json', 'lib/a.mjs', 'README.md'].map((file) => ships(file, files))).toEqual([true, true, false, false])
  })
})

describe('copyAppFiles', () => {
  it('leaves source maps behind', () => {
    const { APP_FILES } = run<{ APP_FILES: Array<{ path: string }> }>('({ APP_FILES: tree.APP_FILES })')
    for (const { path: at } of APP_FILES) write(at.endsWith('.md') ? `from/${at}` : `from/${at}/1.0.0.md`)
    write('from/public/lib.js')
    write('from/public/lib.js.map')
    run(`tree.copyAppFiles(${JSON.stringify(path.join(work, 'to'))}, ${JSON.stringify(path.join(work, 'from'))}) ?? null`)
    expect(['lib.js', 'lib.js.map'].map((file) => fs.existsSync(path.join(work, 'to/public', file)))).toEqual([true, false])
  })
})

describe('assert-standalone-portable', () => {
  const problems = (): string[] => run(`assertion.findProblems(${JSON.stringify(work)})`)

  /** The smallest tree the check passes: every required file, and each external as its real manifest. */
  beforeEach(() => {
    const layout = run<{ files: string[]; packages: string[]; locates: string[] }>(`(() => {
      const externals = tree.readExternals()
      return {
        files: [
          ...tree.BUILT_FILES.serverBundle,
          ...tree.APP_FILES.flatMap(({ path, requires }) => requires ? requires.map((file) => path + '/' + file) : [path.endsWith('.md') ? path : path + '/1.0.0.md']),
        ],
        packages: [
          'node_modules/next',
          ...tree.installedClosure(tree.PROJECT_ROOT, tree.closureExternals(externals), { skip: tree.launcherSupplied(externals) }).map((entry) => entry.path),
        ],
        locates: externals.external.flatMap((entry) => entry.locates ?? []),
      }
    })()`)
    for (const file of layout.files) write(file)
    for (const at of layout.packages) write(`${at}/package.json`, fs.readFileSync(path.join(REPO_ROOT, at, 'package.json')))
    for (const file of layout.locates) write(`node_modules/${file}`)
    write('server.js')
    write('package.json', '{}')
    write('web/index.html', '<link rel="stylesheet" href="styles-AB12CD34.css"><script src="main-AB12CD34.js" type="module"></script>')
    write('web/styles-AB12CD34.css')
    write('web/main-AB12CD34.js')
    write('.next/BUILD_ID')
    write('.next/server/app.js')
    write('.next/static/app.js')
    write('.next/required-server-files.json', JSON.stringify({ appDir: '/home/runner/work/quilltap' }))
    write('plugins/dist/qtap-plugin-x/manifest.json', JSON.stringify({ main: 'index.js' }))
    write('plugins/dist/qtap-plugin-x/index.js')
  })

  it('passes a complete tree', () => {
    expect(problems()).toEqual([])
  })

  const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(14), Buffer.from([0x3e, 0]), Buffer.alloc(16)])

  it.each<[string, () => void, string]>([
    ['a native binary in the pages (bug 90)', () => write('.next/node_modules/better-sqlite3-abc/better_sqlite3.node', elf), 'Linux ELF (x86-64)'],
    ["a native binary under another package's name, whatever its extension", () => write('node_modules/sharp/lib/libvips.so.42', elf), 'node_modules/sharp/lib/libvips.so.42 is a native binary'],
    ['a symbolic link', () => fs.symlinkSync('/tmp', path.join(work, 'node_modules', 'linked')), 'node_modules/linked is a symbolic link'],
    ["a source map in the server's bundle", () => write('dist/server/chunks/a.mjs.map', '{}'), 'dist/server/chunks/a.mjs.map is a source map'],
    ["a source map in the pages", () => write('.next/static/app.js.map', '{}'), '.next/static/app.js.map is a source map'],
    ['an environment file', () => write('.env.local'), '.env.local is an environment file'],
    ["the build machine's folder in the server's bundle", () => write('dist/server/chunks/a.mjs', `const at = "${REPO_ROOT}/lib/a.ts"`), 'dist/server/chunks/a.mjs names a folder of the build machine'],
    ["another build machine's folder", () => write('node_modules/sharp/a.js', '"/home/runner/work/quilltap/x"'), 'node_modules/sharp/a.js names a folder of the build machine'],
    ['a file URL of the build machine in a page', () => write('.next/server/app.js', `createRequire("${pathToFileURL(REPO_ROOT).href}/node_modules/pdfjs-dist/a.mjs")`), '.next/server/app.js names a folder of the build machine'],
    ['no job child', () => fs.rmSync(path.join(work, 'dist/server/child-entry.mjs')), 'dist/server/child-entry.mjs is missing'],
    ['a chunk that is not there', () => write('dist/server/main.mjs', 'import { a } from "./chunks/gone.mjs";\n'), 'dist/server/chunks/gone.mjs is missing: imported by dist/server/main.mjs'],
    ['a package outside server/externals.json', () => write('dist/server/main.mjs', 'import fs from "node:fs";\nimport { z } from "zod";\nimport x from "left-pad";\n'), 'dist/server/main.mjs imports left-pad'],
    ['no Angular app', () => fs.rmSync(path.join(work, 'web'), { recursive: true }), 'web/index.html is missing: the default UI'],
    ['an Angular page without its script', () => fs.rmSync(path.join(work, 'web/main-AB12CD34.js')), 'web/main-AB12CD34.js is missing: named by web/index.html'],
    ['no help pages', () => fs.rmSync(path.join(work, 'help'), { recursive: true }), 'help is missing'],
    ["a plugin without its main file", () => fs.rmSync(path.join(work, 'plugins/dist/qtap-plugin-x/index.js')), 'plugins/dist/qtap-plugin-x/index.js is missing'],
    ['an external that is not there', () => fs.rmSync(path.join(work, 'node_modules/fontkit'), { recursive: true }), 'node_modules/fontkit is missing'],
    ['a package an external needs', () => fs.rmSync(path.join(work, 'node_modules/fflate'), { recursive: true }), 'fflate, needed by'],
    ['a file a package opens for itself', () => fs.rmSync(path.join(work, 'node_modules/unicode-properties/data.trie')), 'node_modules/unicode-properties/data.trie is missing: fontkit opens it'],
    ["the SQLite driver, which is the launcher's to supply", () => writePackage('node_modules/better-sqlite3', { version: '13.0.0' }), 'node_modules/better-sqlite3 is in the tree'],
  ])('refuses %s', (_name, spoil, expected) => {
    spoil()
    expect(problems().join('\n')).toContain(expected)
  })
})
