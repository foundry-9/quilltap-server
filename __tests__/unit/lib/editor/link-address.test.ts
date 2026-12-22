/**
 * The address a link is drawn with is the one Lexical draws:
 * `drawnLinkAddress` against `LinkNode.sanitizeUrl` itself.
 */

import { $createLinkNode, LinkNode } from '@lexical/link'
import { createEditor } from 'lexical'

import { drawnLinkAddress } from '@/lib/editor/link-address'

function lexicalDraws(address: string): string {
  const editor = createEditor({ nodes: [LinkNode], onError: (error) => { throw error } })
  let drawn = ''
  editor.update(
    () => {
      drawn = $createLinkNode(address).sanitizeUrl(address)
    },
    { discrete: true },
  )
  return drawn
}

const ADDRESSES = [
  'https://example.test/a?b=c#d',
  'http://example.test',
  'example.test/page',
  'mailto:someone@example.test',
  'someone@example.test',
  'tel:+15550100',
  '+1 555 0100',
  'sms:+15550100',
  '/a/relative/path',
  './beside.md',
  '#heading',
  '',
  'u',
  'qtap://project/notes.md',
  'ftp://example.test/file',
  'file:///etc/hosts',
  'javascript:void(0)',
  'JaVaScRiPt:void(0)',
  ' javascript:void(0)',
  'java\tscript:void(0)',
  'java\u0000script:void(0)',
  'data:text/html,hello',
  'vbscript:x',
  'https://exa mple.test/a b',
  'http://[bad',
  'a:b',
]

describe('the address a link is drawn with', () => {
  it.each(ADDRESSES)('is what Lexical draws for %j', (address) => {
    expect(drawnLinkAddress(address)).toBe(lexicalDraws(address))
  })

  it('draws an address with no allowed scheme as a blank page', () => {
    expect(drawnLinkAddress('javascript:void(0)')).toBe('about:blank')
    expect(drawnLinkAddress('data:text/html,hello')).toBe('about:blank')
    expect(drawnLinkAddress('qtap://project/notes.md')).toBe('about:blank')
  })

  it('draws an ordinary address as written', () => {
    expect(drawnLinkAddress('https://example.test/a?b=c#d')).toBe('https://example.test/a?b=c#d')
    expect(drawnLinkAddress('mailto:someone@example.test')).toBe('mailto:someone@example.test')
  })
})
