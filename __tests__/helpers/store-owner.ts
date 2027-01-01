/** What `classifyMountOrThrow` answers for a store with one holder, or for Quilltap General. */

import type { StoreOwnerInfo } from '@/lib/mount-index/reach'

export function storeOwner(
  { scope, ownerId, ownerName, archived = false }: Pick<StoreOwnerInfo, 'scope' | 'ownerId' | 'ownerName'> & { archived?: boolean },
  mountPointId = 'mp',
): StoreOwnerInfo {
  const holders = scope === 'general' || ownerId === null ? [] : [{ kind: scope, id: ownerId, name: ownerName, mountPointId, archived }]
  return { scope, ownerId, ownerName, archived, holders }
}
