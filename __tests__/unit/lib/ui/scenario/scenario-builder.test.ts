/**
 * @jest-environment jsdom
 *
 * `describeHostActivity` (`lib/ui/scenario/scenario-builder`).
 */

import { describeHostActivity } from '@/lib/ui/scenario/scenario-builder'

describe('describeHostActivity', () => {
  it('describes a web search by its query', () => {
    expect(describeHostActivity({ name: 'search_web', arguments: { query: 'Gare du Nord' } })).toBe(
      'Consulting the wider world about “Gare du Nord”',
    )
  })

  it('describes curl by its url, falling back when absent', () => {
    expect(describeHostActivity({ name: 'curl', arguments: { url: 'https://example.com' } })).toBe(
      'Reading https://example.com',
    )
    expect(describeHostActivity({ name: 'curl', arguments: {} })).toBe(
      'Reading a page from the wider world',
    )
  })

  it('describes the document-store search tool', () => {
    expect(describeHostActivity({ name: 'search', arguments: { query: 'inn' } })).toBe(
      'Leafing through the stores for “inn”',
    )
  })

  it('describes doc_read_file by path or uri', () => {
    expect(describeHostActivity({ name: 'doc_read_file', arguments: { path: 'Knowledge/lore.md' } })).toBe(
      'Opening Knowledge/lore.md',
    )
    expect(describeHostActivity({ name: 'doc_read_file', arguments: {} })).toBe('Opening a document')
  })

  it('falls back to a generic line for an unrecognised tool', () => {
    expect(describeHostActivity({ name: 'mystery_tool', arguments: {} })).toBe(
      'Busying himself with mystery_tool',
    )
  })
})
