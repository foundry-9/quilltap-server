/**
 * What the New Chat form works out from its state: the scenarios offered and
 * previewed, the selection after a scene is saved, the cast with that scene
 * added, and the folded fields named under More options.
 */

import {
  castWithScenario,
  foldedFieldsInUse,
  offeredCharacterScenarios,
  savedSceneSelection,
  scenarioPresetBody,
} from '@/lib/ui/new-chat/form-fields'

describe('offeredCharacterScenarios', () => {
  const scenarios = [{ id: 'a' }, { id: 'b', archived: true }, { id: 'c', archived: false }] as any[]
  const offered = (show: boolean, selected: string | null) =>
    offeredCharacterScenarios(scenarios, show, selected)?.map((s) => s.id)

  it('hides archived ones unless asked for or selected', () => {
    expect(offered(false, null)).toEqual(['a', 'c'])
    expect(offered(true, null)).toEqual(['a', 'b', 'c'])
    expect(offered(false, 'b')).toEqual(['a', 'b', 'c'])
  })

  it('is null when there is nothing to offer', () => {
    expect(offeredCharacterScenarios([], true, null)).toBeNull()
    expect(offeredCharacterScenarios([{ id: 'b', archived: true }] as any[], false, null)).toBeNull()
  })
})

describe('scenarioPresetBody', () => {
  const lists = {
    projectScenarios: [{ path: 'dock.md', body: 'project dock' }] as any[],
    generalScenarios: [{ path: 'dock.md', body: 'general dock' }] as any[],
    groupScenarios: [
      { path: 'dock.md', groupId: 'g-1', body: 'first group' },
      { path: 'dock.md', groupId: 'g-2', body: 'second group' },
    ] as any[],
    characterScenarios: [{ id: 's-1', content: 'own dock' }] as any[],
  }

  it.each([
    [{ kind: 'project', path: 'dock.md' }, 'project dock'],
    [{ kind: 'general', path: 'dock.md' }, 'general dock'],
    [{ kind: 'group', path: 'dock.md', groupId: 'g-2' }, 'second group'],
    [{ kind: 'character', scenarioId: 's-1' }, 'own dock'],
  ])('reads %j from its own list', (selection, body) => {
    expect(scenarioPresetBody(selection as any, lists)).toBe(body)
  })

  it.each([
    { kind: 'project', path: 'x.md' },
    { kind: 'general', path: 'x.md' },
    { kind: 'group', path: 'dock.md', groupId: 'g-9' },
    { kind: 'character', scenarioId: 's-9' },
    { kind: 'custom' },
  ])('is null for %j', (selection) => {
    expect(scenarioPresetBody(selection as any, lists)).toBeNull()
  })
})

describe('savedSceneSelection', () => {
  const fresh = {
    general: [{ path: 'gen.md' }],
    project: [{ path: 'proj.md' }],
    group: [{ path: 'grp.md', groupId: 'g-1' }],
  } as any
  const form = { projectId: 'p-1', characterId: 'char-1' }

  it.each([
    [{ kind: 'general', path: 'gen.md' }, { kind: 'general', path: 'gen.md' }],
    [{ kind: 'project', projectId: 'p-1', path: 'proj.md' }, { kind: 'project', path: 'proj.md' }],
    [{ kind: 'group', groupId: 'g-1', path: 'grp.md' }, { kind: 'group', groupId: 'g-1', path: 'grp.md' }],
    [{ kind: 'character', characterId: 'char-1', scenarioId: 's-1' }, { kind: 'character', scenarioId: 's-1' }],
  ])('selects %j', (target, selection) => {
    expect(savedSceneSelection(target as any, fresh, form)).toEqual(selection)
  })

  it.each([
    { kind: 'general', path: 'gone.md' },
    { kind: 'project', projectId: 'p-2', path: 'proj.md' },
    { kind: 'project', projectId: 'p-1', path: 'gone.md' },
    { kind: 'group', groupId: 'g-2', path: 'grp.md' },
    { kind: 'group', groupId: 'g-1', path: 'gone.md' },
    { kind: 'character', characterId: 'char-2', scenarioId: 's-1' },
  ])('does not select %j, which this form does not offer', (target) => {
    expect(savedSceneSelection(target as any, fresh, form)).toBeNull()
  })

  it('selects nothing from tiers that were not re-read', () => {
    for (const tiers of [null, undefined, { general: null, project: null, group: null }]) {
      expect(savedSceneSelection({ kind: 'general', path: 'gen.md' }, tiers, form)).toBeNull()
      expect(savedSceneSelection({ kind: 'project', projectId: 'p-1', path: 'proj.md' }, tiers, form)).toBeNull()
      expect(savedSceneSelection({ kind: 'group', groupId: 'g-1', path: 'grp.md' }, tiers, form)).toBeNull()
    }
  })
})

