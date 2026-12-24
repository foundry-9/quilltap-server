/**
 * The theme draft requests: their addresses, methods and bodies, the order a
 * save writes in, and the export's file name and refusal.
 */

import { ApiFetchError } from '@/lib/query/fetcher'
import {
  createThemeDraft,
  deleteThemeDraft,
  exportThemeDraft,
  fetchThemeDraft,
  fetchThemeDrafts,
  importThemeDraft,
  installThemeDraft,
  saveThemeDraft,
  themeDraftAction,
  themeDraftUpload,
} from '@/lib/ui/theme-editor/drafts-client'

const realFetch = global.fetch
let fetchMock: jest.Mock
const ok = (payload: unknown) => ({ ok: true, status: 200, json: async () => payload })

beforeEach(() => {
  fetchMock = jest.fn(async () => ok({ draft: { id: 'd' } }))
  global.fetch = fetchMock as unknown as typeof fetch
})

afterAll(() => {
  global.fetch = realFetch
})

const calls = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    url,
    method: init?.method ?? 'GET',
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    keepalive: init?.keepalive,
  }))

const file = new File(['x'], 'dusk.qtap-theme')

describe('reads and whole-draft writes', () => {
  it('lists and reads drafts', async () => {
    fetchMock.mockResolvedValueOnce(ok({ drafts: [] }))
    await expect(fetchThemeDrafts()).resolves.toEqual({ drafts: [] })
    await expect(fetchThemeDraft('a b')).resolves.toEqual({ id: 'd' })
    expect(calls().map((c) => c.url)).toEqual(['/api/v1/theme-drafts', '/api/v1/theme-drafts/a%20b'])
  })

  it('creates, deletes and installs', async () => {
    await expect(createThemeDraft({ name: 'Dusk', from: 'art-deco' })).resolves.toEqual({ id: 'd' })
    await deleteThemeDraft('d')
    fetchMock.mockResolvedValueOnce(ok({ result: { themeId: 't' } }))
    await expect(installThemeDraft('d')).resolves.toEqual({ themeId: 't' })
    expect(calls()).toMatchObject([
      { url: '/api/v1/theme-drafts', method: 'POST', body: { name: 'Dusk', from: 'art-deco' } },
      { url: '/api/v1/theme-drafts/d', method: 'DELETE' },
      { url: '/api/v1/theme-drafts/d?action=install', method: 'POST' },
    ])
  })

  it('imports a theme file', async () => {
    await importThemeDraft(file)
    const [sent] = calls()
    expect(sent).toMatchObject({ url: '/api/v1/theme-drafts?action=import', method: 'POST' })
    expect((sent.body.get('file') as File).name).toBe('dusk.qtap-theme')
  })

  it('uploads a file to an action with the fields that are set', async () => {
    await themeDraftUpload('d', 'add font', file, { family: 'Inter', weight: undefined })
    const [sent] = calls()
    expect(sent).toMatchObject({ url: '/api/v1/theme-drafts/d?action=add%20font', method: 'POST' })
    expect([...sent.body.keys()]).toEqual(['file', 'family'])
    expect(sent.body.get('family')).toBe('Inter')
  })

  it('posts a JSON action, encoded', async () => {
    await themeDraftAction('d', 'a&b', { x: 1 }, { keepalive: true })
    expect(calls()).toEqual([{ url: '/api/v1/theme-drafts/d?action=a%26b', method: 'POST', body: { x: 1 }, keepalive: true }])
  })
})

describe('saveThemeDraft', () => {
  const revisions = { revision: 'r1', manifestRevision: 'm1', stylesRevision: 's1' }
  const item = '/api/v1/theme-drafts/d'
  const tokens = { colors: {} } as never

  it('writes the manifest, then the tokens, then the stylesheet, and answers the last', async () => {
    let n = 0
    fetchMock.mockImplementation(async () => ok({ draft: { id: `v${++n}` } }))
    await expect(
      saveThemeDraft('d', { ...revisions, name: 'Dusk', tokens, css: '' }, { keepalive: true }),
    ).resolves.toEqual({ id: 'v3' })
    expect(calls()).toEqual([
      {
        url: `${item}?action=set-manifest`,
        method: 'POST',
        body: { manifestRevision: 'm1', fields: { name: 'Dusk' } },
        keepalive: true,
      },
      { url: item, method: 'PUT', body: { revision: 'r1', tokens: { colors: {} } }, keepalive: true },
      { url: item, method: 'PUT', body: { stylesRevision: 's1', css: '' }, keepalive: true },
    ])
  })

  it('sends a description alone as a manifest change', async () => {
    await saveThemeDraft('d', { ...revisions, description: '' })
    expect(calls()).toHaveLength(1)
    expect(calls()[0].body).toEqual({ manifestRevision: 'm1', fields: { description: '' } })
  })

  it('only reads when there is nothing to write, or a stylesheet with no revision', async () => {
    await expect(saveThemeDraft('d', { revision: 'r1', manifestRevision: 'm1', css: 'a{}' })).resolves.toEqual({ id: 'd' })
    expect(calls()).toMatchObject([{ url: item, method: 'GET' }])
  })

  it('stops at a refused write', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 409, statusText: 'Conflict', json: async () => ({}) })
    await expect(saveThemeDraft('d', { ...revisions, name: 'x', tokens })).rejects.toMatchObject({ status: 409 })
    expect(calls()).toHaveLength(1)
  })
})

describe('exportThemeDraft', () => {
  const blob = { size: 1 }
  const download = (disposition: string | null) =>
    fetchMock.mockResolvedValue({ ok: true, status: 200, blob: async () => blob, headers: { get: () => disposition } })

  it("takes the server's file name", async () => {
    download('attachment; filename="dusk-1.qtap-theme"')
    await expect(exportThemeDraft('d', 'theme')).resolves.toEqual({ blob, fileName: 'dusk-1.qtap-theme' })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/theme-drafts/d?action=export&form=theme')
  })

  it('names the file itself when the server does not', async () => {
    download(null)
    await expect(exportThemeDraft('d', 'theme')).resolves.toMatchObject({ fileName: 'd.qtap-theme' })
    await expect(exportThemeDraft('d', 'draft')).resolves.toMatchObject({ fileName: 'd-draft.qtap-theme' })
  })

  it("throws with the server's body, or with none", async () => {
    const info = { details: { errors: ['bad'] } }
    fetchMock.mockResolvedValue({ ok: false, status: 422, statusText: 'Unprocessable', json: async () => info })
    await expect(exportThemeDraft('d', 'theme')).rejects.toMatchObject({ status: 422, info })
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Error',
      json: async () => {
        throw new Error('html')
      },
    })
    const err = await exportThemeDraft('d', 'theme').catch((e) => e)
    expect(err).toBeInstanceOf(ApiFetchError)
    expect(err.status).toBe(500)
    expect(err.info).toBeUndefined()
  })
})
