/**
 * Unit tests for lib/mount-index/converters/index.ts
 *
 * `convertBufferToPlainText` is the one answer to "what text does this file
 * have" for every indexer, folder-backed or database-backed. Text formats are
 * their own text, headings and all (#400); PDF and DOCX are routed to their
 * extractors.
 */

import { describe, it, expect } from '@jest/globals'

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}))

// Mock docx converter's dependency (mammoth) so it doesn't crash
jest.mock(
  'mammoth',
  () => ({
    extractRawText: jest.fn().mockResolvedValue({ value: 'docx content', messages: [] }),
  }),
  { virtual: true }
)

import { convertBufferToPlainText } from '@/lib/mount-index/converters/index'

describe('convertBufferToPlainText', () => {
  it('returns a txt file verbatim', async () => {
    const result = await convertBufferToPlainText(Buffer.from('Plain text content.'), 'txt')
    expect(result).toBe('Plain text content.')
  })

  it('keeps Markdown whole, headings and frontmatter included, for the chunker to read', async () => {
    const markdown = '---\ntags: [lore]\n---\n# Title\n\n## Section\n\nBody **text**.'
    const result = await convertBufferToPlainText(Buffer.from(markdown), 'markdown')
    expect(result).toBe(markdown)
  })

  it('returns JSON and JSON Lines as they are', async () => {
    expect(await convertBufferToPlainText(Buffer.from('{"a":1}'), 'json')).toBe('{"a":1}')
    expect(await convertBufferToPlainText(Buffer.from('{"a":1}\n{"b":2}'), 'jsonl')).toBe('{"a":1}\n{"b":2}')
  })

  it('routes a DOCX to its extractor', async () => {
    const result = await convertBufferToPlainText(Buffer.from('PK fake docx'), 'docx')
    expect(result).toBe('docx content')
  })

  it('returns empty text for an empty PDF', async () => {
    expect(await convertBufferToPlainText(Buffer.alloc(0), 'pdf')).toBe('')
  })
})
