/** The item editor's component picker: the slot group each candidate is listed under. */

import { GROUP_LABEL, GROUP_ORDER, getCandidateGroup, type CandidateItem } from '@/lib/ui/wardrobe/component-candidates'
import { WARDROBE_SLOT_META, WARDROBE_SLOT_TYPES } from '@/lib/schemas/wardrobe.types'

const item = (types: string[]) => ({ id: 'i', title: 't', types, componentItemIds: [], origin: null }) as unknown as CandidateItem

describe('component candidates', () => {
  it('groups a single-slot item by its slot and the rest as multi-slot', () => {
    expect(getCandidateGroup(item(['top']))).toBe('top')
    expect(getCandidateGroup(item(['top', 'bottom']))).toBe('multi')
    expect(getCandidateGroup(item([]))).toBe('multi')
  })

  it('lists the slots in canonical order, multi-slot last, each labelled', () => {
    expect(GROUP_ORDER).toEqual([...WARDROBE_SLOT_TYPES, 'multi'])
    for (const slot of WARDROBE_SLOT_TYPES) expect(GROUP_LABEL[slot]).toBe(WARDROBE_SLOT_META[slot].groupLabel)
    expect(GROUP_LABEL.multi).toBe('Multi-slot')
  })
})
