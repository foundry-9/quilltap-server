/**
 * `server/externals.json`: what the server's production build keeps external,
 * and what must ship beside it (docs/developer/features/v5-0-server.md §5.8,
 * §5.9).
 *
 * Everything pure JavaScript is bundled into `dist/server/`; an external is
 * loaded from the shipped tree's `node_modules` at run time, so it and every
 * package it needs must be there, or the tarball and the Docker image fail
 * where development keeps working. The closure is computed as the staging does
 * (`installedClosure` in scripts/lib/standalone-tree.mjs), from the installed
 * packages, and compared with the one the file records, so an update that
 * changes it (fontkit 3 added fflate and dropped five packages) fails here.
 */

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'

const REPO_ROOT = path.join(__dirname, '..', '..', '..')

interface ExternalEntry {
  name: string
  ship: 'closure' | 'next-standalone'
  reason: string
  files?: string[]
  supplied?: 'launcher'
  locates?: string[]
}

const externals = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'server', 'externals.json'), 'utf8')) as {
  external: ExternalEntry[]
  closure: string[]
}
const nextConfig = require(path.join(REPO_ROOT, 'next.config.js'))
const rootPackage = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>
}

function manifestOf(name: string): { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> } {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'node_modules', name, 'package.json'), 'utf8'))
}

/** What the staging would ship from this checkout's node_modules: package names. */
function installedClosureNames(): string[] {
  const treeModule = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'standalone-tree.mjs')).href
  const program = `
    import { closureExternals, installedClosure, readExternals } from ${JSON.stringify(treeModule)}
    process.stdout.write(JSON.stringify(installedClosure(${JSON.stringify(REPO_ROOT)}, closureExternals(readExternals()))))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { cwd: REPO_ROOT, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`child failed: ${result.stderr}`)
  return [...new Set((JSON.parse(result.stdout) as Array<{ name: string }>).map((entry) => entry.name))].sort()
}

describe('server/externals.json', () => {
  it('gives every external a reason and a way to ship', () => {
    for (const entry of externals.external) {
      expect({ name: entry.name, reason: entry.reason.trim().length > 20 }).toEqual({ name: entry.name, reason: true })
      expect(['closure', 'next-standalone']).toContain(entry.ship)
    }
    const names = externals.external.map((e) => e.name)
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([])
  })

  it('keeps the natives, the file-locating packages and the lent packages external', () => {
    expect(externals.external.map((e) => e.name)).toEqual(
      expect.arrayContaining([
        'better-sqlite3',
        'sharp',
        'node-pty',
        '@napi-rs/canvas',
        'pdfjs-dist',
        'fontkit',
        'wawoff2',
        'zod',
        'openai',
        'next',
      ]),
    )
  })

  it('records the whole run-time closure of what it ships', () => {
    expect([...externals.closure].sort()).toEqual(installedClosureNames())
    expect(externals.closure).toEqual([...externals.closure].sort())
    expect(externals.closure).toEqual(expect.arrayContaining(['fontkit', 'fflate', 'restructure', 'pdfjs-dist']))
  })

  it('has every external as a production dependency (or an optional one of another), so the Docker image installs it', () => {
    const optional = new Set(externals.external.flatMap((e) => Object.keys(manifestOf(e.name).optionalDependencies ?? {})))
    const missing = externals.external
      .filter((e) => !(e.name in rootPackage.dependencies) && !optional.has(e.name))
      .map((e) => e.name)
    expect(missing).toEqual([])
  })

  it('leaves only the SQLite driver to whoever runs the tree', () => {
    expect(externals.external.filter((e) => e.supplied !== undefined).map((e) => [e.name, e.supplied])).toEqual([
      ['better-sqlite3', 'launcher'],
    ])
  })

  it('names files that exist where a package opens its own', () => {
    const located = externals.external.flatMap((e) => e.locates ?? [])
    expect(located.length).toBeGreaterThan(0)
    expect(located.filter((file) => !fs.existsSync(path.join(REPO_ROOT, 'node_modules', file)))).toEqual([])
  })

  it('ships only the CommonJS and package.json files of openai', () => {
    expect(externals.external.find((e) => e.name === 'openai')?.files).toEqual(['**/*.js', '**/package.json'])
  })
})

describe('next.config.js', () => {
  it('keeps pdfjs-dist, the canvas backend, fontkit and wawoff2 out of the page bundles (bug 178, theme fonts)', () => {
    expect(nextConfig.serverExternalPackages).toEqual(
      expect.arrayContaining(['pdfjs-dist', '@napi-rs/canvas', 'fontkit', 'wawoff2']),
    )
  })

  it("adds nothing of the server's to what Next traces for the pages", () => {
    expect(nextConfig.outputFileTracingIncludes).toBeUndefined()
  })
})
