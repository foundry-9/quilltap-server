/**
 * `describeInventoryRefusal` (`lib/inventory/refusal`);
 * `InventoryRequestError` (`lib/inventory/request`).
 */

import { describeInventoryRefusal } from '@/lib/inventory/refusal'
import { InventoryRequestError } from '@/lib/inventory/request'

describe('describeInventoryRefusal', () => {
  it('a cap breach names the object and the cap', () => {
    const error = new InventoryRequestError('x', 409, 'CAP_EXCEEDED', { itemName: 'ring', cap: 2 })
    expect(describeInventoryRefusal(error, '')).toBe('"ring" can be carried at most 2 at a time — set one down before taking up another.')
  })

  it('a copy refusal says why in words, never in ids', () => {
    const one = new InventoryRequestError('Cannot be copied: a1', 409, 'NOT_COPYABLE', { itemIds: ['a1'] })
    expect(describeInventoryRefusal(one, '')).toContain('one of a kind')
    expect(describeInventoryRefusal(one, '')).not.toContain('a1')
    const two = new InventoryRequestError('Cannot be copied: a1, b2', 409, 'NOT_COPYABLE', { itemIds: ['a1', 'b2'] })
    expect(describeInventoryRefusal(two, '')).toMatch(/^2 of those objects/)
  })
})
