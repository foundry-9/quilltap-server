/**
 * Two rules about the test tree itself ("What a test must do" and "File
 * Structure" in docs/developer/TESTING_GUIDE.md).
 *
 * 1. A test runs the code it is about. A test file that loads nothing from
 *    the application can only assert on values it built itself: a copy of the
 *    function pasted into the test, a class written for the test, a mock it
 *    configured one line earlier. Ten such files were removed on 2026-12-14;
 *    some had outlived the module they described by a year and still passed.
 *    This guard is the floor, not the whole rule: it proves a file reaches
 *    the application somehow, and cannot prove the assertions depend on it.
 *
 * 2. A unit test sits in a folder that mirrors its subject, never loose in
 *    `__tests__/unit/`, and an integration suite never sits in the unit tree.
 */

import { readSourceFiles } from '../../helpers/source-tree'

const TEST_FILE = /\.test\.[jt]sx?$/

/** A module specifier in an import, a require, a dynamic import or a Jest module call. */
const SPECIFIER =
  /(?:\bfrom|\brequire|\bimport|\brequireActual|\brequireMock|\bisolateModules(?:Async)?)\s*(?:<[^>()]*>)?\s*\(?\s*['"]([^'"]+)['"]/g

/** Specifiers that name the application, a package of this repository or a bundled plugin. */
function namesTheApplication(spec: string): boolean {
  if (spec.startsWith('@/') && !spec.startsWith('@/__tests__/')) return true
  if (spec.startsWith('@quilltap/')) return true
  // The folder's own index, from a colocated test.
  if (spec === '.' || spec === '..') return true
  // A relative path that is not a neighbouring test helper or fixture.
  return /^\.{1,2}\//.test(spec) && !/(?:^|\/)(?:helpers|fixtures|__tests__)\//.test(spec) && !/(?:test-factories|mock-repositories)$/.test(spec)
}

/**
 * Ways a test reaches the application without a literal specifier: it reads
 * source files (a grep-test), builds a path from the repository root and
 * requires or spawns it (the CLI and script suites), or drives a shared helper
 * under `__tests__/helpers/` that does one of those.
 */
const REACHES_THE_REPOSITORY =
  /\b(?:readSourceFiles|listSourceFiles|buildImportGraph|REPO_ROOT|__dirname|process\.cwd\(\))|['"](?:\.\.\/)+helpers\/[^'"]+['"]|['"]@\/__tests__\/helpers\//

function reachesTheApplication(text: string): boolean {
  for (const match of text.matchAll(SPECIFIER)) {
    if (namesTheApplication(match[1])) return true
  }
  return REACHES_THE_REPOSITORY.test(text)
}

/** Test files with nothing of the application to load, and why. */
const NOT_ABOUT_THE_APPLICATION: Record<string, string> = {
  '__tests__/unit/config/jest-sparkplug-guard.test.ts':
    'Checks the process Jest itself runs in (the --no-sparkplug flag jest.global-setup.js arms).',
}

const testFiles = readSourceFiles({
  roots: ['__tests__', 'lib', 'app', 'server', 'components', 'hooks', 'packages', 'plugins', 'scripts', 'migrations'],
  extensions: ['.ts', '.tsx', '.js', '.jsx'],
  includeTests: true,
})
  .filter((f) => TEST_FILE.test(f.rel))
  // The walker's own suite writes probe files while it runs, a test among them.
  .filter((f) => !f.rel.includes('/__source-tree-probe__/'))

describe('every test file runs application code', () => {
  it('scans the test tree', () => {
    expect(testFiles.length).toBeGreaterThan(2000)
    expect(testFiles.map((f) => f.rel)).toContain('__tests__/unit/helpers/source-tree.test.ts')
  })

  it('no test file is self-contained', () => {
    const selfContained = testFiles
      .filter((f) => !(f.rel in NOT_ABOUT_THE_APPLICATION) && !reachesTheApplication(f.text))
      .map((f) => f.rel)
    // A file listed here imports nothing from the application. Import the
    // module under test and assert on what it returns; if the logic is
    // private, test it through the exported function that uses it.
    expect(selfContained).toEqual([])
  })

  it('every exemption still names a test file', () => {
    const known = new Set(testFiles.map((f) => f.rel))
    expect(Object.keys(NOT_ABOUT_THE_APPLICATION).filter((rel) => !known.has(rel))).toEqual([])
  })

  it('tells a self-contained test from a real one', () => {
    // The shapes of the files this guard was written to keep out.
    expect(reachesTheApplication(`
      import { describe, it, expect } from '@jest/globals'
      function escapeRegex(s: string) { return s.replace(/[.*+?]/g, '\\\\$&') }
      it('escapes', () => { expect(escapeRegex('a.b')).toBe('a\\\\.b') })
    `)).toBe(false)
    expect(reachesTheApplication(`
      const mockSharp = jest.fn()
      jest.mock('sharp', () => mockSharp)
      import { createMockChat } from '../fixtures/test-factories'
      it('returns what the mock was told to', async () => { expect((await import('sharp')).default).toBe(mockSharp) })
    `)).toBe(false)

    expect(reachesTheApplication(`import { formatTime } from '@/lib/utils/time'`)).toBe(true)
    expect(reachesTheApplication(`const { run } = require('../../../packages/quilltap/lib/run')`)).toBe(true)
    expect(reachesTheApplication(`import { buildSlashCommands } from '..'`)).toBe(true)
    expect(reachesTheApplication(`import type { Plugin } from '@quilltap/plugin-sdk'`)).toBe(true)
    expect(reachesTheApplication(`const config = require(path.join(__dirname, '..', 'next.config.js'))`)).toBe(true)
  })
})

describe('where test files live', () => {
  it('no unit test sits loose in __tests__/unit/', () => {
    const loose = testFiles.map((f) => f.rel).filter((rel) => /^__tests__\/unit\/[^/]+$/.test(rel))
    // Move it to the folder that mirrors its subject: a test of
    // lib/chat/turn.ts is __tests__/unit/lib/chat/turn.test.ts.
    expect(loose).toEqual([])
  })

  it('no integration suite sits in the unit tree', () => {
    const misplaced = testFiles
      .map((f) => f.rel)
      .filter((rel) => rel.startsWith('__tests__/unit/') && /\.integration\.test\.[jt]sx?$/.test(rel))
    // It runs under jest.integration.config.ts; it belongs under __tests__/integration/.
    expect(misplaced).toEqual([])
  })
})
