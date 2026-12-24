/**
 * The Atlas's client addressing: each tier's collection, action, entry and
 * picture URLs, and how an entry's origin names the tier it is written to.
 */

import {
  GENERAL_ATLAS_CONTAINER,
  GENERAL_ATLAS_NAME,
  atlasActionUrl,
  atlasCollectionUrl,
  atlasEntryUrl,
  atlasImagesUrl,
  atlasOriginLabel,
  containerOfAtlasOrigin,
  decodeAtlasContainer,
  encodeAtlasContainer,
  type AtlasContainer,
} from '@/lib/atlas/container'

const character: AtlasContainer = { scope: 'character', id: 'c-1' }
const project: AtlasContainer = { scope: 'project', id: 'p-1' }
const group: AtlasContainer = { scope: 'group', id: 'g-1' }

describe('atlas URLs', () => {
  it.each([
    [GENERAL_ATLAS_CONTAINER, '/api/v1/atlas'],
    [character, '/api/v1/characters/c-1/atlas'],
    [project, '/api/v1/projects/p-1/atlas'],
    [group, '/api/v1/groups/g-1/atlas'],
  ])('addresses the collection of %j', (container, url) => {
    expect(atlasCollectionUrl(container)).toBe(url)
    expect(atlasEntryUrl(container, 'e-9')).toBe(`${url}/e-9`)
  })

  it('adds the action and only the parameters that have a value', () => {
    expect(atlasActionUrl(project, 'folders')).toBe('/api/v1/projects/p-1/atlas?action=folders')
    expect(
      atlasActionUrl(GENERAL_ATLAS_CONTAINER, 'search', { q: 'old mill', folder: '', after: null, before: undefined }),
    ).toBe('/api/v1/atlas?action=search&q=old+mill')
  })

  it('names the tier in the query of an entry’s pictures', () => {
    expect(atlasImagesUrl(group, 'e-9')).toBe('/api/v1/atlas/e-9/images?scope=group&id=g-1')
    expect(atlasImagesUrl(GENERAL_ATLAS_CONTAINER, 'e-9')).toBe('/api/v1/atlas/e-9/images?scope=general')
    expect(atlasImagesUrl(character, 'e-9', 'generate')).toBe(
      '/api/v1/atlas/e-9/images?scope=character&id=c-1&action=generate',
    )
  })

  it('round-trips a container through a select value', () => {
    expect(decodeAtlasContainer(encodeAtlasContainer(project))).toEqual(project)
    expect(decodeAtlasContainer('nowhere:1')).toBeNull()
    expect(GENERAL_ATLAS_NAME).toBe('Quilltap General')
  })
})

describe('an entry’s origin', () => {
  it('names the tier the entry is written to, else the one being browsed', () => {
    expect(containerOfAtlasOrigin({ scope: 'group', id: 'g-2', name: 'Rowers' }, project)).toEqual({ scope: 'group', id: 'g-2' })
    expect(containerOfAtlasOrigin({ scope: 'general', id: null, name: 'x' }, project)).toEqual(GENERAL_ATLAS_CONTAINER)
    expect(containerOfAtlasOrigin({ scope: 'project', id: null, name: 'x' }, group)).toEqual(group)
    expect(containerOfAtlasOrigin(undefined, character)).toEqual(character)
    expect(containerOfAtlasOrigin(null, character)).toEqual(character)
  })

  it('is labelled by its tier', () => {
    expect(atlasOriginLabel({ scope: 'general', id: null, name: 'Quilltap General' })).toBe('General')
    expect(atlasOriginLabel({ scope: 'project', id: 'p', name: 'Lighthouse' })).toBe('Project: Lighthouse')
    expect(atlasOriginLabel({ scope: 'group', id: 'g', name: 'Rowers' })).toBe('Group: Rowers')
    expect(atlasOriginLabel({ scope: 'character', id: 'c', name: 'Ottoline' })).toBe('Ottoline')
    expect(atlasOriginLabel(null)).toBeNull()
  })
})
