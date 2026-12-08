/**
 * Reserved tool names (refactor-4-17-plugin-contract.md §5.8): the plain list
 * is exactly the built-in tools plus the former names of renamed ones.
 */

import { isReservedToolName, RESERVED_TOOL_NAMES } from '@/lib/constants/reserved-tool-names'
import { BUILT_IN_TOOL_EFFECTS } from '@/lib/tools/effects'
import { FORMER_TOOL_NAMES } from '@/lib/tools/former-names'

describe('reserved tool names', () => {
  it('equals the keys of BUILT_IN_TOOL_EFFECTS plus the keys of FORMER_TOOL_NAMES', () => {
    const expected = [...Object.keys(BUILT_IN_TOOL_EFFECTS), ...Object.keys(FORMER_TOOL_NAMES)].sort()
    expect([...RESERVED_TOOL_NAMES].sort()).toEqual(expected)
  })

  it('names each tool once', () => {
    expect(new Set(RESERVED_TOOL_NAMES).size).toBe(RESERVED_TOOL_NAMES.length)
  })

  it('answers for a built-in, a former name and a plugin name', () => {
    expect(isReservedToolName('search')).toBe(true)
    expect(isReservedToolName('attach_image')).toBe(true)
    expect(isReservedToolName('curl')).toBe(false)
    expect(isReservedToolName('toString')).toBe(false)
  })
})
