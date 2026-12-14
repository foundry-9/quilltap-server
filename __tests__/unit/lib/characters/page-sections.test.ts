/**
 * The character page's sections and the retired pages' redirects (§5 of the
 * unification spec): every old `?tab=` lands in the section that holds it now.
 */

import {
  characterPageHref,
  isCharacterPageSection,
  resolveCharacterPageAnchor,
  resolveCharacterPageSection,
} from '@/lib/characters/page-sections'
import { legacyCharacterRedirectTarget } from '@/lib/navigation/legacy-character-redirect'
import { hrefForTabIntent, parseHrefToIntent } from '@/lib/navigation/route-to-intent'
import { parseWorkspaceIntent, workspaceAddressFor } from '@/lib/navigation/workspace-address'

describe('resolveCharacterPageSection', () => {
  it.each([
    ['details', 'details'],
    ['tags', 'details'],
    ['system-prompts', 'prompts'],
    ['conversations', 'history'],
    ['memories', 'history'],
    ['rename', 'history'],
    ['wardrobe', 'appearance'],
    ['gallery', 'appearance'],
    ['descriptions', 'appearance'],
    ['defaults', 'chat-defaults'],
  ])('maps the retired ?tab=%s to %s', (tab, section) => {
    expect(resolveCharacterPageSection(undefined, tab)).toBe(section)
  })

  it('prefers a current ?section= and ignores unknowns', () => {
    expect(resolveCharacterPageSection('abilities', 'conversations')).toBe('abilities')
    expect(resolveCharacterPageSection('nonsense', undefined)).toBeUndefined()
    expect(resolveCharacterPageSection(undefined, 'nonsense')).toBeUndefined()
    expect(resolveCharacterPageSection(undefined, 'prompts')).toBe('prompts')
  })

  it('knows its six sections', () => {
    expect(isCharacterPageSection('chat-defaults')).toBe(true)
    expect(isCharacterPageSection('system-prompts')).toBe(false)
  })
})

describe('characterPageHref', () => {
  it('omits the default section and carries an action', () => {
    expect(characterPageHref('c1')).toBe('/aurora/c1')
    expect(characterPageHref('c1', { section: 'details' })).toBe('/aurora/c1')
    expect(characterPageHref('c1', { section: 'history', action: 'chat' })).toBe('/aurora/c1?section=history&action=chat')
  })

  it('writes an anchor as ?anchor=, with the section it sits in, and drops a malformed one', () => {
    expect(characterPageHref('c1', { section: 'details', anchor: 'progressions' })).toBe(
      '/aurora/c1?section=details&anchor=progressions',
    )
    expect(characterPageHref('c1', { anchor: 'progressions' })).toBe('/aurora/c1?anchor=progressions')
    expect(characterPageHref('c1', { section: 'details', anchor: 'Not An Id!' })).toBe('/aurora/c1')
  })
})

describe('resolveCharacterPageAnchor', () => {
  it('accepts a lowercase element id and nothing else', () => {
    expect(resolveCharacterPageAnchor('progressions')).toBe('progressions')
    expect(resolveCharacterPageAnchor('vault-files')).toBe('vault-files')
    expect(resolveCharacterPageAnchor('Progressions')).toBeUndefined()
    expect(resolveCharacterPageAnchor('1abc')).toBeUndefined()
    expect(resolveCharacterPageAnchor('a'.repeat(42))).toBeUndefined()
    expect(resolveCharacterPageAnchor('x"><script>')).toBeUndefined()
    expect(resolveCharacterPageAnchor(null)).toBeUndefined()
  })

  it('rides a link into the workspace tab and back out to its address', () => {
    const intent = parseHrefToIntent('/aurora/c1?section=details&anchor=progressions')
    expect(intent).toEqual({ kind: 'character', payload: { characterId: 'c1', section: 'details', anchor: 'progressions' } })
    expect(parseHrefToIntent('/aurora/c1?anchor=Bad%20Id')).toEqual({ kind: 'character', payload: { characterId: 'c1' } })
    expect(hrefForTabIntent('character', intent!.payload)).toBe('/aurora/c1?section=details&anchor=progressions')

    const address = workspaceAddressFor({ kind: 'character', payload: intent!.payload })
    expect(address).toContain('anchor=progressions')
    const back = parseWorkspaceIntent(new URL(address, 'http://localhost').searchParams)
    expect(back?.payload).toEqual({ characterId: 'c1', section: 'details', anchor: 'progressions' })
  })
})

describe('legacyCharacterRedirectTarget', () => {
  it('sends the old view/edit URLs to /aurora/[id] with the section mapped', () => {
    expect(legacyCharacterRedirectTarget('c1', {})).toBe('/aurora/c1')
    expect(legacyCharacterRedirectTarget('c1', { tab: 'system-prompts' })).toBe('/aurora/c1?section=prompts')
    expect(legacyCharacterRedirectTarget('c1', { tab: 'defaults', action: 'chat' })).toBe(
      '/aurora/c1?section=chat-defaults&action=chat',
    )
    expect(legacyCharacterRedirectTarget('c1', { tab: ['a', 'b'] })).toBe('/aurora/c1')
    expect(legacyCharacterRedirectTarget('c1', { tab: 'details', anchor: 'progressions' })).toBe(
      '/aurora/c1?section=details&anchor=progressions',
    )
  })
})
