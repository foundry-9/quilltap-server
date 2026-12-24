/**
 * The containers a browser offers: sorted lists with stand-in names, and the
 * grouped options of a container select.
 */

import {
  catalogueCharacters,
  catalogueGroups,
  catalogueProjects,
  containerOptionGroups,
} from '@/lib/folder-browser/container-catalogue'

describe('the catalogue lists', () => {
  it('sorts characters by title order without touching the rows given', () => {
    const rows = [
      { id: 'c2', name: 'Percival' },
      { id: 'c1', name: 'The Ottoline', avatarUrl: '/a.webp' },
    ]
    expect(catalogueCharacters(rows)).toEqual([rows[1], rows[0]])
    expect(rows[0].id).toBe('c2')
    expect(catalogueCharacters(undefined)).toEqual([])
  })

  it('names unnamed projects and groups, then sorts', () => {
    const rows = [
      { id: 'a', name: 'Windmill' },
      { id: 'b', name: '' },
      { id: 'c', name: 'atlas house' },
    ]
    expect(catalogueProjects(rows)).toEqual([
      { id: 'c', name: 'atlas house' },
      { id: 'b', name: 'Untitled project' },
      { id: 'a', name: 'Windmill' },
    ])
    expect(catalogueGroups(rows).map((g) => g.name)).toEqual(['atlas house', 'Untitled group', 'Windmill'])
    expect(catalogueProjects(undefined)).toEqual([])
    expect(catalogueGroups(undefined)).toEqual([])
  })
})

describe('containerOptionGroups', () => {
  const catalogue = {
    characters: [{ id: 'c1', name: 'Ottoline' }],
    projects: [{ id: 'p1', name: 'Windmill' }],
    groups: [{ id: 'g1', name: 'Rowers' }],
  }

  it('offers characters, General, projects and groups under encoded keys', () => {
    expect(containerOptionGroups(catalogue, 'Quilltap General')).toEqual([
      { label: 'Characters', options: [{ key: 'character:c1', name: 'Ottoline' }] },
      { label: 'General', options: [{ key: 'general:', name: 'Quilltap General' }] },
      { label: 'Projects', options: [{ key: 'project:p1', name: 'Windmill' }] },
      { label: 'Groups', options: [{ key: 'group:g1', name: 'Rowers' }] },
    ])
  })

  it('leaves out excluded containers and drops an emptied or empty group', () => {
    const groups = containerOptionGroups({ ...catalogue, groups: [] }, 'General', ['general:', 'character:c1'])
    expect(groups.map((g) => g.label)).toEqual(['Projects'])
  })
})
