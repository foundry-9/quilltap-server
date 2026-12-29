/**
 * What an export left out, and how it is said (`lib/export/left-out.ts`).
 */

import { InvalidRowError } from '@/lib/database/repository-errors'
import { chosenOf, describeOmitted, LeftOut, omittedWarning, readOmitted, unlessDamaged } from '@/lib/export/left-out'
import { readError } from '../../../helpers/sqlite-fault'

const damaged = () => new InvalidRowError('chats', 'c1', ['title: wrong'])
const skipped = (id: string) => ({ id, reason: 'invalid' as const, issues: ['title: wrong'] })

describe('LeftOut', () => {
  it('has nothing to say when nothing was left out', () => {
    const leftOut = new LeftOut('all')
    expect(leftOut.rows('memory', { rows: [1, 2], skipped: [] }, 'Harbour Lights')).toEqual([1, 2])
    expect(leftOut.list()).toBeUndefined()
  })

  it('adds up what belongs to one owner, and keeps two owners apart', () => {
    const leftOut = new LeftOut('selected')
    leftOut.rows('memory', { rows: [], skipped: [skipped('a'), skipped('b')] }, 'Wren')
    leftOut.add('memory', 1, 'Wren')
    leftOut.add('memory', 1, 'Odile')
    leftOut.add('chat', 1)
    expect(leftOut.list()).toEqual([
      { kind: 'memory', count: 3, of: 'Wren' }, { kind: 'memory', count: 1, of: 'Odile' }, { kind: 'chat', count: 1 },
    ])
  })

  it('leaves out one of all that is damaged, and never one that was asked for', async () => {
    const all = new LeftOut('all')
    expect(await all.one('chat', async () => { throw damaged() })).toBeNull()
    expect(all.list()).toEqual([{ kind: 'chat', count: 1 }])
    await expect(new LeftOut('selected').one('chat', async () => { throw damaged() })).rejects.toThrow(InvalidRowError)
  })

  it('throws what says nothing about the row: a read that failed, a mistake in the code', async () => {
    const all = new LeftOut('all')
    await expect(all.one('chat', async () => { throw readError('chats') })).rejects.toMatchObject({ code: 'READ_FAILED' })
    await expect(all.one('chat', async () => { throw new TypeError('not a function') })).rejects.toThrow(TypeError)
    expect(all.list()).toBeUndefined()
  })
})

it('a name beside an id may be missing when its row is damaged, and not when the read failed', async () => {
  expect(await unlessDamaged(async () => { throw damaged() })).toBeNull()
  await expect(unlessDamaged(async () => { throw readError('tags') })).rejects.toMatchObject({ code: 'READ_FAILED' })
})

it('a chosen row that is damaged fails the export; another one does not', () => {
  const every = { rows: [{ id: 'a' }, { id: 'b' }], skipped: [skipped('c')] }
  expect(chosenOf('provider_models', every, ['b'])).toEqual([{ id: 'b' }])
  expect(() => chosenOf('provider_models', every, ['b', 'c'])).toThrow(InvalidRowError)
})

describe('in words', () => {
  it.each([
    [{ kind: 'chat_message', count: 1, of: 'Harbour Lights' }, '1 message of "Harbour Lights"', '"Harbour Lights": 1 message was too damaged to export, and is not in this file.'],
    [{ kind: 'memory', count: 2 }, '2 memories', '2 memories were too damaged to export, and are not in this file.'],
    [{ kind: 'from_a_newer_version', count: 3 }, '3 records', '3 records were too damaged to export, and are not in this file.'],
    [{ kind: 'constructor', count: 1 }, '1 record', '1 record was too damaged to export, and is not in this file.'],
  ])('%j', (entry, words, warning) => {
    expect(describeOmitted(entry)).toBe(words)
    expect(omittedWarning(entry)).toBe(warning)
  })

  it('reads only what is an entry, whatever a file holds', () => {
    expect(readOmitted(undefined)).toEqual([])
    expect(readOmitted('all of it')).toEqual([])
    expect(readOmitted([null, 'x', { kind: 'chat' }, { kind: 'chat', count: 0 }, { kind: 'chat', count: 1, of: 7 }, { kind: 'tag', count: 2, of: 'x', more: 1 }]))
      .toEqual([{ kind: 'chat', count: 1 }, { kind: 'tag', count: 2, of: 'x' }])
  })
})
