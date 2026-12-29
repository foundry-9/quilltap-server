/** A Commonplace file stays owed until a round that saw the change has written it (refactor 5.1, S14.P30, L419). */

const stored: { value: string | null } = { value: null }
jest.mock('@/lib/instance-settings/raw-sync', () => ({
  readInstanceSettingTextSync: () => stored.value,
  writeInstanceSettingTextSync: (_key: string, value: string) => { stored.value = value; return true },
}))

import { owedCommonplaceFiles, startCommonplaceRound, subjectsOfDigests, whileDigestsChange } from '@/lib/memory/commonplace-owed'

const owed = () => Object.fromEntries(owedCommonplaceFiles())
/** Changes a digest about each subject, and does `during` between the record and the end. */
const change = (holder: string, subjects: string[], during: () => void = () => {}) =>
  whileDigestsChange(async (owe) => { owe(holder, subjects); during() })
const write = (holder: string, subjects: string[], failed = 0) => startCommonplaceRound(holder, subjects).end(failed)

beforeEach(() => { stored.value = null })
afterEach(() => { delete process.env.QUILLTAP_JOB_CHILD })

it('is owed before the change is made, and until it is written', async () => {
  await change('h', ['a', 'b'], () => expect(owed()).toEqual({ h: ['a', 'b'] }))
  write('h', ['a'])
  expect(owed()).toEqual({ h: ['b'] })
  write('h', ['b'])
  expect(owed()).toEqual({})
})

it('stays owed when it could not be written, and when the change failed halfway', async () => {
  await change('h', ['a'])
  write('h', ['a'], 1)
  expect(owed()).toEqual({ h: ['a'] })
  stored.value = null
  await expect(change('h', ['b'], () => { throw new Error('disk') })).rejects.toThrow('disk')
  expect(owed()).toEqual({ h: ['b'] })
})

it('is owed when it could not be written though nobody said so before', () => {
  write('h', ['a'], 1)
  expect(owed()).toEqual({ h: ['a'] })
})

it('is not settled by a round that began before the change ended', async () => {
  let round = startCommonplaceRound('h', ['a'])
  await change('h', ['a'])
  round.end(0)
  expect(owed()).toEqual({ h: ['a'] })

  await change('h', ['a'], () => {
    round = startCommonplaceRound('h', ['a'])
    write('h', ['a'])
  })
  round.end(0)
  expect(owed()).toEqual({ h: ['a'] })
  write('h', ['a'])
  expect(owed()).toEqual({})
})

it('is not settled while a second change of it goes on', async () => {
  await change('h', ['a'], () => { void change('h', ['a']); write('h', ['a']) })
  expect(owed()).toEqual({ h: ['a'] })
})

it('records nothing for no subject, or in the job child', async () => {
  await change('h', [])
  expect(stored.value).toBeNull()
  process.env.QUILLTAP_JOB_CHILD = '1'
  await change('h', ['a'])
  expect(stored.value).toBeNull()
})

it('starts again when what is stored is no list', async () => {
  stored.value = '{"h":'
  expect(owed()).toEqual({})
  await change('h', ['a'])
  expect(owed()).toEqual({ h: ['a'] })
})

it('takes the subjects of digests alone', () => {
  expect([...subjectsOfDigests([
    { source: 'CONSOLIDATED', aboutCharacterId: 'a' }, { source: 'CONSOLIDATED', aboutCharacterId: null }, { source: 'AUTO', aboutCharacterId: 'b' },
  ])]).toEqual(['a'])
})
