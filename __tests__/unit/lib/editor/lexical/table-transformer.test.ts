/**
 * `TABLE_TRANSFORMER` (`lib/editor/lexical/table-transformer`).
 */

import { TABLE_TRANSFORMER } from '@/lib/editor/lexical/table-transformer'
import type { PluginHarness } from '@/__tests__/helpers/lexicalPluginHarness'

describe('TABLE_TRANSFORMER', () => {
  let harness: PluginHarness

  afterEach(() => {
    harness?.unmount()
  })

  it('declares a non-optional regExpEnd, which keeps it out of the live shortcut runner', () => {
    expect(TABLE_TRANSFORMER.regExpEnd).toBeInstanceOf(RegExp)
  })
})
