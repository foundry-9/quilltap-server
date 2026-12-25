/**
 * `pluralize` (`lib/folder-browser/view`).
 */

import { pluralize } from '@/lib/folder-browser/view'

describe('pluralize', () => {
  it('pluralizes counts', () => {
    expect(pluralize(1, 'object')).toBe('1 object')
    expect(pluralize(3, 'object')).toBe('3 objects')
  })
})
