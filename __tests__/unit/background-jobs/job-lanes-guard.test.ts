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
import { readFileSync } from 'fs'
import { join } from 'path'
import { readSourceFiles } from '../../helpers/source-tree'

const ROOT = join(__dirname, '..', '..', '..')
const DOORS = new Set(['lib/background-jobs/job-lanes.ts', 'lib/background-jobs/queue-service.ts'])

/** A numeric priority, or the old `options?.priority` pass-through. A `sort:` spec is not a write. */
const NUMERIC_PRIORITY = /\bpriority\s*:\s*(-?\d|options\??\.priority)/
/** A job row inserted directly rather than through an enqueue helper. */
const DIRECT_INSERT = /backgroundJobs\.(create|createBatch)\(/

const files = readSourceFiles({ roots: ['lib', 'app'] }).filter(({ rel }) => !DOORS.has(rel))

describe('job priorities are written only through the lane table', () => {
  it('finds source files to check', () => {
    expect(files.length).toBeGreaterThan(500)
  })

  it('no file outside the doors writes a numeric priority', () => {
    const offending: string[] = []
    for (const { rel, text } of files) {
      text.split('\n').forEach((line, i) => {
        if (NUMERIC_PRIORITY.test(line) && !/\bsort\s*:/.test(line)) offending.push(`${rel}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offending).toEqual([])
  })

  it('a file that inserts job rows itself builds them with newJobRow', () => {
    const offending = files
      .filter(({ text }) => DIRECT_INSERT.test(text) && !/\bnewJobRow\(/.test(text))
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
