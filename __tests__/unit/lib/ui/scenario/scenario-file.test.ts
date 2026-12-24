/**
 * What a scenarios shelf sends to change one file: its address, and the bodies
 * of "set default" and archive / restore.
 */

import { archivedScenarioInput, defaultScenarioInput, scenarioItemUrl, type Scenario } from '@/lib/ui/scenario/scenario-file'

const scenario: Scenario = {
  path: 'Scenarios/The Gala.md',
  filename: 'The Gala.md',
  name: 'The Gala',
  description: 'An evening out',
  isDefault: true,
  rawIsDefault: true,
  archived: false,
  body: 'Lamps are lit.',
  lastModified: '',
  createdAt: '',
  updatedAt: '',
}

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

describe('the writes made from a listed file', () => {
  it('sets the default with the fields as they are', () => {
    expect(defaultScenarioInput({ ...scenario, isDefault: false })).toEqual({
      name: 'The Gala',
      description: 'An evening out',
      isDefault: true,
      body: 'Lamps are lit.',
    })
  })

  it('leaves out a description the file has none of', () => {
    const bare = { ...scenario, description: undefined }
    expect(defaultScenarioInput(bare)).not.toHaveProperty('description')
    expect(archivedScenarioInput(bare, true)).not.toHaveProperty('description')
  })

  it('drops the default on archiving', () => {
    expect(archivedScenarioInput(scenario, true)).toEqual({
      name: 'The Gala',
      description: 'An evening out',
      isDefault: false,
      archived: true,
      body: 'Lamps are lit.',
    })
  })

  it('keeps the default on restoring', () => {
    expect(archivedScenarioInput(scenario, false)).toMatchObject({ isDefault: true, archived: false })
  })
})
