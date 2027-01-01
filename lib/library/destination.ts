/**
 * The stores a file or folder may be sent to, and what the destination dialog
 * says of each way of sending it.
 *
 * @module lib/library/destination
 */

import type { DestinationMode } from '@/lib/folder-browser/destination'
import { deriveMountCapabilities } from '@/lib/mount-index/capabilities'
import { canLinkBetween, capabilitiesOf, type BrowserStore } from '@/lib/folder-browser/document-actions'
import type { DocMountPoint } from '@/lib/schemas/mount-index.types'
import { compareTitles } from '@/lib/utils/title-sort'

export interface StoreSummary extends BrowserStore {
  name: string
  storeType: 'documents' | 'character'
}

export interface DocumentDestination {
  mountPointId: string
  folder: string
}

/** The store list as a destination chooser shows it: by name, with capabilities derived. */
export function summarizeStores(rows: ReadonlyArray<DocMountPoint & { ownerArchived?: boolean }>): StoreSummary[] {
  return rows
    .map((mp) => ({
      id: mp.id,
      name: mp.name,
      mountType: mp.mountType,
      storeType: mp.storeType,
      enabled: mp.enabled,
      ownerArchived: mp.ownerArchived === true,
      capabilities: deriveMountCapabilities(mp, { ownerArchived: mp.ownerArchived === true }),
    }))
    .sort((a, b) => compareTitles(a.name, b.name))
}

/** The stores that can take what is sent from `source` by `mode`. */
export function eligibleStores(
  stores: readonly StoreSummary[],
  mode: DestinationMode,
  source: BrowserStore | undefined,
): StoreSummary[] {
  return stores.filter((s) =>
    mode === 'link' ? (source ? canLinkBetween(source, s) : false) : s.enabled !== false && capabilitiesOf(s).canMoveIn,
  )
}

export const DESTINATION_NOTES: Record<DestinationMode, string> = {
  move: 'Choose a store and a folder. A file of the same name already there stops the move.',
  copy: 'Choose a store and a folder. The copy is independent of the original.',
  link: 'A hard link is the same file in two places: an edit through either reaches both.',
  save: 'Choose a store, a folder and a name.',
}
