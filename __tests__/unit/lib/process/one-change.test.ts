/**
 * `asOneChange`: the writes a job buffers inside it carry one mark, by which the
 * parent makes them all or none (refactor 5.1, S9.P32).
 */
import { appendWrite, flushPendingWrites, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy'
import { rewriteFolderRefs } from '@/lib/background-jobs/host/write-partition'
import { asOneChange, currentChange } from '@/lib/process/one-change'

afterEach(() => { delete process.env.QUILLTAP_JOB_CHILD })

const write = async (name: string) => { appendWrite(`chats.${name}`, [name]) }

it('marks the writes of one change alike, a change inside it too, and no other write', async () => {
  process.env.QUILLTAP_JOB_CHILD = '1'
  const writes = await runWithJobScope('job-1', async () => {
    await write('before')
    await asOneChange(async () => {
      await write('first')
      await asOneChange(() => write('nested'))
      await write('last')
    })
    await asOneChange(() => write('another'))
    await write('after')
    return flushPendingWrites()
  })
  const [before, first, nested, last, another, after] = writes.map(({ oneChange }) => oneChange)
  expect(first).toEqual(expect.any(String))
  expect([nested, last]).toEqual([first, first])
  expect(another).toEqual(expect.any(String))
  expect(another).not.toBe(first)
  expect([before, after]).toEqual([undefined, undefined])
  expect(writes[0]).toEqual({ method: 'chats.before', args: ['before'] })
})

it('only runs its work outside the job child', async () => {
  expect(await asOneChange(async () => currentChange() ?? 'no mark')).toBe('no mark')
})

it('the mark stays when the parent puts another folder id in the write', () => {
  const write = { method: 'docMountFileLinks.create', args: [{ folderId: 'buffered' }], oneChange: 'c-1' }
  expect(rewriteFolderRefs(write, new Map([['buffered', 'real']]))).toEqual({ ...write, args: [{ folderId: 'real' }] })
})
