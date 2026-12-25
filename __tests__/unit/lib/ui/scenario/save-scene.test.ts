/** Where a set scene may be filed, the request each home takes, and what the save answers with. */

import {
  byName,
  savedSceneTarget,
  saveSceneRequest,
  shelfSaveTarget,
  shownSaveTarget,
} from '@/lib/ui/scenario/save-scene'

const homes = {
  projects: [{ id: 'p1', name: 'P' }],
  groups: [{ id: 'g1', name: 'G' }],
  characters: [{ id: 'c1', name: 'C' }],
}
const none = { projects: [], groups: [], characters: [] }

describe('shelfSaveTarget', () => {
  it('spells each shelf', () => {
    expect(shelfSaveTarget({ kind: 'general' })).toBe('general')
    expect(shelfSaveTarget({ kind: 'project', projectId: 'p1' })).toBe('project:p1')
    expect(shelfSaveTarget({ kind: 'group', groupId: 'g1' })).toBe('group:g1')
  })
})

describe('byName', () => {
  it('sorts a copy by title, setting a leading article aside', () => {
    const rows = [{ id: '1', name: 'Zebra' }, { id: '2', name: 'The Anchor' }, { id: '3', name: 'mill' }]
    expect(byName(rows).map((r) => r.id)).toEqual(['2', '3', '1'])
    expect(rows[0].id).toBe('1')
  })
})

describe('shownSaveTarget', () => {
  it('keeps the pick made by hand', () => {
    expect(shownSaveTarget('group:gone', 'project:p1', homes)).toBe('group:gone')
  })

  it.each(['project:p1', 'group:g1', 'character:c1', 'general'] as const)('preselects %s once offered', (key) => {
    expect(shownSaveTarget(null, key, homes)).toBe(key)
  })

  it('shows General until then, or with nothing preselected', () => {
    expect(shownSaveTarget(null, 'project:p1', none)).toBe('general')
    expect(shownSaveTarget(null, undefined, homes)).toBe('general')
  })
})

describe('saveSceneRequest', () => {
  const scene = { name: 'Dusk', description: '  Low light. ', body: 'The tide turns.' }
  const file = { filename: 'Dusk', name: 'Dusk', description: 'Low light.', body: 'The tide turns.' }

  it.each([
    ['general', '/api/v1/scenarios'],
    ['project:p1', '/api/v1/projects/p1/scenarios'],
    ['group:g1', '/api/v1/groups/g1/scenarios'],
  ])('files to %s', (target, url) => {
    expect(saveSceneRequest(target, scene)).toEqual({ url, payload: file })
  })

  it('leaves out a blank description', () => {
    expect(saveSceneRequest('general', { ...scene, description: '  ' })!.payload).not.toHaveProperty('description')
  })

  it('gives a character a titled scenario', () => {
    expect(saveSceneRequest('character:c1', scene)).toEqual({
      url: '/api/v1/characters/c1/scenarios',
      payload: { title: 'Dusk', content: 'The tide turns.' },
    })
  })

  it('has no request for a key naming no home', () => {
    expect(saveSceneRequest('somewhere', scene)).toBeNull()
  })
})

describe('savedSceneTarget', () => {
  const scene = { name: 'Dusk', body: 'B' }
  const data = { path: 'Scenarios/Dusk.md', scenario: { id: 's1' } }

  it('says where the scene now is', () => {
    expect(savedSceneTarget('general', data, scene)).toEqual({ kind: 'general', path: data.path })
    expect(savedSceneTarget('project:p1', data, scene)).toEqual({ kind: 'project', projectId: 'p1', path: data.path })
    expect(savedSceneTarget('group:g1', data, scene)).toEqual({ kind: 'group', groupId: 'g1', path: data.path })
    expect(savedSceneTarget('character:c1', data, scene)).toEqual({
      kind: 'character',
      characterId: 'c1',
      scenarioId: 's1',
      title: 'Dusk',
      content: 'B',
    })
  })

  it.each(['general', 'project:p1', 'group:g1', 'character:c1', 'somewhere'])(
    'says nothing when the answer for %s does not tell',
    (target) => {
      expect(savedSceneTarget(target, {}, scene)).toBeNull()
    },
  )
})
