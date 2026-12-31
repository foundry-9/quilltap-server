/**
 * Search Type Definitions
 *
 * The ⌘K search's types (`GET /api/v1/ui/search`): the search types and their
 * order, the result and response shapes, and the page sizes. Read by the route
 * and by the search bar and dialog; the display labels and icons stay with the
 * components.
 *
 * @module lib/schemas/search.types
 */

export type SearchType = 'chats' | 'characters' | 'tags' | 'memories' | 'messages' | 'documents'

/**
 * Every search type, in the order the filter chips and result groups show
 * them. The single source of truth: the search dialog's chips, the route's
 * accepted `types` values and the order of the response's `groups` all read
 * this, so a new type can't be half-added. Things opened by name come first;
 * the types matched on body text come last.
 */
export const ALL_SEARCH_TYPES: SearchType[] = [
  'chats',
  'characters',
  'documents',
  'tags',
  'messages',
  'memories',
]

/**
 * How closely a result matched, best first; results inside one type are
 * sorted by it, then by `updatedAt`, newest first.
 *
 * 0 — a name or title that is exactly the query;
 * 1 — a name or title that contains the query;
 * 2 — a body (description, message, memory, document text) that contains the query;
 *     a document's path ranks 1 with its name (`searchDocumentText`);
 * 3 — a body matched by token only (a message search hit without the literal phrase),
 *     or a memory whose content contains the query and whose summary does not.
 */
export type MatchPriority = 0 | 1 | 2 | 3

export interface BaseSearchResult {
  id: string
  type: SearchType
  name: string
  matchedField: string
  matchedValue: string
  snippet: string
  url: string
  matchedTag?: {
    id: string
    name: string
  }
  matchPriority: MatchPriority
  createdAt: string
  updatedAt: string
}

export interface ChatSearchResult extends BaseSearchResult {
  type: 'chats'
  characterNames?: string[]
  messageCount?: number
  matchedViaCharacter?: {
    id: string
    name: string
  }
}

export interface CharacterSearchResult extends BaseSearchResult {
  type: 'characters'
  title?: string | null
  avatarUrl?: string | null
  isFavorite?: boolean
}

export interface TagSearchResult extends BaseSearchResult {
  type: 'tags'
  usageCount: number
  quickHide: boolean
}

export interface MemorySearchResult extends BaseSearchResult {
  type: 'memories'
  characterId: string
  characterName?: string
  importance: number
  source: 'AUTO' | 'MANUAL' | 'CONSOLIDATED'
}

export interface MessageSearchResult extends BaseSearchResult {
  type: 'messages'
  chatId: string
  chatTitle: string
  characterNames?: string[]
  role: 'USER' | 'ASSISTANT'
  messageId: string
}

/**
 * A document inside any document store that may be read (character vaults included,
 * archived ones excluded). `id` is the document's link row id; `url` is the
 * standalone deep link — the safe default that notifies no chat. The in-chat
 * open is an upgrade applied by the click handler, which addresses the
 * document by `(mountPointId, relativePath)` — the store's id, so a result
 * (and the tab or bookmark made from it) survives a rename of the store.
 */
export interface DocumentSearchResultItem extends BaseSearchResult {
  type: 'documents'
  mountPointId: string
  /** Display name of the store the document lives in. */
  mountPointName: string
  storeType: 'documents' | 'character'
  relativePath: string
}

export type SearchResult = ChatSearchResult | CharacterSearchResult | TagSearchResult | MemorySearchResult | MessageSearchResult | DocumentSearchResultItem

/** One type's share of a search: its best results and how many there are. */
export interface SearchGroup {
  type: SearchType
  /** Every match of this type, before the per-type bound and the offset; of a `capped` type, those that were read. */
  total: number
  /** At most `perType` results, best first. */
  results: SearchResult[]
  /** More results of this type follow this page. */
  hasMore: boolean
  /**
   * Set when more matched than the search reads of this type (messages and
   * documents). `total` is then a floor, and the matches beyond it cannot be
   * paged to: never show it as the whole count (`matchCount`, `lib/ui/search.ts`).
   */
  capped?: true
}

/** What a search of the document stores leaves out because it could not be read. */
export interface StoresNotSearched {
  /** How many stores have a row that could not be read. */
  unreadStores?: number
  /** Set when no character's vault was searched, because the archived characters could not be told apart. */
  vaultsUnread?: true
}

/** `GET /api/v1/ui/search`. */
export interface SearchResponse extends StoresNotSearched {
  query: string
  /** Types with at least one match, in {@link ALL_SEARCH_TYPES} order. */
  groups: SearchGroup[]
  /** Matches across every searched type; at least this many when a group is `capped`. */
  totalCount: number
  /** Matches per searched type, before the per-type bound; each is its group's `total`. */
  countsByType: Partial<Record<SearchType, number>>
}

/** Results per type in the search bar and the dialog's all-types view. */
export const SEARCH_PER_TYPE_PREVIEW = 5
/** Results per page when the dialog shows one type. */
export const SEARCH_PER_TYPE_PAGE = 20
/** The route's ceiling on `perType`. */
export const SEARCH_PER_TYPE_MAX = 50
