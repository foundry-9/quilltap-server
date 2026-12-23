import { computed, type Signal } from '@angular/core';

import {
  catalogueCharacters,
  catalogueGroups,
  catalogueProjects,
  type CatalogueCharacter,
  type CatalogueEntry,
  type ContainerCatalogue,
} from '@/lib/folder-browser/container-catalogue';

import { injectCharactersList } from '../../data/characters-list';
import { injectGroups } from '../../data/groups';
import { injectProjects } from '../../data/projects';

export type { CatalogueCharacter, CatalogueEntry, ContainerCatalogue } from '@/lib/folder-browser/container-catalogue';

/**
 * Every container a tiered item can live in (the characters, projects and
 * groups lists, sorted by name), for the container selects and the transfer
 * dialogs. (Quilltap General is always there and needs no read.) The port of
 * `useContainerCatalogue` (`lib/hooks/use-container-catalogue.ts`). Call it in
 * an injection context.
 */
export function injectContainerCatalogue(): Signal<ContainerCatalogue> {
  const characters = injectCharactersList<CatalogueCharacter>();
  const projects = injectProjects<CatalogueEntry>();
  const groups = injectGroups<CatalogueEntry>();
  return computed(() => ({
    characters: catalogueCharacters(characters.data()),
    projects: catalogueProjects(projects.data()),
    groups: catalogueGroups(groups.data()),
    charactersSettled: characters.isFetched(),
    loading: characters.isLoading() || projects.isLoading() || groups.isLoading(),
  }));
}
