/**
 * The wardrobe item picture requests: addresses, methods and bodies, and the
 * error a refusal becomes.
 */

import {
  deleteWardrobeItemImage,
  generateWardrobeItemImage,
  linkWardrobeItemImage,
  setCurrentWardrobeItemImage,
  uploadWardrobeItemImage,
  wardrobeImagesContainerKey,
  wardrobeImageThumbnailUrl,
  wardrobeImageUrl,
  wardrobeItemImagesUrl,
  WardrobeImageRequestError,
} from '@/lib/wardrobe/item-images-client'

const realFetch = global.fetch
let fetchMock: jest.Mock
const container = { scope: 'project' as const, id: 'p 1' }
const address = (action: string) => `/api/v1/wardrobe/i%201/images?scope=project&id=p+1&action=${action}`

beforeEach(() => {
  fetchMock = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ current: 'f' }) }))
  global.fetch = fetchMock as unknown as typeof fetch
})

afterAll(() => {
  global.fetch = realFetch
})

const sent = () => {
  const [url, init] = fetchMock.mock.calls[0]
  return { url, method: init.method, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body }
}

describe('addresses', () => {
  it('spells the images route', () => {
    expect(wardrobeItemImagesUrl('i', { scope: 'general', id: null })).toBe('/api/v1/wardrobe/i/images?scope=general')
    expect(wardrobeItemImagesUrl('i 1', container, 'upload')).toBe(address('upload'))
    expect(wardrobeImageUrl('f')).toBe('/api/v1/files/f')
    expect(wardrobeImageThumbnailUrl('f')).toBe('/api/v1/files/f?action=thumbnail')
    expect(wardrobeImagesContainerKey(container)).toBe('project:p 1')
  })
})

describe('the writes', () => {
  it('generates with the designated profile unless one is named', async () => {
    await expect(generateWardrobeItemImage('i 1', container)).resolves.toEqual({ current: 'f' })
    expect(sent()).toEqual({ url: address('generate'), method: 'POST', body: {} })
    fetchMock.mockClear()
    await generateWardrobeItemImage('i 1', container, 'prof')
    expect(sent().body).toEqual({ imageProfileId: 'prof' })
  })

  it('uploads a file, marked uploaded unless imported', async () => {
    await uploadWardrobeItemImage('i 1', container, new File(['x'], 'a.png'))
    const first = sent()
    expect(first).toMatchObject({ url: address('upload'), method: 'POST' })
    expect((first.body.get('file') as File).name).toBe('a.png')
    expect(first.body.get('kind')).toBe('uploaded')
    fetchMock.mockClear()
    await uploadWardrobeItemImage('i 1', container, new File(['x'], 'a.png'), 'imported')
    expect(sent().body.get('kind')).toBe('imported')
  })

  it.each([
    ['link-image', linkWardrobeItemImage],
    ['set-current', setCurrentWardrobeItemImage],
    ['delete-image', deleteWardrobeItemImage],
  ] as const)('%s sends the link id', async (action, call) => {
    await call('i 1', container, 'l-1')
    expect(sent()).toEqual({ url: address(action), method: 'POST', body: { linkId: 'l-1' } })
  })
})

describe('refusals', () => {
  const fail = (json: () => Promise<unknown>) => fetchMock.mockResolvedValue({ ok: false, status: 422, json })
  const caught = () => generateWardrobeItemImage('i', container).catch((e) => e)

  it("carries the server's sentence, status and provider trail", async () => {
    const details = { trail: [], refused: true }
    fail(async () => ({ error: 'The desk declined', details }))
    const err = await caught()
    expect(err).toBeInstanceOf(WardrobeImageRequestError)
    expect(err).toMatchObject({ message: 'The desk declined', status: 422, refusal: details })
  })

  it('has no refusal for other details', async () => {
    fail(async () => ({ error: 'Bad', details: [{ path: 'x' }] }))
    expect((await caught()).refusal).toBeNull()
    fail(async () => ({ error: 'Bad', details: 'words' }))
    expect((await caught()).refusal).toBeNull()
  })

  it('says the status when there is no body', async () => {
    fail(async () => {
      throw new Error('html')
    })
    expect(await caught()).toMatchObject({ message: 'Request failed (422)', refusal: null })
  })
})
