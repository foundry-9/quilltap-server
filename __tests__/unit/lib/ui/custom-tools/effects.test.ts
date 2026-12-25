/** What a written effect's value becomes when its kind is changed (#855). */

import { valueOfKind } from '@/lib/ui/custom-tools/effects'

describe('valueOfKind', () => {
  it.each([
    ['literal-number', '7', '7'],
    ['literal-number', ' -1.50 ', '-1.5'],
    ['literal-number', '{{state.count}} + 1', ''],
    ['literal-number', "'broken pick'", ''],
    ['literal-number', 'true', ''],
    ['literal-number', '', ''],
    ['literal-boolean', 'false', 'false'],
    ['literal-boolean', 'true', 'true'],
    ['literal-boolean', '7', 'true'],
    ['expression', '7', '7'],
    ['expression', 'false', 'false'],
  ] as const)('makes %s of %j: %j', (kind, value, expected) => {
    expect(valueOfKind(kind, value)).toBe(expected)
  })
})
