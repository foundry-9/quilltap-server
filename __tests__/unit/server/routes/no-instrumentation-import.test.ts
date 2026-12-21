/**
 * No route reaches start-up through `instrumentation.ts`.
 *
 * `register()` there runs start-up only when `process.env.NEXT_RUNTIME` is
 * `'nodejs'`, a value Next's bundler writes into its own bundles. Since the
 * 5.0 port's V3 the routes run outside them (tsx in development, the
 * standalone bundle in production), where the value is undefined, so a call
 * through `register()` returns without running anything. A route that needs
 * start-up calls `runServerStartup()` (`lib/startup/run-phases.ts`), as the
 * unlock route does.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const INSTRUMENTATION = /['"`](?:@\/|(?:\.\.\/)+)instrumentation['"`]/

describe('the routes and instrumentation.ts', () => {
  const files = readSourceFiles({ roots: ['server'] })

  it('scans the routes', () => {
    expect(files.map((f) => f.rel)).toContain('server/routes/v1/system/unlock/route.ts')
  })

  it('nothing under server/ imports instrumentation.ts', () => {
    const offenders = files.filter((f) => INSTRUMENTATION.test(stripComments(f.text))).map((f) => f.rel)
    expect(offenders).toEqual([])
  })

  it('the unlock route runs start-up through runServerStartup', () => {
    const unlock = files.find((f) => f.rel === 'server/routes/v1/system/unlock/route.ts')!
    expect(stripComments(unlock.text)).toMatch(/import\(['"]@\/lib\/startup\/run-phases['"]\)[\s\S]*runServerStartup\(\)/)
  })

  it('the pattern catches an import of instrumentation', () => {
    expect(INSTRUMENTATION.test("const { register } = await import('@/instrumentation');")).toBe(true)
    expect(INSTRUMENTATION.test("import { register } from '../../instrumentation'")).toBe(true)
  })
})
