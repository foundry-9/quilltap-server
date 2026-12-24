/**
 * `itemContainerLabel` (`lib/folder-browser/item-control`).
 */

import { itemContainerLabel } from '@/lib/folder-browser/item-control'

const catalogue = {
  characters: [{ id: 'c1', name: 'Bertie' }],
  projects: [{ id: 'p1', name: 'Blandings' }],
  groups: [] as Array<{ id: string; name: string }>,
  charactersSettled: true,
  loading: false,
}

describe('itemContainerLabel', () => {
  it('falls back per kind for an unknown project or group', () => {
    expect(itemContainerLabel('wardrobe', { scope: 'group', id: 'gone' }, catalogue)).toBe('This group')
    expect(itemContainerLabel('inventory', { scope: 'group', id: 'gone' }, catalogue)).toBe('this group')
    expect(itemContainerLabel('inventory', { scope: 'general', id: null }, catalogue)).toBe('Quilltap General')
  })
})
