/**
 * The CLI and the server keep one list of theme registries (`sources.json`).
 *
 * Both sides run here as they do for a person: `quilltap themes registry …`
 * through the real dispatcher and its generated bundle, the server through
 * `registry-client`, on one themes folder.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'

jest.mock('@/lib/logger', () => {
  const l: any = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  l.child = jest.fn(() => l)
  return { logger: l }
})

let instance = ''
jest.mock('@/lib/paths', () => ({
  getThemesDir: jest.fn(() => `${instance}/themes`),
}))

const mockSafeFetch = jest.fn()
jest.mock('@/lib/net/safe-fetch', () => ({
  safeFetch: (...args: unknown[]) => mockSafeFetch(...args),
  SafeFetchError: class SafeFetchError extends Error { code = 'X' },
}))

import { addSource, fetchRegistryIndex, getSources, refreshAllRegistries, removeSource, searchThemes } from '@/lib/themes/registry-client'

const { runLine } = require('../../../../packages/quilltap/lib/__tests__/helpers/invoke') as {
  runLine: (argv: string[]) => Promise<{ code: number; stdout: string; stderr: string; json: any }>
}

const cli = (...args: string[]) => runLine(['themes', 'registry', ...args, '--data-dir', instance])
const sourcesFile = () => path.join(instance, 'themes', 'sources.json')
const readFile = () => JSON.parse(fs.readFileSync(sourcesFile(), 'utf-8'))
const names = async () => (await getSources()).map((s) => s.name)

function writeFile(body: unknown): string {
  const text = typeof body === 'string' ? body : JSON.stringify(body, null, 2)
  fs.mkdirSync(path.dirname(sourcesFile()), { recursive: true })
  fs.writeFileSync(sourcesFile(), text)
  return text
}

const urlOf = (name: string) => `https://${name}.example.com/index.json`
const row = (name: string) => ({
  name,
  url: urlOf(name),
  enabled: true,
  trusted: false,
  addedAt: '2026-01-01T00:00:00.000Z',
  lastFetched: null,
})
/** The row the CLI wrote before 5.1. */
const oldCliRow = (name: string) => ({ name, url: urlOf(name), enabled: true, publicKey: null, lastFetched: null })

beforeEach(() => {
  instance = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-theme-files-'))
  mockSafeFetch.mockReset()
})

afterEach(() => {
  fs.rmSync(instance, { recursive: true, force: true })
})

describe('L282: a registry added on one side is there on the other', () => {
  it('the server lists what the CLI added, and an add in the app keeps all of them', async () => {
    await addSource({ name: 'first', url: urlOf('first') })
    expect((await cli('add', urlOf('from-cli'), '--name', 'from-cli')).code).toBe(0)

    expect(await names()).toEqual(['first', 'from-cli'])

    await addSource({ name: 'last', url: urlOf('last') })
    expect(await names()).toEqual(['first', 'from-cli', 'last'])
    expect((await cli('list', '--json')).json.data.map((s: any) => s.name)).toEqual(['first', 'from-cli', 'last'])
  })

  it('a list an earlier CLI wrote is read, and its rows get the date of the next write', async () => {
    writeFile({ version: 1, sources: [row('app'), oldCliRow('old')] })
    const listed = await getSources()
    expect(listed.map((s) => s.name)).toEqual(['app', 'old'])
    expect(listed[1].publicKey).toBeUndefined()

    await addSource({ name: 'new', url: urlOf('new') })
    expect(readFile().sources.map((s: any) => [s.name, typeof s.addedAt])).toEqual([
      ['app', 'string'], ['old', 'string'], ['new', 'string'],
    ])
    expect(readFile().sources[0].addedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('a key given on the command line is the key the server checks with', async () => {
    await cli('add', urlOf('signed'), '--name', 'signed', '--key', 'ed25519:AAAA')
    expect((await getSources())[0]?.publicKey).toBe('ed25519:AAAA')
  })
})

describe('a row that does not fit', () => {
  const odd = { name: 'odd', url: 42, note: 'by hand' }

  it('hides no other row, and survives an add from either side unchanged', async () => {
    writeFile({ version: 1, sources: [row('good'), odd] })
    expect(await names()).toEqual(['good'])

    await addSource({ name: 'app', url: urlOf('app') })
    await cli('add', urlOf('cli'), '--name', 'cli')

    expect(await names()).toEqual(['good', 'app', 'cli'])
    expect(readFile().sources).toContainEqual(odd)
  })

  it('is named by the CLI, keeps its name taken, and can be removed', async () => {
    writeFile({ version: 1, sources: [row('good'), odd] })
    const list = await cli('list', '--json')
    expect(list.json.data.map((s: any) => s.name)).toEqual(['good'])
    expect(list.json.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'UNUSABLE_REGISTRY', message: expect.stringContaining('odd') }),
    ]))
    expect((await cli('add', urlOf('odd'), '--name', 'odd')).code).toBe(7)

    expect(await removeSource('odd')).toMatchObject({ name: 'odd' })
    expect(readFile().sources.map((s: any) => s.name)).toEqual(['good'])
  })

  it('is never made: an add the list could not read back is refused by both sides', async () => {
    writeFile({ version: 1, sources: [row('good')] })
    const before = fs.readFileSync(sourcesFile(), 'utf-8')

    await expect(addSource({ name: 'x'.repeat(101), url: urlOf('long') })).rejects.toThrow(/name/i)
    expect((await cli('add', 'not an address', '--name', 'bad')).code).toBe(2)

    expect(fs.readFileSync(sourcesFile(), 'utf-8')).toBe(before)
    expect(await names()).toEqual(['good'])
  })
})

