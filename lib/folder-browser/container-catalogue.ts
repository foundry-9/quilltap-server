/**
 * Every container a tiered item can live in, as a browser offers them: the
 * characters, projects and groups sorted by name, and the grouped options of
 * a container select. Shared by the React and the Angular browsers.
 * Client-safe: pure.
 *
 * @module lib/folder-browser/container-catalogue
 */

import { compareTitles } from '@/lib/utils/title-sort'
import {
  GENERAL_CONTAINER,
  encodeWardrobeContainer,
  type WardrobeContainer,
} from '@/lib/wardrobe/wardrobe-container'

export interface CatalogueEntry {
  id: string
  name: string
}

export interface CatalogueCharacter extends CatalogueEntry {
  avatarUrl?: string | null
}

export interface ContainerCatalogue {
  characters: CatalogueCharacter[]
  projects: CatalogueEntry[]
  groups: CatalogueEntry[]
  /** The characters read has settled (successfully or not) — auto-selection waits for it. */
  charactersSettled: boolean
  /** Any of the three reads is still loading. */
  loading: boolean
}

const byName = (a: { name: string }, b: { name: string }): number => compareTitles(a.name, b.name)

export function catalogueCharacters(rows: readonly CatalogueCharacter[] | undefined): CatalogueCharacter[] {
  return [...(rows ?? [])].sort(byName)
}

export function catalogueProjects(rows: readonly CatalogueEntry[] | undefined): CatalogueEntry[] {
  return (rows ?? []).map((p) => ({ id: p.id, name: p.name || 'Untitled project' })).sort(byName)
}

export function catalogueGroups(rows: readonly CatalogueEntry[] | undefined): CatalogueEntry[] {
  return (rows ?? []).map((g) => ({ id: g.id, name: g.name || 'Untitled group' })).sort(byName)
}

/** One `<optgroup>` of a container select; an option's key is the container's encoded key (`scope:id`). */
export interface ContainerOptionGroup {
  label: string
  options: Array<{ key: string; name: string }>
}

/** Characters, General, Projects, Groups; containers in `exclude` are left out and an empty group is dropped. */
export function containerOptionGroups(
  catalogue: Pick<ContainerCatalogue, 'characters' | 'projects' | 'groups'>,
  generalName: string,
  exclude: readonly string[] = [],
): ContainerOptionGroup[] {
  const options = (scope: WardrobeContainer['scope'], entries: ReadonlyArray<{ id: string; name: string }>) =>
    entries
      .map((e) => ({ key: encodeWardrobeContainer({ scope, id: e.id }), name: e.name }))
      .filter((o) => !exclude.includes(o.key))
  return [
    { label: 'Characters', options: options('character', catalogue.characters) },
    {
      label: 'General',
      options: [{ key: encodeWardrobeContainer(GENERAL_CONTAINER), name: generalName }].filter((o) => !exclude.includes(o.key)),
    },
    { label: 'Projects', options: options('project', catalogue.projects) },
    { label: 'Groups', options: options('group', catalogue.groups) },
  ].filter((g) => g.options.length > 0)
}
