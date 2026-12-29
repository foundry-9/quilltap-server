/** One row that cannot be read costs itself, whoever asks, and the caller is told which. */
import { readEach } from '@/lib/database/repositories/read-each'
import { strictRepositoryFailuresActive, withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { failedRead } from '../../../../helpers/failed-read'

const read = async (id: string) => (id.startsWith('damaged') ? failedRead(null) : id === 'gone' ? null : { id })

it.each([
  ['outside the strict scope', (run: () => Promise<unknown>) => run()],
  ['inside it', (run: () => Promise<unknown>) => withStrictRepositoryFailures(run)],
])('%s', async (_where, enter) => {
  await enter(async () => {
    const { rows, unread } = await readEach(['a', 'damaged-1', 'gone', 'b', 'a', 'damaged-2'], read)
    expect([...rows.keys()]).toEqual(['a', 'b'])
    expect(unread.map(({ key }) => key)).toEqual(['damaged-1', 'damaged-2'])
    expect(unread[0].error).toBeInstanceOf(Error)
  })
  expect(strictRepositoryFailuresActive()).toBe(false)
})

it('answers nothing for no keys', async () => {
  const none = jest.fn()
  expect(await readEach([], none)).toEqual({ rows: new Map(), unread: [] })
  expect(none).not.toHaveBeenCalled()
})
