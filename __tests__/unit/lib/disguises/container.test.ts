/** The addresses the Disguises read and write, per shelf, and how a shelf is named. */

import {
  containerOfDisguiseOrigin,
  disguiseActionUrl,
  disguiseCollectionUrl,
  disguiseImagesUrl,
  disguiseItemUrl,
  disguiseOriginLabel,
  disguiseReachUrl,
  encodeDisguiseContainer,
  GENERAL_DISGUISE_CONTAINER,
  type DisguiseContainer,
} from '@/lib/disguises/container'

const vault: DisguiseContainer = { scope: 'character', id: 'c1' }

describe('disguise addresses', () => {
  it.each<[DisguiseContainer, string]>([
    [GENERAL_DISGUISE_CONTAINER, '/api/v1/disguises'],
    [vault, '/api/v1/characters/c1/disguises'],
    [{ scope: 'project', id: 'p1' }, '/api/v1/projects/p1/disguises'],
    [{ scope: 'group', id: 'g1' }, '/api/v1/groups/g1/disguises'],
  ])('reads shelf %j at %s', (container, url) => {
    expect(disguiseCollectionUrl(container)).toBe(url)
    expect(disguiseItemUrl(container, 'd7')).toBe(`${url}/d7`)
  })

  it('names an action and only the parameters that have values', () => {
    expect(disguiseActionUrl(vault, 'import')).toBe('/api/v1/characters/c1/disguises?action=import')
    expect(disguiseActionUrl(vault, 'move', { to: 'general', a: null, b: undefined, c: '' })).toBe(
      '/api/v1/characters/c1/disguises?action=move&to=general',
    )
  })

  it('puts the shelf in the query of the images address', () => {
    expect(disguiseImagesUrl(GENERAL_DISGUISE_CONTAINER, 'd7')).toBe('/api/v1/disguises/d7/images?scope=general')
    expect(disguiseImagesUrl(vault, 'd7', 'generate')).toBe(
      '/api/v1/disguises/d7/images?scope=character&id=c1&action=generate',
    )
  })

  it('asks what a character can reach, with the project and chat when known', () => {
    expect(disguiseReachUrl('c1')).toBe('/api/v1/characters/c1/disguises?action=reach')
    expect(disguiseReachUrl('c1', { projectId: 'p1', chatId: 'h1' })).toBe(
      '/api/v1/characters/c1/disguises?action=reach&projectId=p1&chatId=h1',
    )
    expect(disguiseReachUrl('c1', { projectId: null, chatId: null })).toBe(
      '/api/v1/characters/c1/disguises?action=reach',
    )
  })

  it('tells shelves apart when encoded for a select', () => {
    expect(encodeDisguiseContainer(vault)).toBe('character:c1')
    expect(encodeDisguiseContainer(GENERAL_DISGUISE_CONTAINER)).toBe('general:')
  })
})

describe('the shelf a disguise came from', () => {
  const fallback: DisguiseContainer = { scope: 'project', id: 'p1' }

  it('takes it from the origin', () => {
    expect(containerOfDisguiseOrigin({ scope: 'group', id: 'g1', name: 'Rowers' }, fallback)).toEqual({
      scope: 'group',
      id: 'g1',
    })
    expect(containerOfDisguiseOrigin({ scope: 'general', id: null, name: 'Quilltap General' }, fallback)).toEqual(
      GENERAL_DISGUISE_CONTAINER,
    )
  })

  it('falls back with no origin, or a shelf with no id', () => {
    expect(containerOfDisguiseOrigin(null, fallback)).toBe(fallback)
    expect(containerOfDisguiseOrigin({ scope: 'group', id: null, name: 'Rowers' }, fallback)).toBe(fallback)
  })

  it.each([
    ['general', 'General'],
    ['project', 'Project: Lantern'],
    ['group', 'Group: Lantern'],
    ['character', 'Lantern'],
  ] as const)('labels a %s origin', (scope, label) => {
    expect(disguiseOriginLabel({ scope, id: 'x', name: 'Lantern' })).toBe(label)
  })

  it('has no label without an origin', () => {
    expect(disguiseOriginLabel(undefined)).toBeNull()
  })
})
