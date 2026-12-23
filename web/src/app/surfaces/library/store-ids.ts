/**
 * Which store a Library view's `StoreRef` names, found through the existing
 * reads: the port of `components/library/store-ids.ts`. Quilltap Uploads is
 * found by its flag on the store list (never by name), a project's own store
 * by `officialMountPointId` or the store the start-up heal would pick, and a
 * character's vault by the id on the character's record.
 */

import { computed, type Signal } from '@angular/core';

import { storeRefKind, type StoreRef } from '@/lib/library/views';
import { pickPrimaryProjectStore, type StoreLike } from '@/lib/mount-index/project-store-naming';

import { injectCharacter } from '../../data/character';
import { injectDocumentStores } from '../../data/document-stores';
import { injectOwnerStores } from '../../data/owner-store-links';

/** A store ref, resolved: the id once known, and whether it is still being looked up or could not be. */
export interface ResolvedStoreId {
  storeId: string | null;
  isLoading: boolean;
  isError: boolean;
}

interface UploadsStoreRow {
  id: string;
  isUploadsStore?: boolean;
}

const pickUploadsStoreId = (stores: UploadsStoreRow[]): string | null => stores.find((store) => store.isUploadsStore)?.id ?? null;

/** The id of the Quilltap Uploads store, once known (null when it was never provisioned). */
export function injectUploadsStoreId(enabled: () => boolean = () => true): Signal<ResolvedStoreId> {
  const query = injectDocumentStores<UploadsStoreRow, string | null>(() => ({ select: pickUploadsStoreId, enabled: enabled() }));
  return computed(() => ({ storeId: query.data() ?? null, isLoading: query.isLoading(), isError: query.isError() }));
}

/** The id of a project's own store, once known (null when it has none). Idle while the id is null. */
export function injectProjectStoreId(projectId: () => string | null): Signal<ResolvedStoreId> {
  const query = injectOwnerStores<StoreLike & { id: string }>(() => ({ kind: 'project', id: projectId() ?? '' }));
  return computed(() => {
    const data = query.data();
    const storeId = data ? (data.officialMountPointId ?? pickPrimaryProjectStore(data.mountPoints)?.id ?? null) : null;
    return { storeId, isLoading: !!projectId() && query.isLoading(), isError: query.isError() };
  });
}

/** The id of a character's vault, once known (null when it has none). Idle while the id is null. */
export function injectCharacterVaultStoreId(characterId: () => string | null): Signal<ResolvedStoreId> {
  const query = injectCharacter(
    () => characterId() ?? '',
    () => ({ enabled: Boolean(characterId()) }),
  );
  return computed(() => ({
    storeId: query.data()?.characterDocumentMountPointId ?? null,
    isLoading: !!characterId() && query.isLoading(),
    isError: !!characterId() && query.isError(),
  }));
}

/** The store a ref names. Only the lookup the ref needs is enabled: a ref by id costs no read. */
export function injectStoreRefId(ref: () => StoreRef): Signal<ResolvedStoreId> {
  const uploads = injectUploadsStoreId(() => storeRefKind(ref()) === 'uploads');
  const project = injectProjectStoreId(() => {
    const current = ref();
    return 'projectId' in current ? current.projectId : null;
  });
  const vault = injectCharacterVaultStoreId(() => {
    const current = ref();
    return 'characterVault' in current ? current.characterVault : null;
  });
  return computed(() => {
    const current = ref();
    if ('id' in current) return { storeId: current.id, isLoading: false, isError: false };
    if ('uploads' in current) return uploads();
    return 'projectId' in current ? project() : vault();
  });
}
