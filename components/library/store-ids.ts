'use client'

/**
 * Which store a Library view's `StoreRef` names, found through the existing
 * store reads: Quilltap Uploads by the `isUploadsStore` flag on the
 * `GET /api/v1/mount-points` list (never by name), and a project's own store
 * by the `officialMountPointId` its store list carries, falling back for a
 * project from before that column was filled to the store the start-up heal
 * would pick among its linked ones.
 *
 * @module components/library/store-ids
 */

import { useDocumentStoresQuery } from '@/lib/hooks/use-document-stores'
import { useOwnerStoresQuery } from '@/lib/hooks/use-owner-store-links'
import { pickPrimaryProjectStore, type StoreLike } from '@/lib/mount-index/project-store-naming'
import { storeRefKind, type StoreRef } from '@/lib/library/views'

/** A store ref, resolved: the id once known, and whether it is still being looked up or could not be. */
export interface ResolvedStoreId {
  storeId: string | null
  isLoading: boolean
  isError: boolean
}

interface UploadsStoreRow {
  id: string
  isUploadsStore?: boolean
}

const pickUploadsStoreId = (stores: UploadsStoreRow[]): string | null =>
  stores.find((store) => store.isUploadsStore)?.id ?? null

/** The id of the Quilltap Uploads store, once known (null when it was never provisioned). */
export function useUploadsStoreId(options?: { enabled?: boolean }): ResolvedStoreId {
  const query = useDocumentStoresQuery<UploadsStoreRow, string | null>({
    select: pickUploadsStoreId,
    enabled: options?.enabled,
  })
  return { storeId: query.data ?? null, isLoading: query.isLoading, isError: query.isError }
}

/** The id of a project's own store, once known (null when it has none). Idle while `projectId` is null. */
export function useProjectStoreId(projectId: string | null): ResolvedStoreId {
  const query = useOwnerStoresQuery<StoreLike & { id: string }>({ kind: 'project', id: projectId ?? '' })
  const data = query.data
  const storeId = data ? (data.officialMountPointId ?? pickPrimaryProjectStore(data.mountPoints)?.id ?? null) : null
  return { storeId, isLoading: !!projectId && query.isLoading, isError: query.isError }
}

/**
 * The store a ref names. Both lookups are always called (hooks may not be
 * conditional); only the one the ref needs is enabled, so a ref by id costs
 * no read at all.
 */
export function useStoreRefId(ref: StoreRef): ResolvedStoreId {
  const kind = storeRefKind(ref)
  const uploads = useUploadsStoreId({ enabled: kind === 'uploads' })
  const project = useProjectStoreId('projectId' in ref ? ref.projectId : null)
  if ('id' in ref) return { storeId: ref.id, isLoading: false, isError: false }
  return kind === 'uploads' ? uploads : project
}
