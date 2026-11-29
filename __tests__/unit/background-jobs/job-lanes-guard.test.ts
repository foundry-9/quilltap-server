/**
 * @jest-environment node
 *
 * The lane chokepoint (jobs 4.15): `lib/background-jobs/job-lanes.ts` decides
 * every job's rank and `newJobRow` in `queue-service.ts` is the only code that
 * writes a `priority` into a job row. This fails when another file under
 * `lib/` or `app/` writes a numeric priority into a job row or an enqueue
 * option, builds a job row by hand, or when `EnqueueJobOptions` regains a
 * `priority` field. To rank a job differently, change the table or pass `lane`.
 */
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'

const ROOT = join(__dirname, '..', '..', '..')
const DOORS = new Set(['lib/background-jobs/job-lanes.ts', 'lib/background-jobs/queue-service.ts'])

/** A numeric priority, or the old `options?.priority` pass-through. A `sort:` spec is not a write. */
const NUMERIC_PRIORITY = /\bpriority\s*:\s*(-?\d|options\??\.priority)/
/** A job row inserted directly rather than through an enqueue helper. */
const DIRECT_INSERT = /backgroundJobs\.(create|createBatch)\(/

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__' || name === '__mocks__') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full)
  }
  return out
}

const files = [...sourceFiles(join(ROOT, 'lib')), ...sourceFiles(join(ROOT, 'app'))]
  .map((full) => ({ full, rel: full.slice(ROOT.length + 1).split('\\').join('/') }))
  .filter(({ rel }) => !DOORS.has(rel))

describe('job priorities are written only through the lane table', () => {
  it('finds source files to check', () => {
    expect(files.length).toBeGreaterThan(500)
  })

  it('no file outside the doors writes a numeric priority', () => {
    const offending: string[] = []
    for (const { full, rel } of files) {
      readFileSync(full, 'utf-8').split('\n').forEach((line, i) => {
        if (NUMERIC_PRIORITY.test(line) && !/\bsort\s*:/.test(line)) offending.push(`${rel}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offending).toEqual([])
  })

  it('a file that inserts job rows itself builds them with newJobRow', () => {
    const offending = files
      .filter(({ full }) => {
        const text = readFileSync(full, 'utf-8')
        return DIRECT_INSERT.test(text) && !/\bnewJobRow\(/.test(text)
      })
      .map(({ rel }) => rel)
    expect(offending).toEqual([])
  })

  it('EnqueueJobOptions takes a lane, never a priority', () => {
    const text = readFileSync(join(ROOT, 'lib/background-jobs/queue-service.ts'), 'utf-8')
    const match = /export interface EnqueueJobOptions \{([\s\S]*?)\n\}/.exec(text)
    expect(match).not.toBeNull()
    const fields = match![1].split('\n').filter((line) => !/^\s*(\/\*\*|\*|\/\/)/.test(line))
    expect(fields.some((line) => /\bpriority\??\s*:/.test(line))).toBe(false)
    expect(fields.some((line) => /\blane\?\s*:\s*JobLane/.test(line))).toBe(true)
  })

  it('queue-service writes a priority in exactly one place: newJobRow', () => {
    const text = readFileSync(join(ROOT, 'lib/background-jobs/queue-service.ts'), 'utf-8')
    const writes = text.split('\n').filter((line) => /^\s*priority\s*[:,]/.test(line))
    expect(writes.map((line) => line.trim())).toEqual(['priority: priorityForLane(lane),'])
  })
})
