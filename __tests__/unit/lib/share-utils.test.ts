/**
 * @jest-environment jsdom
 *
 * The one door to the system share sheet (`lib/share-utils.ts`): which route
 * is taken (the Electron shell's bridge, the browser's Web Share API, or
 * none), what each is sent, and how a browser's refusals are read — a closed
 * sheet, a click gone stale while the file was fetched, a file type it will
 * not carry.
 */

import {
  ShareUnavailableError,
  canShareFile,
  resetShareState,
  shareBlob,
  shareFileFromUrl,
  shareSupport,
} from '@/lib/share-utils'

type Bridge = NonNullable<Window['quilltap']>

function installShell(result: { ok: boolean; error?: string } = { ok: true }) {
  const share = jest.fn(async (_payload: QuilltapSharePayload) => result)
  window.quilltap = { share } as unknown as Bridge
  return share
}

function installBrowser(options: { canShare?: (data: ShareData) => boolean; share?: jest.Mock } = {}) {
  const share = options.share ?? jest.fn(async () => undefined)
  const canShare = jest.fn(options.canShare ?? (() => true))
  Object.defineProperty(navigator, 'share', { configurable: true, value: share })
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: canShare })
  return { share, canShare }
}

/** A stand-in for a fetched body: jsdom's Blob has no `arrayBuffer`. */
function bytes(text: string, type: string): Blob {
  const blob = new Blob([text], { type })
  if (typeof blob.arrayBuffer !== 'function') {
    Object.defineProperty(blob, 'arrayBuffer', { value: async () => new TextEncoder().encode(text).buffer })
  }
  return blob
}

