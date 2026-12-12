/**
 * What the memory routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call, where the body can be
 * described from `lib/schemas/` entities alone. Each handler builds its body
 * as the type named here, and each client reads it as that type.
 *
 * Left untyped by the owner's ruling (2026-12-11), because their bodies carry
 * report types `lib/memory/` owns: `POST ?action=maintain`
 * (`MaintenanceReport`), `GET ?action=maintenance-status` (`LedgerStatus`),
 * `POST ?action=repair` (`MemoryGraphRepairReport`) and
 * `POST ?action=anchor-gate-probe` (`AnchorGateProbeResult`).
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { Memory, Tag } from '@/lib/schemas/types';

/** A memory with its tags resolved, as the list, the search and the item read answer it. */
export type MemoryWithTagDetails = Memory & {
  /** The memory's tags that still exist, resolved; a deleted tag is left out. */
  tagDetails: Tag[];
};

/** `GET /api/v1/memories?characterId=…`: one page of a character's memories. */
export interface MemoryCharacterListResponse {
  memories: MemoryWithTagDetails[];
  /** Rows on this page. */
  count: number;
  /** Rows matching the filters, across every page. */
  totalCount: number;
}

/** `GET /api/v1/memories?chatId=…`: how many memories the chat's turns produced. */
export interface ChatMemoryCountResponse {
  chatId: string;
  memoryCount: number;
}

/** `GET /api/v1/memories?messageId=…`: the memories extracted from a message, or from its whole swipe group. */
export interface MessageMemoriesResponse {
  memoryCount: number;
  isSwipeGroup: boolean;
  /** Messages in the swipe group (1 for a message without one). */
  swipeCount: number;
  memories: Array<Pick<Memory, 'id' | 'summary' | 'characterId' | 'importance'>>;
}

/**
 * `GET /api/v1/memories`: one of three answers, by the query parameter given
 * (`characterId` before `chatId` before `messageId`). A client reads the
 * member for the parameter it sent.
 */
export type MemoryListResponse = MemoryCharacterListResponse | ChatMemoryCountResponse | MessageMemoriesResponse;

/** One row of `POST /api/v1/memories?action=search`: the memory, its relevance and its tags. */
export type MemorySearchRow = MemoryWithTagDetails & {
  /** The cosine (literal-boosted) or, on the text fallback, the text score. */
  score: number;
  /** True when `score` is a cosine; false on the text fallback. */
  usedEmbedding: boolean;
};

/** `POST /api/v1/memories?action=search`: the rows, cold ones included, best first. */
export interface MemorySearchResponse {
  memories: MemorySearchRow[];
  count: number;
  /** The query as searched. */
  query: string;
  /** Whether the first row's score is a cosine; false when there are no rows. */
  usedEmbedding: boolean;
}

/** `PUT /api/v1/memories/[id]`: the memory as saved (without `tagDetails`). */
export interface MemoryUpdatedResponse {
  memory: Memory;
}
