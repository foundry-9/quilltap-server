/**
 * `jobChildEntry()`: the one place that decides what the background-job child
 * runs (docs/developer/features/v5-0-server.md §5.7). No existence probing:
 * the answer depends on NODE_ENV and the working directory only.
 */

import fs from 'fs'
import path from 'path'

import { jobChildEntry } from '@/lib/background-jobs/host/processor-host'

describe('jobChildEntry', () => {
  it('runs the TypeScript source through tsx in development, stated outright', () => {
    expect(jobChildEntry({ NODE_ENV: 'development' }, '/app')).toEqual({
      entry: path.join('/app', 'lib', 'background-jobs', 'child', 'child-entry.ts'),
      execArgv: ['--import', 'tsx'],
    })
  })

  it('treats anything but production as development', () => {
    expect(jobChildEntry({}, '/app').execArgv).toEqual(['--import', 'tsx'])
    expect(jobChildEntry({ NODE_ENV: 'test' }, '/app').entry).toMatch(/child-entry\.ts$/)
  })

  it('runs the Vite bundle with plain Node in production', () => {
    expect(jobChildEntry({ NODE_ENV: 'production' }, '/app')).toEqual({
      entry: path.join('/app', 'dist', 'server', 'child-entry.mjs'),
      execArgv: [],
    })
  })

  it('names the source file that exists in this checkout, and the output vite.config.mts writes', () => {
    expect(fs.existsSync(jobChildEntry({ NODE_ENV: 'development' }).entry)).toBe(true)
    const config = fs.readFileSync(path.join(process.cwd(), 'vite.config.mts'), 'utf8')
    expect(config).toContain("outDir: SERVER_OUT_DIR")
    expect(config).toContain("const SERVER_OUT_DIR = 'dist/server'")
    expect(config).toContain("jobChild: { entry: 'lib/background-jobs/child/child-entry.ts', output: 'child-entry' }")
  })

  it('does not probe the disk for the entry', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'lib/background-jobs/host/processor-host.ts'), 'utf8')
    expect(source).not.toMatch(/existsSync/)
    expect(source).not.toMatch(/execArgv:\s*process\.execArgv/)
  })
})

describe('the stop signals sent to the whole process group', () => {
  it('leaves Ctrl-C, a closed window and a stop by a service manager to the parent, which drains the child', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'lib/background-jobs/child/child-entry.ts'), 'utf8')
    expect(source).toMatch(/for \(const signal of \['SIGINT', 'SIGTERM', 'SIGHUP'\] as const\) \{\n\s*process\.on\(signal,/)
  })
})

describe('the reports of a held event loop', () => {
  it('start in the job child too, at debug only', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'lib/background-jobs/child/child-entry.ts'), 'utf8')
    // A statement at the top level of the file, so not one that is commented out.
    expect(source).toMatch(/^startHeldLoopReports\(\{ warnMs: Infinity \}\);$/m)
  })
})