function serveBytes(text = 'bytes', type = 'image/png', status = 200) {
  const fetchMock = jest.fn(async () => ({ ok: status < 400, status, blob: async () => bytes(text, type) }))
  global.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

function named(name: string): Error {
  const error = new Error(name)
  error.name = name
  return error
}

afterEach(() => {
  delete window.quilltap
  delete (navigator as unknown as Record<string, unknown>).share
  delete (navigator as unknown as Record<string, unknown>).canShare
  resetShareState()
})

describe('shareSupport', () => {
  it('is none where neither the shell nor the browser can share', () => {
    expect(shareSupport()).toBe('none')
    expect(canShareFile('photo.png')).toBe(false)
  })

  it('prefers the shell bridge to the browser API', () => {
    installBrowser()
    expect(shareSupport()).toBe('web')
    installShell()
    expect(shareSupport()).toBe('shell')
  })

  it('does not count a bridge that has no share method', () => {
    window.quilltap = { saveFile: jest.fn() } as unknown as Bridge
    expect(shareSupport()).toBe('none')
  })
})

describe('through the shell', () => {
  it('passes a same-origin URL through for the shell to download', async () => {
    const share = installShell()
    const fetchMock = serveBytes()

    const outcome = await shareFileFromUrl({
      url: '/api/v1/files/file-1',
      filename: 'conservatory.webp',
      anchor: { x: 12, y: 34 },
    })

    expect(outcome).toBe('shared')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(share).toHaveBeenCalledWith({
      title: 'conservatory.webp',
      files: [{ filename: 'conservatory.webp', url: '/api/v1/files/file-1' }],
      anchor: { x: 12, y: 34 },
    })
  })

  it('fetches a URL that is not on the app origin and sends its bytes', async () => {
    const share = installShell()
    serveBytes('abc')

    await shareFileFromUrl({ url: 'data:image/png;base64,YWJj', filename: 'inline.png' })

    const file = share.mock.calls[0][0].files![0]
    expect(file.url).toBeUndefined()
    expect(file.filename).toBe('inline.png')
    expect(new TextDecoder().decode(file.data)).toBe('abc')
  })

  it('sends bytes made in the page as data', async () => {
    const share = installShell()

    await shareBlob({ blob: Promise.resolve(bytes('graph', 'image/png')), filename: 'diagram.png', title: 'Plot' })

    const payload = share.mock.calls[0][0]
    expect(payload.title).toBe('Plot')
    expect(new TextDecoder().decode(payload.files![0].data)).toBe('graph')
  })

  it("rejects with the shell's reason when the shell refuses", async () => {
    installShell({ ok: false, error: 'foreign-url' })
    await expect(shareFileFromUrl({ url: '/api/v1/files/x', filename: 'x.png' })).rejects.toThrow('foreign-url')
  })

  it('offers every kind of file', () => {
    installShell()
    expect(canShareFile('archive.zip')).toBe(true)
    expect(canShareFile('no-extension')).toBe(true)
  })
})

describe('through the browser', () => {
  it('fetches the bytes and shares a File under the given name and type', async () => {
    const { share } = installBrowser()
    const fetchMock = serveBytes('png-bytes', 'application/octet-stream')

    const outcome = await shareFileFromUrl({
      url: '/api/v1/mount-points/store-a/files/cover.png?raw=1',
      filename: 'cover.png',
      title: 'The cover',
    })

    expect(outcome).toBe('shared')
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/mount-points/store-a/files/cover.png?raw=1')
    const data = share.mock.calls[0][0] as ShareData
    expect(data.title).toBe('The cover')
    expect(data.files).toHaveLength(1)
    expect(data.files![0].name).toBe('cover.png')
    // The response was relabelled octet-stream; the extension decides.
    expect(data.files![0].type).toBe('image/png')
  })

  it('takes the type from the response when the name says nothing', async () => {
    const { share } = installBrowser()
    serveBytes('x', 'image/webp')

    await shareFileFromUrl({ url: '/api/v1/files/f', filename: 'untitled' })

    expect((share.mock.calls[0][0] as ShareData).files![0].type).toBe('image/webp')
  })

  it('prefers a known MIME type to the extension', async () => {
    const { share } = installBrowser()
    serveBytes()

    await shareFileFromUrl({ url: '/api/v1/files/f', filename: 'scan.bin', mimeType: 'application/pdf' })

    expect((share.mock.calls[0][0] as ShareData).files![0].type).toBe('application/pdf')
  })

  it('reads a closed sheet as cancelled, not as a failure', async () => {
    installBrowser({ share: jest.fn(async () => { throw named('AbortError') }) })
    serveBytes()
    await expect(shareFileFromUrl({ url: '/api/v1/files/f', filename: 'a.png' })).resolves.toBe('cancelled')
  })

  it('keeps the file when the click went stale, and shares it at once on the next press', async () => {
    const share = jest.fn()
      .mockRejectedValueOnce(named('NotAllowedError'))
      .mockResolvedValueOnce(undefined)
    installBrowser({ share })
    const fetchMock = serveBytes()
    const request = { url: '/api/v1/files/big', filename: 'backdrop.png' }

    await expect(shareFileFromUrl(request)).resolves.toBe('retry')
    await expect(shareFileFromUrl(request)).resolves.toBe('shared')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const first = (share.mock.calls[0][0] as ShareData).files![0]
    const second = (share.mock.calls[1][0] as ShareData).files![0]
    expect(second).toBe(first)
  })

  it('treats a refusal of a file that was already waiting as a real refusal', async () => {
    installBrowser({ share: jest.fn(async () => { throw named('NotAllowedError') }) })
    serveBytes()
    const request = { url: '/api/v1/files/big', filename: 'backdrop.png' }

    await expect(shareFileFromUrl(request)).resolves.toBe('retry')
    await expect(shareFileFromUrl(request)).rejects.toMatchObject({ name: 'NotAllowedError' })
  })

  it('does not keep page-made bytes without a retry key', async () => {
    installBrowser({ share: jest.fn(async () => { throw named('NotAllowedError') }) })
    await expect(
      shareBlob({ blob: bytes('text', 'text/plain'), filename: 'notes.txt' }),
    ).rejects.toMatchObject({ name: 'NotAllowedError' })
  })

  it('keeps page-made bytes that carry a retry key', async () => {
    const share = jest.fn()
      .mockRejectedValueOnce(named('NotAllowedError'))
      .mockResolvedValueOnce(undefined)
    installBrowser({ share })
    const make = jest.fn(async () => bytes('graph', 'image/png'))

    await expect(shareBlob({ blob: make(), filename: 'diagram.png', retryKey: 'false:<svg/>' })).resolves.toBe('retry')
    await expect(shareBlob({ blob: make(), filename: 'diagram.png', retryKey: 'false:<svg/>' })).resolves.toBe('shared')

    expect((share.mock.calls[1][0] as ShareData).files![0]).toBe((share.mock.calls[0][0] as ShareData).files![0])
  })

  it('shares a text document the browser will not carry as a file as plain text', async () => {
    const { share } = installBrowser({ canShare: () => false })
    const file = new File(['# Chapter one'], 'chapter-one.md', { type: 'text/markdown' })
    if (typeof file.text !== 'function') Object.defineProperty(File.prototype, 'text', {
      configurable: true,
      value() { return Promise.resolve('# Chapter one') },
    })
    serveBytes('# Chapter one', 'text/markdown')

    expect(canShareFile('chapter-one.md')).toBe(true)
    await expect(
      shareFileFromUrl({ url: '/api/v1/mount-points/s/files/chapter-one.md?raw=1', filename: 'chapter-one.md' }),
    ).resolves.toBe('shared')

    expect(share).toHaveBeenCalledWith({ title: 'chapter-one.md', text: '# Chapter one' })
  })

  it('offers no share for a binary the browser will not carry', async () => {
    installBrowser({ canShare: () => false })
    serveBytes('zip', 'application/zip')

    expect(canShareFile('archive.zip')).toBe(false)
    await expect(shareFileFromUrl({ url: '/api/v1/files/z', filename: 'archive.zip' })).rejects.toBeInstanceOf(
      ShareUnavailableError,
    )
  })

  it('asks the browser once per kind of file', () => {
    const { canShare } = installBrowser()
    expect(canShareFile('a.png')).toBe(true)
    expect(canShareFile('b.png')).toBe(true)
    expect(canShareFile('c.pdf')).toBe(true)
    expect(canShare).toHaveBeenCalledTimes(2)
    const asked = canShare.mock.calls[0][0] as ShareData
    expect(asked.files![0].name).toBe('a.png')
    expect(asked.files![0].type).toBe('image/png')
  })

  it('fails when the bytes cannot be fetched', async () => {
    installBrowser()
    serveBytes('', 'text/plain', 404)
    await expect(shareFileFromUrl({ url: '/api/v1/files/gone', filename: 'gone.png' })).rejects.toThrow('404')
  })
})

describe('with no route', () => {
  it('refuses to share', async () => {
    await expect(shareFileFromUrl({ url: '/api/v1/files/f', filename: 'a.png' })).rejects.toBeInstanceOf(
      ShareUnavailableError,
    )
    await expect(shareBlob({ blob: new Blob(['x']), filename: 'a.txt' })).rejects.toBeInstanceOf(ShareUnavailableError)
  })
})
