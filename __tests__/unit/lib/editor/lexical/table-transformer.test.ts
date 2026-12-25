/**
 * `TABLE_TRANSFORMER` (`lib/editor/lexical/table-transformer`).
 */

import { TABLE_TRANSFORMER } from '@/lib/editor/lexical/table-transformer'

describe('TABLE_TRANSFORMER', () => {
  it('declares a non-optional regExpEnd, which keeps it out of the live shortcut runner', () => {
    expect(TABLE_TRANSFORMER.regExpEnd).toBeInstanceOf(RegExp)
  })
})
