/**
 * The door for a JSON state file (`lib/files/json-store.ts`): absent is not
 * unreadable, a file that does not fit is never saved over in silence, and a
 * change by another process between the read and the rename is not lost.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { z } from 'zod'

jest.mock('@/lib/logger', () => {
  const l: any = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  l.child = jest.fn(() => l)
  return { logger: l }
})

import { defineJsonStore, type JsonStoreOptions } from '@/lib/files/json-store'

interface Counter { count: number; notes: string[] }
const schema: z.ZodType<Counter> = z.object({ count: z.number(), notes: z.array(z.string()) })

let dir = ''
const file = () => path.join(dir, 'state', 'counter.json')
const onDisk = () => JSON.parse(fs.readFileSync(file(), 'utf-8'))
const put = (text: string) => {
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  fs.writeFileSync(file(), text)
}
const names = () => fs.readdirSync(path.dirname(file())).sort()

const make = (options: Partial<JsonStoreOptions<Counter>> = {}) =>
  defineJsonStore<Counter>('counter', { path: file, schema, initial: () => ({ count: 0, notes: [] }), whenInvalid: 'throw', ...options })

const addOne = (c: Counter) => ({ next: { ...c, count: c.count + 1 }, result: c.count + 1 })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-json-store-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('absent', () => {
  it('is the initial value, and a read or a change of nothing makes no file', async () => {
    const store = make()
    expect(await store.read()).toEqual({ count: 0, notes: [] })
    expect(await store.update((c) => ({ next: null, result: c.count }))).toBe(0)
    expect(fs.existsSync(path.dirname(file()))).toBe(false)
  })

  it('is made, with its folder, by the first change', async () => {
    expect(await make().update(addOne)).toBe(1)
    expect(onDisk()).toEqual({ count: 1, notes: [] })
    expect(names()).toEqual(['counter.json'])
  })
})

describe('unreadable', () => {
  it.each(['throw', 'discard', 'setAside'] as const)('is an error for a read and a change, whatever whenInvalid says (%s)', async (rule) => {
    // A folder where the file should be fails to read (EISDIR), also as root.
    fs.mkdirSync(file(), { recursive: true })
    const rebuild = jest.fn(async () => ({ count: 9, notes: [] }))
    const store = make({ whenInvalid: rule === 'setAside' ? { setAside: rebuild } : rule })
    await expect(store.read()).rejects.toMatchObject({ code: 'UNREADABLE', path: file(), message: 'The counter (counter.json) could not be read (EISDIR).' })
    await expect(store.update(addOne)).rejects.toMatchObject({ code: 'UNREADABLE' })
    expect(rebuild).not.toHaveBeenCalled()
    expect(names()).toEqual(['counter.json'])
  })
})

describe('invalid', () => {
  it.each([['not JSON', '{"count": 1'], ['empty', ''], ['another shape', '{"count":"one","notes":[]}']])(
    'throw: a file that is %s fails a read and a change, and is unchanged',
    async (_label, text) => {
      put(text)
      await expect(make().read()).rejects.toMatchObject({ code: 'INVALID', message: expect.stringContaining('counter.json') })
      await expect(make().update(addOne)).rejects.toMatchObject({ code: 'INVALID' })
      expect(fs.readFileSync(file(), 'utf-8')).toBe(text)
      expect(names()).toEqual(['counter.json'])
    },
  )

  it('discard: it is as if absent, and the next change replaces it', async () => {
    put('nonsense')
    const store = make({ whenInvalid: 'discard' })
    expect(await store.read()).toEqual({ count: 0, notes: [] })
    expect(fs.readFileSync(file(), 'utf-8')).toBe('nonsense')
    await store.update(addOne)
    expect(onDisk().count).toBe(1)
  })

  it('setAside: the bad file is kept under another name, and rebuilt once for two readers', async () => {
    put('nonsense')
    const rebuild = jest.fn(async (raw: string) => ({ count: 40, notes: [raw] }))
    const store = make({ whenInvalid: { setAside: rebuild } })
    const [first, second] = await Promise.all([store.read(), store.read()])
    expect(first).toEqual({ count: 40, notes: ['nonsense'] })
    expect(second).toEqual(first)
    expect(rebuild).toHaveBeenCalledTimes(1)

    expect(await store.update(addOne)).toBe(41)
    const kept = names().filter((n) => n !== 'counter.json')
    expect(kept).toEqual([expect.stringMatching(/^counter\.json\.damaged-[\dTZ-]+$/)])
    expect(fs.readFileSync(path.join(path.dirname(file()), kept[0]), 'utf-8')).toBe('nonsense')
  })

  it('setAside: a rebuild that fails leaves the bad file where it is', async () => {
    put('nonsense')
    const store = make({ whenInvalid: { setAside: async () => { throw new Error('no folders') } } })
    await expect(store.read()).rejects.toThrow('no folders')
    expect(names()).toEqual(['counter.json'])
    expect(fs.readFileSync(file(), 'utf-8')).toBe('nonsense')
  })

  it('setAside: a file another process repaired during the rebuild is used, and no copy is kept', async () => {
    put('nonsense')
    const store = make({
      whenInvalid: { setAside: async () => { put('{"count":7,"notes":["theirs"]}'); return { count: 0, notes: [] } } },
    })
    expect(await store.read()).toEqual({ count: 7, notes: ['theirs'] })
    expect(names()).toEqual(['counter.json'])
  })
})

describe('changes at the same time', () => {
  it('two updates of one file both count, from two stores made for it', async () => {
    const [a, b] = [make(), make()]
    await Promise.all([...Array(10)].flatMap(() => [a.update(addOne), b.update(addOne)]))
    expect(onDisk().count).toBe(20)
  })

  it('a change another process makes between the read and the rename is kept', async () => {
    put('{"count":1,"notes":[]}')
    let calls = 0
    const result = await make().update((c) => {
      if (++calls === 1) put(JSON.stringify({ ...c, notes: ['theirs'] }))
      return addOne(c)
    })
    expect(result).toBe(2)
    expect(calls).toBe(2)
    expect(onDisk()).toEqual({ count: 2, notes: ['theirs'] })
    expect(names()).toEqual(['counter.json'])
  })

  it('a file another process makes where there was none is not replaced', async () => {
    let calls = 0
    await make().update((c) => {
      if (++calls === 1) put('{"count":5,"notes":[]}')
      return addOne(c)
    })
    expect(onDisk().count).toBe(6)
  })

  it('a file that changes every time is given up on, and the other process has the last word', async () => {
    put('{"count":0,"notes":[]}')
    let calls = 0
    const change = make().update((c) => {
      put(JSON.stringify({ count: 100 + ++calls, notes: [] }))
      return addOne(c)
    })
    await expect(change).rejects.toMatchObject({ code: 'CONTENDED' })
    expect(calls).toBe(5)
    expect(onDisk().count).toBe(105)
    expect(names()).toEqual(['counter.json'])
  })

  it('a change that throws writes nothing and does not hold up the next', async () => {
    const store = make()
    await expect(store.update(() => { throw new Error('refused') })).rejects.toThrow('refused')
    expect(await store.update(addOne)).toBe(1)
  })
})

describe('what is written', () => {
  it('is never a value the schema would not read back', async () => {
    put('{"count":1,"notes":[]}')
    await expect(make().update((c) => ({ next: { ...c, count: NaN }, result: undefined }))).rejects.toThrow(/Refused to write/)
    expect(onDisk().count).toBe(1)
  })

  it('goes through serialize', async () => {
    const store = make({
      schema: z.object({ v: z.number() }).transform(({ v }) => ({ count: v, notes: [] })),
      serialize: ({ count }) => ({ v: count }),
    })
    await store.update(addOne)
    expect(onDisk()).toEqual({ v: 1 })
    expect(await store.read()).toEqual({ count: 1, notes: [] })
  })
})
