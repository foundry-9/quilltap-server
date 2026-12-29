/**
 * Memories, their embeddings' bookkeeping, and the running histories.
 *
 * @module lib/database/tables/memory
 */

import { EmbeddingStatusSchema, TfidfVocabularySchema } from '@/lib/schemas/embedding-job.types';
import { HistoryFilingSchema, HistorySchema, HistorySweepCursorSchema } from '@/lib/schemas/history.types';
import { MemoryExtractionCursorSchema } from '@/lib/schemas/memory-extraction-cursor.types';
import { MemorySchema } from '@/lib/schemas/memory.types';
import { defineTable } from './define-table';

export const memories = defineTable({
  name: 'memories',
  database: 'main',
  schema: MemorySchema,
  blob: ['embedding'],
  heavy: ['embedding'],
});

export const memoryExtractionCursors = defineTable({
  name: 'memory_extraction_cursors',
  database: 'main',
  schema: MemoryExtractionCursorSchema,
});

export const embeddingStatus = defineTable({
  name: 'embedding_status',
  database: 'main',
  schema: EmbeddingStatusSchema,
  extraColumns: ['userId'],
});

export const tfidfVocabularies = defineTable({
  name: 'tfidf_vocabularies',
  database: 'main',
  schema: TfidfVocabularySchema,
  extraColumns: ['userId'],
});

export const histories = defineTable({
  name: 'histories',
  database: 'main',
  schema: HistorySchema,
});

export const historyFilings = defineTable({
  name: 'history_filings',
  database: 'main',
  schema: HistoryFilingSchema,
});

export const historySweepCursors = defineTable({
  name: 'history_sweep_cursors',
  database: 'main',
  schema: HistorySweepCursorSchema,
});

export const MEMORY_TABLES = [
  memories,
  memoryExtractionCursors,
  embeddingStatus,
  tfidfVocabularies,
  histories,
  historyFilings,
  historySweepCursors,
] as const;
