/**
 * The help pages and their search chunks.
 *
 * @module lib/database/tables/help
 */

import { HelpDocChunkSchema } from '@/lib/schemas/help-doc-chunk.types';
import { HelpDocSchema } from '@/lib/schemas/help-doc.types';
import { defineTable } from './define-table';

export const helpDocs = defineTable({
  name: 'help_docs',
  database: 'main',
  schema: HelpDocSchema,
  blob: ['embedding'],
  heavy: ['content', 'embedding'],
});

export const helpDocChunks = defineTable({
  name: 'help_doc_chunks',
  database: 'main',
  schema: HelpDocChunkSchema,
  blob: ['embedding'],
  heavy: ['content', 'embedding'],
});

export const HELP_TABLES = [
  helpDocs,
  helpDocChunks,
] as const;
