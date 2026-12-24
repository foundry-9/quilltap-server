/**
 * The AI Wizard's generated scenarios, however they arrive, and what the
 * wizard promises beside two of its boxes.
 */

import { FIELD_DESCRIPTIONS, normalizeGeneratedScenarios } from '@/lib/ui/character/ai-wizard'

const SCENARIOS = [{ title: 'At the docks', content: 'Rain.' }]

describe('normalizeGeneratedScenarios', () => {
  it('passes a list through, and gives none for nothing', () => {
    expect(normalizeGeneratedScenarios(SCENARIOS)).toEqual(SCENARIOS)
    expect(normalizeGeneratedScenarios(undefined)).toEqual([])
    expect(normalizeGeneratedScenarios('')).toEqual([])
  })

  it('reads a list the model sent as text, fenced or not', () => {
    expect(normalizeGeneratedScenarios(JSON.stringify(SCENARIOS))).toEqual(SCENARIOS)
    expect(normalizeGeneratedScenarios('```json\n' + JSON.stringify(SCENARIOS) + '\n```')).toEqual(SCENARIOS)
  })

  it('keeps unreadable prose as one "Generated" scenario', () => {
    expect(normalizeGeneratedScenarios('We meet at the docks.')).toEqual([
      { title: 'Generated', content: 'We meet at the docks.' },
    ])
  })

  it('leaves out an entry with no words, and titles one that has none', () => {
    const list = [{ title: 'Empty' }, 'a stray line', null, { content: 'Fog.' }, SCENARIOS[0]]
    const read = [{ title: 'Generated', content: 'Fog.' }, SCENARIOS[0]]
    expect(normalizeGeneratedScenarios(JSON.stringify(list))).toEqual(read)
    // The wizard service hands over whatever list it could parse, unchecked.
    expect(normalizeGeneratedScenarios(list as unknown as typeof SCENARIOS)).toEqual(read)
  })

  it('gives none for readable JSON that is not a list', () => {
    expect(normalizeGeneratedScenarios('{"title":"At the docks"}')).toEqual([])
  })
})

describe('FIELD_DESCRIPTIONS', () => {
  it('says how many scenarios to expect, and that clothing is kept apart', () => {
    expect(FIELD_DESCRIPTIONS.scenarios).toContain('Generates 2-3 named scenarios')
    expect(FIELD_DESCRIPTIONS.physicalDescription).toContain('clothing lives in the wardrobe')
  })
})
