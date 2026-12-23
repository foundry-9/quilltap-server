/**
 * What the document picker reads from the server, and how it sorts and labels
 * it. Shared by the React and the Angular picker; no framework.
 *
 * @module lib/ui/document-mode/picker
 */

export interface MountPoint {
  id: string
  name: string
  type: string
}

/**
 * A document store reachable from this chat, as returned by
 * `?action=accessible-stores`. `name` is the canonical mount name (used to
 * open documents — `document_store` paths resolve by name); `label` is the
 * display text (a character's name for vaults).
 */
export interface AccessibleStore {
  mountPointId: string
  name: string
  label: string
  kind: 'character' | 'document-store'
  mountType: 'filesystem' | 'obsidian' | 'database'
  storeType: 'documents' | 'character'
  characterId?: string
  /** True when reached via a group membership — bucketed into "Group Files". */
  isGroupStore?: boolean
}

/** A store behind a left-column button: the project's own, or Quilltap General (see server). */
export interface LibraryTarget {
  mountPointId: string
  name: string
  mountType: 'filesystem' | 'obsidian' | 'database'
}

export interface AccessibleStoresResponse {
  stores?: AccessibleStore[]
  projectLibrary?: LibraryTarget | null
  generalLibrary?: LibraryTarget | null
}

export interface RecentDocument {
  id: string
  filePath: string
  scope: 'project' | 'document_store' | 'general'
  /** The store, by id: what reopening sends back. */
  mountPoint?: string | null
  /** The name the store carries now, for the row's label. */
  mountPointName?: string | null
  displayTitle?: string | null
  isActive?: boolean
  /** True when this recent doc was last opened in the current chat. */
  fromCurrentChat?: boolean
  updatedAt: string
}

/** The picker's shelves. */
export interface StoreBuckets {
  characterVaults: AccessibleStore[]
  groupStores: AccessibleStore[]
  databaseStores: AccessibleStore[]
  filesystemStores: AccessibleStore[]
}

/**
 * The stores by shelf. Group stores get their own shelf and are held out of
 * the generic Database-/Filesystem-backed ones so each store appears exactly
 * once.
 */
export function bucketStores(accessibleStores: readonly AccessibleStore[]): StoreBuckets {
  return {
    characterVaults: accessibleStores.filter(s => s.storeType === 'character'),
    groupStores: accessibleStores.filter(s => s.isGroupStore),
    databaseStores: accessibleStores.filter(s => s.storeType === 'documents' && s.mountType === 'database' && !s.isGroupStore),
    filesystemStores: accessibleStores.filter(s => s.storeType === 'documents' && s.mountType !== 'database' && !s.isGroupStore),
  }
}

/** Where a recent document is kept, as its row says it. */
export function recentScopeLabel(doc: Pick<RecentDocument, 'scope' | 'mountPoint' | 'mountPointName'>): string {
  if (doc.scope === 'document_store' && doc.mountPoint) return doc.mountPointName ?? 'Document store'
  return doc.scope === 'project' ? 'Project' : 'General'
}

/** What choosing a recent document does, as its row says it. */
export function recentActionLabel(doc: Pick<RecentDocument, 'isActive'>): string {
  return doc.isActive ? 'Continue editing' : 'Reopen'
}