describe('a list that cannot be read', () => {
  it.each([
    ['is not JSON', '{ "version": 1, "sources": ['],
    ['is empty', ''],
    ['was written by a later version', JSON.stringify({ version: 2, sources: [] })],
  ])('fails every read and write and is left as it is when it %s', async (_label, body) => {
    writeFile(body)

    await expect(getSources()).rejects.toThrow(/sources\.json/)
    await expect(addSource({ name: 'app', url: urlOf('app') })).rejects.toThrow(/sources\.json/)
    await expect(removeSource('app')).rejects.toThrow(/sources\.json/)
    for (const args of [['list'], ['add', urlOf('cli')], ['remove', 'cli'], ['refresh']]) {
      const res = await cli(...args)
      expect(res.code).toBe(1)
      expect(res.stderr).toContain('sources.json')
    }

    expect(fs.readFileSync(sourcesFile(), 'utf-8')).toBe(body)
  })
})

describe('a change made while a registry is being fetched', () => {
  const index = (name: string) => ({ registry: { name, url: urlOf(name), version: 1 }, themes: [] })

  it('survives the CLI refresh', async () => {
    await addSource({ name: 'slow', url: urlOf('slow') })
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async () => {
      await addSource({ name: 'meanwhile', url: urlOf('meanwhile') })
      return { ok: true, status: 200, text: async () => JSON.stringify(index('slow')) } as unknown as Response
    })
    try {
      expect((await cli('refresh')).code).toBe(0)
    } finally {
      fetchSpy.mockRestore()
    }
    const after = await getSources()
    expect(after.map((s) => s.name)).toEqual(['slow', 'meanwhile'])
    expect(after[0].lastFetched).toEqual(expect.any(String))
    expect(after[1].lastFetched).toBeNull()
  })

  it('a registry removed or pointed elsewhere meanwhile is not brought back or marked fetched', async () => {
    const source = await addSource({ name: 'moved', url: urlOf('moved') })
    mockSafeFetch.mockImplementation(async () => {
      await cli('remove', 'moved')
      await cli('add', urlOf('elsewhere'), '--name', 'moved')
      return { ok: true, status: 200, json: () => index('moved') }
    })
    await fetchRegistryIndex(source)
    expect(await getSources()).toEqual([expect.objectContaining({ name: 'moved', url: urlOf('elsewhere'), lastFetched: null })])
  })
})

describe('no list yet', () => {
  it('is no registries, and reading makes no file', async () => {
    expect(await getSources()).toEqual([])
    expect(await refreshAllRegistries()).toEqual({ registries: [], themes: [] })
    expect((await cli('list', '--json')).json.data).toEqual([])
    expect(fs.existsSync(sourcesFile())).toBe(false)
  })
})

