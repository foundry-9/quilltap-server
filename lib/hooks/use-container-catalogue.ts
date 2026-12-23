'use client'

/**
 * Every container a tiered item can live in — the characters, projects and
 * groups lists, read through their shared query keys and sorted by name — for
 * the wardrobe's and the Inventory's container selects and their
 * Move / Copy to another tier dialogs. (Quilltap General is always there and
 * needs no read.)
 *
 * @module lib/hooks/use-container-catalogue
 */

import { useMemo } from 'react'
import { useCharactersList } from '@/lib/hooks/use-characters-list'
import { useProjectsQuery } from '@/lib/hooks/use-projects'
import { useGroupsQuery } from '@/lib/hooks/use-groups'
import {
  catalogueCharacters,
  catalogueGroups,
  catalogueProjects,
  type CatalogueCharacter,
  type CatalogueEntry,
  type ContainerCatalogue,
} from '@/lib/folder-browser/container-catalogue'

export type { CatalogueCharacter, CatalogueEntry, ContainerCatalogue } from '@/lib/folder-browser/container-catalogue'

export function useContainerCatalogue(): ContainerCatalogue {
  const characters = useCharactersList<CatalogueCharacter>()
  const projects = useProjectsQuery<CatalogueEntry>()
  const groups = useGroupsQuery<CatalogueEntry>()
  return {
    characters: useMemo(() => catalogueCharacters(characters.data), [characters.data]),
    projects: useMemo(() => catalogueProjects(projects.data), [projects.data]),
    groups: useMemo(() => catalogueGroups(groups.data), [groups.data]),
    charactersSettled: characters.isFetched,
    loading: characters.isLoading || projects.isLoading || groups.isLoading,
  }
}
