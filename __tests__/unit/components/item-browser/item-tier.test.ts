/**
 * Tests for the item browsers' shared small rules (`components/item-browser/item-tier.ts`)
 * and the opener → tier rule (`itemContainerForContext`).
 */

import { describe, it, expect } from '@jest/globals'
import { canManageInTier, describeItemRefusal } from '@/components/item-browser/item-tier'
import { itemContainerForContext } from '@/components/providers/item-dialog-provider'

class FamilyError extends Error {
  constructor(message: string, readonly code: string | null, readonly details: Record<string, unknown>) {
    super(message)
  }
}

const family = { RequestError: FamilyError, nameTaken: (name: string) => `"${name}" is taken here.` }

describe('canManageInTier', () => {
  it('manages nothing with no tier browsed', () => {
    expect(canManageInTier(null, { origin: null })).toBe(false)
  })
  it('manages an item with no origin', () => {
    expect(canManageInTier({ scope: 'project', id: 'p' }, {})).toBe(true)
  })
  it('manages only items of the same scope and owner', () => {
    expect(canManageInTier({ scope: 'project', id: 'p' }, { origin: { scope: 'project', id: 'p' } })).toBe(true)
    expect(canManageInTier({ scope: 'project', id: 'p' }, { origin: { scope: 'project', id: 'q' } })).toBe(false)
    expect(canManageInTier({ scope: 'project', id: 'p' }, { origin: { scope: 'general', id: null } })).toBe(false)
    expect(canManageInTier({ scope: 'general', id: null }, { origin: { scope: 'general', id: null } })).toBe(true)
  })
})

describe('describeItemRefusal', () => {
  it('words NAME_TAKEN in the family sentence', () => {
    expect(describeItemRefusal(new FamilyError('x', 'NAME_TAKEN', { name: 'Orlov' }), 'f', family)).toBe('"Orlov" is taken here.')
    expect(describeItemRefusal(new FamilyError('x', 'NAME_TAKEN', {}), 'f', family)).toBe('"that name" is taken here.')
  })
  it('passes any other coded refusal, plain errors and thrown strings through, else the fallback', () => {
    expect(describeItemRefusal(new FamilyError('Too many', 'CAP_EXCEEDED', {}), 'f', family)).toBe('Too many')
    expect(describeItemRefusal(new Error('boom'), 'f', family)).toBe('boom')
    expect(describeItemRefusal('nope', 'fallback', family)).toBe('nope')
    expect(describeItemRefusal(undefined, 'fallback', family)).toBe('fallback')
  })
})

describe('itemContainerForContext', () => {
  it('names the character, then the group, then the project, else General', () => {
    expect(itemContainerForContext({ characterId: 'c', projectId: 'p' })).toEqual({ scope: 'character', id: 'c' })
    expect(itemContainerForContext({ groupId: 'g', projectId: 'p' })).toEqual({ scope: 'group', id: 'g' })
    expect(itemContainerForContext({ projectId: 'p' })).toEqual({ scope: 'project', id: 'p' })
    expect(itemContainerForContext(null)).toEqual({ scope: 'general', id: null })
  })
})
