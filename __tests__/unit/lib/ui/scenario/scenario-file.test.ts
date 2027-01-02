/**
 * What a scenarios shelf sends to change one file: its address, and the bodies
 * of "set default" and archive / restore.
 */

import { archivedScenarioInput, defaultScenarioInput, scenarioItemUrl } from '@/lib/ui/scenario/scenario-file'

describe('scenarioItemUrl', () => {
  it('addresses a file by its bare, encoded name', () => {
    expect(scenarioItemUrl('/api/v1/scenarios', 'Scenarios/The Gala.md', false)).toBe('/api/v1/scenarios/The%20Gala')
    expect(scenarioItemUrl('/api/v1/scenarios', 'a?b.MD', false)).toBe('/api/v1/scenarios/a%3Fb')
    expect(scenarioItemUrl('/s', 'Old Scenarios/x.md', false)).toBe('/s/Old%20Scenarios%2Fx')
  })

  it('keeps the query and asks for archived files when they are shown', () => {
    expect(scenarioItemUrl('/s', 'x.md', true)).toBe('/s/x?includeArchived=true')
    expect(scenarioItemUrl('/s', 'x.md', true, '?action=rename')).toBe('/s/x?action=rename&includeArchived=true')
  })
})

describe('the writes that change one thing', () => {
  it('name the default and nothing else', () => {
    expect(defaultScenarioInput()).toEqual({ isDefault: true })
  })

  it('name the archived flag, and drop the default on archiving', () => {
    expect(archivedScenarioInput(true)).toEqual({ archived: true, isDefault: false })
    expect(archivedScenarioInput(false)).toEqual({ archived: false })
  })
})
