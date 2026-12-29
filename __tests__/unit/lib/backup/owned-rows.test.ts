/**
 * A backup, and Search & Replace, see every owned row (#202): a character,
 * project or group whose store cannot be read comes back as its bare row and
 * is named, and one whose own row is damaged is named too. The LLM logs are in
 * `every-llm-log.integration.test.ts`, on a real database.
 */

import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'
import type { SkippedRow } from '@/lib/database/repositories/every-row'
import { readOwnedCharacters, unreadableStoreWarning } from '@/lib/backup/owned-rows'

const WHOLE = { id: 'c-ok', name: 'Whole' }
const damaged: SkippedRow = { id: 'c-damaged', reason: 'invalid', issues: ['name: Required'] }
const storeless = (id: string): SkippedRow => ({ id, reason: 'store-unreadable', issues: ['CHARACTER_VAULT_UNAVAILABLE'] })

let repos: FakeRepositories
const answer = (bare: string[], rows: unknown[], skipped: SkippedRow[]) => {
  repos.mocks.characters.readEveryRaw.mockResolvedValue({ rows: bare.map((id) => ({ id })), skipped: [damaged] } as never)
  repos.mocks.characters.readEvery.mockResolvedValue({ rows, skipped: [damaged, ...skipped] } as never)
}
beforeEach(() => { repos = useFakeRepositories() })

it('carries a character whose store cannot be read as its bare row, and names it and the damaged one', async () => {
  answer(['c-ok', 'c-broken'], [WHOLE], [storeless('c-broken')])
  expect(await readOwnedCharacters()).toEqual({ rows: [WHOLE, { id: 'c-broken' }], skipped: [damaged], unreadable: ['c-broken'] })
})

it('takes a character deleted between the two reads for gone, and one made between them for there', async () => {
  answer(['c-ok', 'c-deleted'], [WHOLE, { id: 'c-new' }], [])
  expect(await readOwnedCharacters()).toEqual({ rows: [WHOLE, { id: 'c-new' }], skipped: [damaged], unreadable: [] })
})

it('carries every bare row when no store can be read', async () => {
  answer(['c-ok'], [], [])
  repos.failReads('characters', 'readEvery')
  expect(await readOwnedCharacters()).toEqual({ rows: [{ id: 'c-ok' }], skipped: [damaged], unreadable: ['c-ok'] })
})

it('throws when the characters themselves cannot be read', async () => {
  repos.failReads('characters', 'readEveryRaw')
  await expect(readOwnedCharacters()).rejects.toMatchObject({ code: 'READ_FAILED' })
})

it('says which rows went without their store', () => {
  expect(unreadableStoreWarning('character', ['c-broken'])).toContain('c-broken')
  expect(unreadableStoreWarning('character', [])).toBeNull()
})
