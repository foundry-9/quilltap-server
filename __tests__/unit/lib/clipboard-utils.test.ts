/**
 * @jest-environment jsdom
 */

/**
 * Copying pictures: the standard Clipboard API first (PNG only, converting on a
 * canvas), the Electron bridge when it refuses, and the errors when neither will.
 */

import { copyImageToClipboard, copyPngBlobToClipboard } from '@/lib/clipboard-utils'

class FakeClipboardItem {
  constructor(public items: Record<string, Blob | Promise<Blob>>) {}
}

const write = jest.fn()
const bridge = jest.fn()
const realFetch = global.fetch
const realImage = global.Image
let imageFails = false
let loadedSrc = ''
let context: { drawImage: jest.Mock } | null
let canvasResult: Blob | null
let drawnSize: [number, number] | null

const png = new Blob(['png-bytes'], { type: 'image/png' })
const webp = new Blob(['webp-bytes'], { type: 'image/webp' })
const converted = new Blob(['converted'], { type: 'image/png' })

function serve(blob: Blob) {
  global.fetch = jest.fn(async () => ({ blob: async () => blob })) as unknown as typeof fetch
}

beforeEach(() => {
  write.mockReset().mockResolvedValue(undefined)
  bridge.mockReset().mockResolvedValue(true)
  imageFails = false
  context = { drawImage: jest.fn() }
  canvasResult = converted
  drawnSize = null
  ;(global as unknown as { ClipboardItem: unknown }).ClipboardItem = FakeClipboardItem
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } })
  delete (window as unknown as { quilltap?: unknown }).quilltap
  global.Image = class {
    naturalWidth = 40
    naturalHeight = 30
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(value: string) {
      loadedSrc = value
      queueMicrotask(() => (imageFails ? this.onerror?.() : this.onload?.()))
    }
  } as unknown as typeof Image
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never)
  jest.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb, type) {
    drawnSize = [this.width, this.height]
    cb(type === 'image/png' ? canvasResult : null)
  })
})

afterEach(() => {
  global.fetch = realFetch
  global.Image = realImage
  jest.restoreAllMocks()
})

const useBridge = () => {
  ;(window as unknown as { quilltap: unknown }).quilltap = { copyImageToClipboard: bridge }
}
const written = async () => (write.mock.calls[0][0][0] as FakeClipboardItem).items['image/png']
const dataUrlOf = (text: string, type: string) => `data:${type};base64,${Buffer.from(text).toString('base64')}`

describe('copyImageToClipboard', () => {
  it('writes a PNG as it came', async () => {
    serve(png)
    await expect(copyImageToClipboard('/a.png')).resolves.toBe(true)
    expect(global.fetch).toHaveBeenCalledWith('/a.png')
    expect(await written()).toBe(png)
  })

  it('redraws another type as PNG, loaded from a data URL at its own size', async () => {
    serve(webp)
    await expect(copyImageToClipboard('/a.webp')).resolves.toBe(true)
    expect(loadedSrc).toBe(dataUrlOf('webp-bytes', 'image/webp'))
    expect(drawnSize).toEqual([40, 30])
    expect(context!.drawImage).toHaveBeenCalled()
    expect(await written()).toBe(converted)
  })

  it('does not use the bridge when the standard write works', async () => {
    serve(png)
    useBridge()
    await copyImageToClipboard('/a.png')
    expect(bridge).not.toHaveBeenCalled()
  })

  it.each([
    ['the write is refused', () => write.mockRejectedValue(new Error('denied'))],
    ['the picture will not load', () => { imageFails = true }],
    ['there is no 2d context', () => { context = null }],
    ['the canvas gives nothing', () => { canvasResult = null }],
  ])('hands the original to the bridge when %s', async (_name, arrange) => {
    serve(webp)
    useBridge()
    bridge.mockResolvedValue(false)
    arrange()
    await expect(copyImageToClipboard('/a.webp')).resolves.toBe(false)
    expect(bridge).toHaveBeenCalledWith(dataUrlOf('webp-bytes', 'image/webp'))
  })

  it('throws when the write is refused and there is no bridge', async () => {
    serve(png)
    write.mockRejectedValue(new Error('denied'))
    await expect(copyImageToClipboard('/a.png')).rejects.toThrow('No clipboard write method available')
  })
})

describe('copyPngBlobToClipboard', () => {
  it('claims the write before the picture is ready', async () => {
    let finish!: (b: Blob) => void
    const pending = new Promise<Blob>((resolve) => { finish = resolve })
    const done = copyPngBlobToClipboard(pending)
    expect(write).toHaveBeenCalledTimes(1)
    expect((write.mock.calls[0][0][0] as FakeClipboardItem).items['image/png']).toBe(pending)
    finish(png)
    await done
  })

  it('gives the bridge the picture when the write is refused', async () => {
    useBridge()
    write.mockRejectedValue(new Error('denied'))
    await copyPngBlobToClipboard(Promise.resolve(png))
    expect(bridge).toHaveBeenCalledWith(dataUrlOf('png-bytes', 'image/png'))
  })

  it('passes the refusal on when there is no bridge', async () => {
    write.mockRejectedValue(new Error('denied'))
    await expect(copyPngBlobToClipboard(Promise.resolve(png))).rejects.toThrow('denied')
  })

  it('says why the picture failed, not the clipboard', async () => {
    write.mockRejectedValue(new Error('denied'))
    await expect(copyPngBlobToClipboard(Promise.reject(new Error('could not draw')))).rejects.toThrow('could not draw')
  })

  it('throws when the bridge refuses too', async () => {
    useBridge()
    bridge.mockResolvedValue(false)
    write.mockRejectedValue(new Error('denied'))
    await expect(copyPngBlobToClipboard(Promise.resolve(png))).rejects.toThrow('The Electron clipboard refused the image')
  })
})
