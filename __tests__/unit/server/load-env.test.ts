/**
 * The env preload (server/load-env.ts): `server/main.ts` imports it first, so
 * the `.env*` files are in `process.env` before any `lib/` module reads them
 * (the logger reads `LOG_OUTPUT` and `LOG_LEVEL` when it loads). It uses Next's
 * loader, and a variable already in the real environment wins over a file.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readSourceFiles, stripComments } from '../../helpers/source-tree'

const PROBE = 'QT_LOAD_ENV_PROBE'
const KEPT = 'QT_LOAD_ENV_KEPT'

describe('server/load-env.ts', () => {
  let dir: string
  let saved: NodeJS.ProcessEnv

  beforeEach(() => {
    saved = { ...process.env }
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-load-env-'))
    // Jest runs with NODE_ENV=test, which reads `.env.test` (and not `.env.local`), as Next does.
    fs.writeFileSync(path.join(dir, '.env.test'), `${PROBE}=from-file\n${KEPT}=from-file\n`)
    process.env[KEPT] = 'from-the-real-environment'
    delete process.env[PROBE]
    // next/jest has loaded this checkout's files already and marked them; a fresh server process has not.
    delete process.env.__NEXT_PROCESSED_ENV
    jest.spyOn(process, 'cwd').mockReturnValue(dir)
  })

  afterEach(() => {
    jest.restoreAllMocks()
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('loads the env files from the working directory when it is imported, keeping real variables', () => {
    let files: readonly string[] = []
    jest.isolateModules(() => {
      files = (require('@/server/load-env') as typeof import('@/server/load-env')).loadedEnvFiles
    })
    expect(files).toEqual(['.env.test'])
    expect(process.env[PROBE]).toBe('from-file')
    expect(process.env[KEPT]).toBe('from-the-real-environment')
  })

  it('is the first import of server/main.ts', () => {
    const [main] = readSourceFiles({ roots: ['server/main.ts'] })
    const firstImport = stripComments(main.text).match(/^import\b[^;]*?from\s+['"]([^'"]+)['"]/m)
    expect(firstImport?.[1]).toBe('./load-env')
  })
})
