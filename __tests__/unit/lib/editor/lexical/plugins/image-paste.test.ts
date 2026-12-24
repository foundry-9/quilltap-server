/**
 * @jest-environment jsdom
 */

/**
 * Pasting an image: the first image on the clipboard goes to the callback under
 * a stamped name; anything else is left to the editor's own paste.
 */

import { COMMAND_PRIORITY_LOW, PASTE_COMMAND } from 'lexical'

import { registerImagePaste } from '@/lib/editor/lexical/plugins/image-paste'
import { mountPluginEditor, type PluginHarness } from '../../../../../helpers/lexical-plugin-harness'

const item = (type: string, file: File | null) => ({ type, getAsFile: () => file })
const png = (name = 'shot.png') => new File(['abc'], name, { type: 'image/png' })

describe('registerImagePaste', () => {
  let harness: PluginHarness
  let onImagePaste: jest.Mock
  let fellThrough: jest.Mock
  let stop: () => void

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(1700000000000)
    onImagePaste = jest.fn(async () => {})
    fellThrough = jest.fn(() => true)
    harness = mountPluginEditor()
    // Stands for the editor's own paste handling, which comes after.
    harness.editor.registerCommand(PASTE_COMMAND, fellThrough, COMMAND_PRIORITY_LOW)
    stop = registerImagePaste(harness.editor, { onImagePaste })
  })

  afterEach(() => {
    harness.unmount()
    jest.restoreAllMocks()
  })

  function paste(event: unknown) {
    harness.editor.dispatchCommand(PASTE_COMMAND, event as ClipboardEvent)
  }
  const pasteItems = (...items: unknown[]) => {
    const preventDefault = jest.fn()
    paste({ clipboardData: { items }, preventDefault })
    return preventDefault
  }

  it('hands over the first image, renamed, and takes the paste', () => {
    const preventDefault = pasteItems(
      item('text/plain', null),
      item('image/png', png()),
      item('image/jpeg', new File(['d'], 'second.jpg', { type: 'image/jpeg' })),
    )

    expect(onImagePaste).toHaveBeenCalledTimes(1)
    const file = onImagePaste.mock.calls[0][0] as File
    expect(file.name).toBe('pasted-image-1700000000000.png')
    expect(file.type).toBe('image/png')
    expect(file.size).toBe(3)
    expect(preventDefault).toHaveBeenCalled()
    expect(fellThrough).not.toHaveBeenCalled()
  })

  it('names the file by its own type', () => {
    pasteItems(item('image/jpeg', new File(['d'], 'a', { type: 'image/jpeg' })))
    expect(onImagePaste.mock.calls[0][0].name).toBe('pasted-image-1700000000000.jpeg')
  })

  it('calls an SVG .svg', () => {
    pasteItems(item('image/svg+xml', new File(['<svg/>'], 'a', { type: 'image/svg+xml' })))
    expect(onImagePaste.mock.calls[0][0].name).toBe('pasted-image-1700000000000.svg')
  })

  it('calls a file with no type a png', () => {
    pasteItems(item('image/png', new File(['d'], 'a')))
    expect(onImagePaste.mock.calls[0][0].name).toBe('pasted-image-1700000000000.png')
  })

  it('takes the paste even when the image yields no file', () => {
    const preventDefault = pasteItems(item('image/png', null))
    expect(onImagePaste).not.toHaveBeenCalled()
    expect(preventDefault).toHaveBeenCalled()
    expect(fellThrough).not.toHaveBeenCalled()
  })

  it('leaves a text paste to the editor', () => {
    const preventDefault = pasteItems(item('text/plain', null))
    expect(onImagePaste).not.toHaveBeenCalled()
    expect(preventDefault).not.toHaveBeenCalled()
    expect(fellThrough).toHaveBeenCalled()
  })

  it.each([
    ['no clipboard data', { clipboardData: null }],
    ['an event that is not a clipboard event', {}],
  ])('leaves %s to the editor', (_what, event) => {
    paste(event)
    expect(onImagePaste).not.toHaveBeenCalled()
    expect(fellThrough).toHaveBeenCalled()
  })

  it('stops listening once unregistered', () => {
    stop()
    pasteItems(item('image/png', png()))
    expect(onImagePaste).not.toHaveBeenCalled()
    expect(fellThrough).toHaveBeenCalled()
  })
})