describe('shared registry cache between server and CLI (S15.P8)', () => {
  const sampleTheme = (id: string, name: string) => ({
    id,
    name,
    version: '1.0.0',
    author: 'Tester',
    description: `${name} parlour theme`,
    tags: [id],
    supportsDarkMode: true,
    formatVersion: 2,
    downloadUrl: `https://shared.example.com/${id}.qtap-theme`,
    sha256: 'a'.repeat(64),
    publishedAt: '2026-01-01T00:00:00.000Z',
  })

  const fullIndex = (name: string, themes: Array<ReturnType<typeof sampleTheme>>) => ({
    registry: { name, url: urlOf(name), version: 1 as const },
    themes,
  })

  it('the CLI search finds a theme from a cache file the server wrote', async () => {
    await addSource({ name: 'shared', url: urlOf('shared') })
    mockSafeFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => fullIndex('shared', [sampleTheme('velvet', 'Velvet Dusk')]),
    })
    await refreshAllRegistries()

    const res = await runLine(['themes', 'search', 'velvet', '--data-dir', instance, '--json'])
    expect(res.code).toBe(0)
    expect(res.json.data).toEqual([expect.objectContaining({ id: 'velvet', registry: 'shared' })])
  })

  it('searchThemes on the server answers from a cache file the CLI refresh wrote, with no request', async () => {
    await cli('add', urlOf('cli-src'), '--name', 'cli-src')
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(fullIndex('cli-src', [sampleTheme('amber', 'Amber Hearth')])),
    } as unknown as Response)
    try {
      expect((await cli('refresh')).code).toBe(0)
    } finally {
      fetchSpy.mockRestore()
    }

    const found = await searchThemes('amber')
    expect(mockSafeFetch).not.toHaveBeenCalled()
    expect(found.themes.map((t) => t.id)).toEqual(['amber'])
    expect(found.registries).toEqual([
      expect.objectContaining({ name: 'cli-src', ok: true, themeCount: 1, error: null }),
    ])
  })

  it('the CLI refresh with only an unusable row reports that row as failed and exits 1', async () => {
    writeFile({ version: 1, sources: [{ name: 'broken', url: 42 }] })
    const res = await cli('refresh', '--json')
    expect(res.code).toBe(1)
    expect(res.json.error.details).toEqual([
      expect.objectContaining({ name: 'broken', ok: false, themeCount: null, error: expect.any(String) }),
    ])
  })
})

describe('a field a later version added to a row', () => {
  it('survives an add from either side', async () => {
    writeFile({ version: 1, sources: [{ ...row('good'), mirror: 'https://mirror.example.com' }] })
    await addSource({ name: 'app', url: urlOf('app') })
    await cli('add', urlOf('cli'), '--name', 'cli')
    expect(readFile().sources[0].mirror).toBe('https://mirror.example.com')
  })
})

/**
 * L322: the CLI made the first list without the official registry, and the
 * server adds it only while there is no list.
 */
describe('the official registry, when its public key is set', () => {
  const VARIABLES = ['QTAP_OFFICIAL_REGISTRY_PUBLIC_KEY', 'QUILLTAP_OFFICIAL_REGISTRY_PUBLIC_KEY'] as const
  const before = VARIABLES.map((name) => process.env[name])
  const OFFICIAL = 'Quilltap Official'

  /** The server reads the key once, as it starts: here it starts now. */
  const server = () => {
    let started!: typeof import('@/lib/themes/registry-client')
    jest.isolateModules(() => {
      started = require('@/lib/themes/registry-client')
    })
    return started
  }
  const listed = async () => (await server().getSources()).map((s) => s.name)

  beforeEach(() => VARIABLES.forEach((name) => delete process.env[name]))
  afterAll(() => {
    VARIABLES.forEach((name, at) => {
      if (before[at] === undefined) delete process.env[name]
      else process.env[name] = before[at]
    })
  })

  it.each(VARIABLES)('is in a list the CLI made first (%s)', async (name) => {
    process.env[name] = ' ed25519:OFFICIAL '
    expect((await cli('add', urlOf('mine'), '--name', 'mine')).code).toBe(0)

    expect(await server().getSources()).toEqual([
      expect.objectContaining({ name: OFFICIAL, publicKey: 'ed25519:OFFICIAL', trusted: true, enabled: true }),
      expect.objectContaining({ name: 'mine' }),
    ])
  })

  it('is listed by the CLI before there is a list, and reading makes no file', async () => {
    process.env.QTAP_OFFICIAL_REGISTRY_PUBLIC_KEY = 'ed25519:OFFICIAL'
    expect((await cli('list', '--json')).json.data.map((s: any) => s.name)).toEqual([OFFICIAL])
    expect(fs.existsSync(sourcesFile())).toBe(false)
  })

  it('does not come back once a person removed it, from either side', async () => {
    process.env.QTAP_OFFICIAL_REGISTRY_PUBLIC_KEY = 'ed25519:OFFICIAL'
    expect(await listed()).toEqual([OFFICIAL])
    expect((await cli('remove', OFFICIAL)).code).toBe(0)
    expect(await listed()).toEqual([])
    await cli('add', urlOf('mine'), '--name', 'mine')
    expect(await listed()).toEqual(['mine'])
  })

  it('can be removed with the CLI before there is a list, and stays away', async () => {
    process.env.QTAP_OFFICIAL_REGISTRY_PUBLIC_KEY = 'ed25519:OFFICIAL'
    expect((await cli('remove', OFFICIAL)).code).toBe(0)
    expect(await listed()).toEqual([])
  })

  it.each([undefined, '', '  '])('is not added with no key (%j)', async (key) => {
    if (key !== undefined) process.env.QTAP_OFFICIAL_REGISTRY_PUBLIC_KEY = key
    await cli('add', urlOf('mine'), '--name', 'mine')
    expect(await listed()).toEqual(['mine'])
  })
})
