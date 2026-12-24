/**
 * The custom-tool dialog: a roster entry's identity and search text, and the
 * panel naming only the placeholders the chosen tool actually quotes.
 */

import {
  referenceRows,
  searchHaystack,
  toolKey,
  type CustomTool,
  type CustomToolReferences,
} from '@/lib/ui/custom-tools/run-dialog'

const tool = (over: Partial<CustomTool> = {}): CustomTool => ({
  name: 'unlock',
  title: 'Force the Lock',
  description: 'Try the Door',
  parameters: {},
  defaultVisibility: 'public',
  sourceTier: 'project',
  definitionPath: 'Tools/unlock.json',
  mountName: 'Notes',
  ...over,
})

const refs = (over: Partial<CustomToolReferences> = {}): CustomToolReferences => ({
  value: false,
  roll: false,
  dice: false,
  llm: false,
  params: [],
  metadata: [],
  state: [],
  ...over,
})

const placeholders = (t: CustomTool) => referenceRows(t).map((r) => r.placeholder)

describe('a roster entry', () => {
  it('is told apart from a character’s variant of the same name', () => {
    expect(toolKey(tool())).toBe('unlock::')
    expect(toolKey(tool({ asCharacterId: 'c-v' }))).toBe('unlock::c-v')
  })

  it('is searched by title, name, description and variant label, ignoring case', () => {
    expect(searchHaystack(tool())).toBe('force the lock unlock try the door ')
    expect(searchHaystack(tool({ characterLabel: 'Ottoline' }))).toContain('ottoline')
  })
})

describe('referenceRows', () => {
  it('is empty for an older roster or a tool that quotes nothing', () => {
    expect(referenceRows(tool())).toEqual([])
    expect(referenceRows(tool({ references: refs() }))).toEqual([])
  })

  it.each([
    ['value', '{{value}}', 'the value the roll finally settles on'],
    ['roll', '{{roll}}', 'the raw draw, before the tool does its arithmetic'],
    ['dice', '{{dice}}', 'the dice, die by die, with the modifier'],
    ['llm', '{{llm}}', "the oracle's answer to the question this tool poses"],
    ['now', '{{now}}', 'the moment the run began, to the millisecond'],
    ['character', '{{character}}', 'the name of the character the run is made for'],
  ])('lists %s only when quoted', (key, placeholder, meaning) => {
    expect(referenceRows(tool({ references: refs({ [key]: true }) }))).toEqual([{ placeholder, meaning }])
  })

  it('lists quoted parameters, fact-sheet keys and state paths, in that order after the rest', () => {
    const t = tool({
      parameters: { bonus: { type: 'number', description: 'Your knack' } as never, wish: { type: 'string' } as never },
      references: refs({ value: true, params: ['bonus', 'wish'], metadata: ['hasKey'], state: ['player.health'] }),
    })
    expect(placeholders(t)).toEqual([
      '{{value}}',
      '{{params.bonus}}',
      '{{params.wish}}',
      '{{metadata.hasKey}}',
      '{{state.player.health}}',
    ])
    const meanings = referenceRows(t).map((r) => r.meaning)
    expect(meanings[1]).toBe('Your knack')
    expect(meanings[2]).toBe('whatever you set “wish” to above')
    expect(meanings[3]).toBe('“hasKey” from the invoking character\'s own fact sheet (metadata.json)')
    expect(meanings[4]).toBe('“player.health” from the story\'s persistent state')
  })
})
