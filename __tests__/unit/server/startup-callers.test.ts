/**
 * Who runs the server's start-up (docs/developer/features/v5-0-server.md §5.6).
 *
 * `runServerStartup()` (`lib/startup/run-phases.ts`) has two callers:
 * `server/main.ts`, which hands it to the start sequence (`server/start.ts`)
 * so it runs before the listener opens, and the unlock route, which runs it
 * again after a start that stopped at the passphrase. Next no longer calls
 * start-up: there is no `instrumentation.ts`, and a new one would have Next run
 * its `register()` inside the pages' bundle, in a copy of `lib/` of its own.
 */

import { listSourceFiles, readSourceFiles, stripComments } from '../../helpers/source-tree'

const ROOTS = ['lib', 'server', 'app', 'components', 'hooks', 'migrations', 'scripts', 'packages/quilltap']
const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.cjs']
const USES_STARTUP = /\brunServerStartup\b/

const DEFINITION = 'lib/startup/run-phases.ts'
const MAIN = 'server/main.ts'
const UNLOCK = 'server/routes/v1/system/unlock/route.ts'

describe('the callers of the server start-up', () => {
  const files = readSourceFiles({ roots: ROOTS, extensions: EXTENSIONS })

  it('scans the tree', () => {
    expect(files.map((f) => f.rel)).toEqual(expect.arrayContaining([DEFINITION, MAIN, UNLOCK]))
  })

  it('only server/main.ts and the unlock route reach runServerStartup', () => {
    const users = files
      .filter((f) => f.rel !== DEFINITION && USES_STARTUP.test(stripComments(f.text)))
      .map((f) => f.rel)
      .sort()
    expect(users).toEqual([MAIN, UNLOCK])
  })

  it('server/main.ts runs it in the start sequence, which opens the only listener', () => {
    const main = stripComments(files.find((f) => f.rel === MAIN)!.text)
    expect(main).toMatch(/import \{ runServerStartup \} from '\.\.\/lib\/startup\/run-phases';/)
    expect(main).toMatch(/await startServer\(\{[\s\S]*runStartup: runServerStartup,[\s\S]*listen: \(\) => \{\s*server\.listen\(/)
    expect(main.match(/\.listen\(/g)).toHaveLength(1)
    // A start-up that rejects tears down and exits, as `register()` rejecting did.
    expect(main).toMatch(/main\(\)\.catch\(\(err\) => \{[\s\S]*tearDownAndExit\(/)
  })

  it('the unlock route runs start-up through runServerStartup', () => {
    const unlock = stripComments(files.find((f) => f.rel === UNLOCK)!.text)
    expect(unlock).toMatch(/import\(['"]@\/lib\/startup\/run-phases['"]\)[\s\S]*runServerStartup\(\)/)
  })

  it('there is no Next instrumentation file for Next to call', () => {
    const instrumentation = listSourceFiles({ roots: ['.'], extensions: EXTENSIONS }).filter((rel) =>
      /^(?:src\/)?instrumentation(?:-node)?\.[cm]?[jt]sx?$/.test(rel),
    )
    expect(instrumentation).toEqual([])
  })
})
