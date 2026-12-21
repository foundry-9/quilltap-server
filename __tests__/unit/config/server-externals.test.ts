/**
 * `server/externals.json`: what the server's production build keeps external,
 * and what must ship beside it (docs/developer/features/v5-0-server.md §5.8).
 *
 * Everything pure JavaScript is bundled into `dist/server/`; an external is
 * loaded from the standalone tree's `node_modules` at run time, so it and
 * every package it needs must be there, or the tarball and the Docker image
 * fail where development keeps working. The closure is read from the
 * installed packages and compared with the one the file records, so an update
 * that changes it (fontkit 3 added fflate and dropped five packages) fails
 * here. Replaces the two `next-config-*-externals` tests (bug 178, theme
 * fonts), whose assertions on `next.config.js` still apply and are kept.
 */

import fs from 'fs'
import path from 'path'

const REPO_ROOT = path.join(__dirname, '..', '..', '..')

interface ExternalEntry {
  name: string
  ship: 'closure' | 'next-standalone'
  reason: string
  files?: string[]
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

/** `name` and everything it depends on at run time, transitively. */
function dependencyClosure(name: string, seen = new Set<string>()): Set<string> {
  if (seen.has(name)) return seen
  seen.add(name)
  for (const dependency of Object.keys(manifestOf(name).dependencies ?? {})) dependencyClosure(dependency, seen)
  return seen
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
    const computed = new Set<string>()
    for (const entry of externals.external.filter((e) => e.ship === 'closure')) dependencyClosure(entry.name, computed)
    expect([...externals.closure].sort()).toEqual([...computed].sort())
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

  it('ships the closure in the standalone tree (next.config.js outputFileTracingIncludes)', () => {
    const includes: string[] = nextConfig.outputFileTracingIncludes['/*']
    const missing = externals.closure.filter((name) => {
      const entry = externals.external.find((e) => e.name === name)
      return !(entry?.files ?? ['**/*']).every((glob) => includes.includes(`./node_modules/${name}/${glob}`))
    })
    expect(missing).toEqual([])
    // openai ships its CommonJS files and package.json files only.
    expect(includes).toEqual(expect.arrayContaining(['./node_modules/openai/**/*.js', './node_modules/openai/**/package.json']))
    expect(includes).not.toContain('./node_modules/openai/**/*')
  })
})

describe('next.config.js — the pages still load these natively (bug 178, theme fonts)', () => {
  it('keeps pdfjs-dist, the canvas backend, fontkit and wawoff2 out of the page bundles', () => {
    expect(nextConfig.serverExternalPackages).toEqual(
      expect.arrayContaining(['pdfjs-dist', '@napi-rs/canvas', 'fontkit', 'wawoff2']),
    )
  })

  it('traces the canvas backend platform packages into the standalone output', () => {
    expect(nextConfig.outputFileTracingIncludes['/*']).toContain('./node_modules/@napi-rs/**/*')
  })
})
