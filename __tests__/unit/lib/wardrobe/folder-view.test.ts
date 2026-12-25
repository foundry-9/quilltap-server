/**
 * Which tier a listed garment sits in: the viewer's own, or the wardrobe it was
 * borrowed from.
 */

import { viewTierOf } from '@/lib/wardrobe/folder-view'

const item = (over: Record<string, unknown> = {}) => ({ id: 'i', characterId: null, archivedAt: null, ...over })
const fromGroup = item({ origin: { scope: 'group', id: 'g1', name: 'Club' } })

describe('viewTierOf', () => {
  it('calls a manageable item one’s own', () => {
    expect(viewTierOf(fromGroup, true, true)).toBe('own')
  })

  it('calls everything one’s own outside a character’s view', () => {
    expect(viewTierOf(fromGroup, false, false)).toBe('own')
  })

  it('names the wardrobe a borrowed item came from', () => {
    expect(viewTierOf(fromGroup, false, true)).toBe('group:g1')
    expect(viewTierOf(item({ origin: { scope: 'project', id: 'p1', name: 'P' } }), false, true)).toBe('project:p1')
    expect(viewTierOf(item(), false, true)).toBe('general:')
  })
})
