/**
 * The Library's Search & Replace: what the page sends and what it is told.
 *
 * Client-safe types only. The request is validated by the schema in the
 * route (`server/routes/v1/search-replace/route.ts`).
 *
 * Also the scoped search and replace's request and result (one chat or one
 * character: `search-replace-service.ts`, the Salon's and Aurora's modal).
 *
 * @module search-replace/types
 */

import type { CoreProgressEvent } from '@/lib/progress/operation-progress';
import type { MatchExcerpt } from './text-matcher';
import type { ReplaceTargetId } from './targets';

/** Longest search or replacement text accepted. */
export const GLOBAL_REPLACE_MAX_TEXT_LENGTH = 1000;

/** `POST /api/v1/search-replace?action=global-preview` and `?action=global-execute`. */
export interface GlobalReplaceRequest {
  searchText: string;
  replaceText: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  /** The classes to search (preview) or rewrite (execute). */
  targets: ReplaceTargetId[];
  /** Execute only: the id progress is published under (a UUID the page makes up). */
  progressId?: string;
}

/** One occurrence shown in the preview. */
export interface ReplaceSample {
  /** Where it is, for a person: "Chat: The Long Night", "Lore/Harbour.md in Field Notes". */
  location: string;
  /** Which part of the record, when there is more than one: "summary", "identity". */
  field?: string;
  excerpt: MatchExcerpt;
}

/** What a search found in one class. */
export interface TargetPreview {
  id: ReplaceTargetId;
  /** Records that would change. */
  records: number;
  /** Occurrences of the term in them. */
  occurrences: number;
  /** A few of the occurrences. */
  samples: ReplaceSample[];
  /** Things the operator should know: records skipped, and why. */
  notes: string[];
}

export interface GlobalReplacePreview {
  targets: TargetPreview[];
  totalRecords: number;
  totalOccurrences: number;
}

/** What a replace did to one class. */
export interface TargetOutcome {
  id: ReplaceTargetId;
  recordsChanged: number;
  occurrences: number;
  /** Embeddings rebuilt on the spot. */
  reembedded: number;
  /** Things queued for re-embedding (conversations for messages; otherwise the records rewritten). */
  reembedQueued: number;
  /** The first few failures, worded for a person. */
  errors: string[];
  /** How many records failed in all. */
  errorCount: number;
  notes: string[];
}

export interface GlobalReplaceResult {
  targets: TargetOutcome[];
  totalRecordsChanged: number;
  totalOccurrences: number;
  totalErrors: number;
  durationMs: number;
  /**
   * True when the run was stopped on request before it finished (#441). What
   * was rewritten before the stop stays rewritten; a class not reached has a
   * note saying so.
   */
  stopped: boolean;
}

/**
 * Progress published while a replace runs, read from
 * `GET /api/v1/search-replace?action=global-progress&id=<progressId>` (SSE).
 */
export type GlobalReplaceProgressEvent =
  | CoreProgressEvent
  /** A class has begun. `index` is 1-based. */
  | { kind: 'target'; targetId: ReplaceTargetId; label: string; index: number; total: number; ts: number }
  /** Records of the running class handled so far. */
  | { kind: 'progress'; targetId: ReplaceTargetId; done: number; total: number; ts: number };

// ---- The scoped search and replace (one chat or one character) ----

/**
 * Scope for search and replace operations
 * User-controlled characters use controlledBy: 'user' on the CHARACTER type
 */
export type SearchReplaceScope =
  | { type: 'chat'; chatId: string }
  | { type: 'character'; characterId: string };

/**
 * Request payload for search and replace operations
 */
export interface SearchReplaceRequest {
  scope: SearchReplaceScope;
  searchText: string;
  replaceText: string;
  includeMessages: boolean;
  includeMemories: boolean;
}

/**
 * Preview counts before executing a search/replace
 */
export interface SearchReplacePreview {
  messageMatches: number;
  memoryMatches: number;
  affectedChats: number;
  affectedMemories: number;
}

/**
 * Result of a search/replace execution
 */
export interface SearchReplaceResult {
  messagesUpdated: number;
  memoriesUpdated: number;
  chatsAffected: number;
  errors: string[];
}
