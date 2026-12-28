/**
 * The table registry: every table of the three databases, with its columns and
 * how each is stored. A new table is an entry here, in the file for its area;
 * `table-registry.test.ts` compares the registry with the schema snapshot.
 *
 * Nothing reads it yet: the repositories still take a table name, and learn
 * their codecs from `ensureCollection` and the lists in `initializeDatabase`.
 *
 * @module lib/database/tables
 */

import { CHARACTER_TABLES } from './characters';
import { CHAT_TABLES } from './chats';
import type { AnyTableDefinition } from './define-table';
import { HELP_TABLES } from './help';
import { JOB_TABLES } from './jobs';
import { LLM_LOG_TABLES } from './llm-logs';
import { MEMORY_TABLES } from './memory';
import { MOUNT_INDEX_TABLES } from './mount-index';
import { SETTINGS_TABLES } from './settings';

export { defineRawTable, defineTable } from './define-table';
export type { AnyTableDefinition, RawTableDefinition, TableCodecs, TableDefinition } from './define-table';

export const ALL_TABLES: readonly AnyTableDefinition[] = [
  ...CHAT_TABLES,
  ...CHARACTER_TABLES,
  ...MEMORY_TABLES,
  ...JOB_TABLES,
  ...SETTINGS_TABLES,
  ...HELP_TABLES,
  ...MOUNT_INDEX_TABLES,
  ...LLM_LOG_TABLES,
];
