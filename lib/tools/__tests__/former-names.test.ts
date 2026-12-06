/**
 * Renamed tools: a stored list that still holds a former name is read as
 * today's, and no former name is in use again.
 */

import { currentToolName, currentToolNames, FORMER_TOOL_NAMES } from '../former-names'
import { BUILT_IN_TOOL_EFFECTS } from '../effects'
import { mapSimpleJsonToolName } from '../simple-json-parser'

describe('former tool names', () => {
  it('reads a former name as the current one, and leaves every other name alone', () => {
    expect(currentToolName('attach_image')).toBe('show_image')
    expect(currentToolName('show_image')).toBe('show_image')
    expect(currentToolName('doc_read_file')).toBe('doc_read_file')
    // Not an own key of the table.
    expect(currentToolName('toString')).toBe('toString')
  })

  it('reads a stored list in order, without duplicates', () => {
    expect(currentToolNames(['rng', 'attach_image', 'show_image', 'state'])).toEqual(['rng', 'show_image', 'state'])
    expect(currentToolNames([])).toEqual([])
  })

  it('maps every former name to a built-in tool that exists, and reuses none', () => {
    for (const [former, current] of Object.entries(FORMER_TOOL_NAMES)) {
      expect(Object.keys(BUILT_IN_TOOL_EFFECTS)).toContain(current)
      expect(Object.keys(BUILT_IN_TOOL_EFFECTS)).not.toContain(former)
    }
  })

  it('is understood by the pseudo-tool parser under the old name', () => {
    expect(mapSimpleJsonToolName('attach_image')).toBe('show_image')
    expect(mapSimpleJsonToolName('inventory_pick_up')).toBe('inventory_equip')
  })
})
