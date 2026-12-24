/**
 * @jest-environment jsdom
 */
/**
 * Saving files: the anchor click in a browser, the preload bridge inside the
 * Electron shell, the `download=1` flag, and a failed image fetch.
 */

import {
  downloadFetchedFile,
  downloadGalleryEntry,
  downloadImageUrl,
  triggerDownload,
  triggerUrlDownload,
  withDownloadFlag,
} from '@/lib/download-utils'

interface Clicked {
  href: string | null
  download: string
  attached: boolean
}

const clicked: Clicked[] = []
const realFetch = global.fetch
let createObjectURL: jest.Mock
let revokeObjectURL: jest.Mock

beforeEach(() => {
  clicked.length = 0
  createObjectURL = jest.fn(() => 'blob:made-1')
  revokeObjectURL = jest.fn()
  Object.assign(URL, { createObjectURL, revokeObjectURL })
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ href: this.getAttribute('href'), download: this.download, attached: this.isConnected })
  })
})

afterEach(() => {
  jest.restoreAllMocks()
  delete (window as unknown as { quilltap?: unknown }).quilltap
  global.fetch = realFetch
})

function shell() {
  const bridge = {
    saveFile: jest.fn(async () => false),
    downloadUrl: jest.fn(async () => undefined),
  }
  ;(window as unknown as { quilltap: unknown }).quilltap = bridge
  return bridge
}

const BYTES = new ArrayBuffer(4)
const fakeBlob = { arrayBuffer: async () => BYTES } as unknown as Blob

describe('in a browser', () => {
  it('saves a blob by clicking an attached link, then tidies both away', async () => {
    await triggerDownload(fakeBlob, 'notes.qtap')
    expect(createObjectURL).toHaveBeenCalledWith(fakeBlob)
    expect(clicked).toEqual([{ href: 'blob:made-1', download: 'notes.qtap', attached: true }])
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:made-1')
    expect(document.querySelector('a')).toBeNull()
  })

  it('saves a URL the same way', async () => {
    await triggerUrlDownload('/api/v1/files/f1', 'backup.zip')
    expect(clicked).toEqual([{ href: '/api/v1/files/f1', download: 'backup.zip', attached: true }])
    expect(document.querySelector('a')).toBeNull()
  })

  it('is not taken for the shell when the bridge cannot save', async () => {
    ;(window as unknown as { quilltap: unknown }).quilltap = {}
    await triggerUrlDownload('/x', 'x.zip')
    expect(clicked).toHaveLength(1)
  })
})

describe('inside the Electron shell', () => {
  it('hands a blob’s bytes to the save dialog, cancelled or not', async () => {
    const bridge = shell()
    await triggerDownload(fakeBlob, 'notes.qtap')
    expect(bridge.saveFile).toHaveBeenCalledWith(BYTES, 'notes.qtap')
    expect(clicked).toEqual([])
  })

  it('streams a URL through the shell', async () => {
    const bridge = shell()
    await triggerUrlDownload('/api/v1/files/f1', 'backup.zip')
    expect(bridge.downloadUrl).toHaveBeenCalledWith('/api/v1/files/f1')
    expect(clicked).toEqual([])
  })
})

describe('downloadFetchedFile', () => {
  it('fetches the URL and saves what came back', async () => {
    const fetchMock = jest.fn(async () => ({ ok: true, status: 200, blob: async () => fakeBlob }))
    global.fetch = fetchMock as unknown as typeof fetch
    await downloadFetchedFile('/img/1', 'one.png')
    expect(fetchMock).toHaveBeenCalledWith('/img/1')
    expect(createObjectURL).toHaveBeenCalledWith(fakeBlob)
    expect(clicked[0].download).toBe('one.png')
  })

  it('throws with the status, and saves nothing, on a refusal', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 404, blob: async () => fakeBlob })) as unknown as typeof fetch
    await expect(downloadFetchedFile('/img/1', 'one.png')).rejects.toThrow('Failed to fetch image (404)')
    expect(clicked).toEqual([])
  })
})

describe('withDownloadFlag', () => {
  it.each([
    ['/a/b', '/a/b?download=1'],
    ['/a?x=2', '/a?x=2&download=1'],
    ['/a#top', '/a?download=1#top'],
    ['/a?x=2#top?y', '/a?x=2&download=1#top?y'],
    ['/a?download=1', '/a?download=1'],
    ['/a?x=2&download=true', '/a?x=2&download=true'],
    ['/a?download=1&x=2', '/a?download=1&x=2'],
    ['/a?download=10', '/a?download=10&download=1'],
    ['/a?nodownload=1', '/a?nodownload=1&download=1'],
  ])('turns %s into %s', (from, to) => {
    expect(withDownloadFlag(from)).toBe(to)
  })
})

describe('images served inline', () => {
  it('asks for an attachment by URL', async () => {
    await downloadImageUrl('/img/1?v=3', 'bg.webp')
    expect(clicked).toEqual([{ href: '/img/1?v=3&download=1', download: 'bg.webp', attached: true }])
  })

  it('names a gallery entry’s file in the browser', async () => {
    await downloadGalleryEntry({ url: '/img/2', filename: 'two.png' })
    expect(clicked).toEqual([{ href: '/img/2?download=1', download: 'two.png', attached: true }])
  })

  it('streams a gallery entry through the shell', async () => {
    const bridge = shell()
    await downloadGalleryEntry({ url: '/img/2', filename: 'two.png' })
    expect(bridge.downloadUrl).toHaveBeenCalledWith('/img/2?download=1')
  })
})
