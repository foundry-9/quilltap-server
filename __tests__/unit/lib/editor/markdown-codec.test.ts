/**
 * The view-less Markdown codec writes what the editors write: every document
 * of the editor pin, loaded and saved through it, comes out as the pin
 * recorded from the mounted Lexical editor.
 */

import { MarkdownCodec } from '@/lib/editor/markdown-codec'

import record from '../../../../web/src/app/editor/pin/lexical-pin.json'

interface PinRecord {
  name: string
  md: string
  saved: string
}

describe('MarkdownCodec', () => {
  it('has a pin to hold to', () => {
    expect((record as PinRecord[]).length).toBeGreaterThan(200)
  })

  it.each((record as PinRecord[]).map((entry) => [entry.name, entry] as const))('saves what the editor saves: %s', (_name, entry) => {
    const codec = new MarkdownCodec()
    expect(codec.save(codec.load(entry.md))).toBe(entry.saved)
  })

  it('gives an empty document one empty paragraph', () => {
    const codec = new MarkdownCodec()
    const tree = codec.load('')
    expect(tree.root.children).toHaveLength(1)
    expect(codec.save(tree)).toBe('')
  })
})