describe('castWithScenario', () => {
  it("adds the scene to that member's record alone", () => {
    const cast = [
      { character: { id: 'char-1', scenarios: [{ id: 'old' }] } },
      { character: { id: 'char-2' } },
    ] as any[]
    const target = { kind: 'character' as const, characterId: 'char-1', scenarioId: 'new', title: 'Dock', content: 'Fog.' }
    const next = castWithScenario(cast, target)

    expect(next[0].character.scenarios).toEqual([{ id: 'old' }, { id: 'new', title: 'Dock', content: 'Fog.' }])
    expect(next[1]).toBe(cast[1])
    expect(cast[0].character.scenarios).toHaveLength(1)
    expect(castWithScenario(cast, { ...target, characterId: 'char-2' })[1].character.scenarios).toHaveLength(1)
  })
})

describe('foldedFieldsInUse', () => {
  const prompts = [{ id: 'main', isDefault: true }, { id: 'alt' }]
  const single = (over: object = {}) =>
    ({ character: { systemPrompts: prompts }, selectedSystemPromptId: 'main', selectedSubpromptIds: [], ...over }) as any
  const quiet = {
    autonomous: { enabled: false },
    roleplayTemplateId: null,
    imageProfileId: null,
    conciergeState: 'moderated',
    scenarioSelection: { kind: 'custom' },
    scenario: '   ',
    outfitSelections: [],
    avatarGenerationEnabled: false,
    timestampConfig: { mode: 'NONE' },
  }
  const folded = (state: object = {}, rest: object = {}) =>
    foldedFieldsInUse({
      singleLlm: single(),
      state: { ...quiet, ...state } as any,
      overrides: {} as any,
      hasTemplates: true,
      hasCast: true,
      conciergeDefaultState: 'moderated',
      ...rest,
    })

  it('names nothing when the folded fields hold their defaults', () => {
    expect(folded()).toEqual([])
    expect(folded({ timestampConfig: null }, { singleLlm: null })).toEqual([])
  })

  it('names a system prompt other than the default, when there is a choice', () => {
    expect(folded({}, { singleLlm: single({ selectedSystemPromptId: 'alt' }) })).toEqual(['System Prompt'])
    expect(folded({}, { singleLlm: single({ selectedSystemPromptId: null }) })).toEqual([])
    expect(
      folded({}, { singleLlm: single({ selectedSystemPromptId: 'alt', character: { systemPrompts: [prompts[0]] } }) }),
    ).toEqual([])
  })

  it.each([
    ['Subprompts', {}, { singleLlm: single({ selectedSubpromptIds: ['s'] }) }],
    ['Roleplay Template', { roleplayTemplateId: 't' }, {}],
    ['Image Generation Profile', { imageProfileId: 'i' }, {}],
    ['The Concierge', { conciergeState: 'locked' }, {}],
    ['Starting Scenario', { scenario: 'Fog.' }, {}],
    ['Starting Scenario', { scenarioSelection: { kind: 'general', path: 'x' } }, {}],
    ['Starting Outfit', { outfitSelections: [{}] }, {}],
    ['Arrives as', {}, { overrides: { disguiseSelections: [{}] } }],
    ['Auto-generate character avatars', { avatarGenerationEnabled: true }, {}],
    ['Date and time', { timestampConfig: { mode: 'START_ONLY' } }, {}],
  ])('names %s', (name, state, rest) => {
    expect(folded(state, rest)).toEqual([name])
  })

  it('names no template where there are none, nor outfit or disguise without a cast', () => {
    expect(folded({ roleplayTemplateId: 't' }, { hasTemplates: false })).toEqual([])
    expect(folded({ outfitSelections: [{}] }, { hasCast: false, overrides: { disguiseSelections: [{}] } })).toEqual([])
  })

  it('names neither avatars nor the clock in an autonomous room', () => {
    expect(
      folded({ autonomous: { enabled: true }, avatarGenerationEnabled: true, timestampConfig: { mode: 'START_ONLY' } }),
    ).toEqual([])
  })
})
