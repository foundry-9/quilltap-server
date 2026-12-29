/**
 * The gate on heavy columns (`lib/database/heavy-columns.ts`). A table's
 * definition names them, and a vector or a compressed column is always one, so a
 * new one cannot slip into the lists that select `lightColumns`.
 */

import type { z } from 'zod';

import { HEAVY_COLUMNS, lightColumns, type HeavyColumn } from '@/lib/database/heavy-columns';
import { ALL_TABLES, defineTable, type TableDefinition } from '@/lib/database/tables';
import { chats } from '@/lib/database/tables/chats';
import { memories } from '@/lib/database/tables/memory';
import { MemorySchema, type Memory } from '@/lib/schemas/types';

const ROW_TABLES = ALL_TABLES.filter((table): table is TableDefinition => table.kind === 'schema');

const undeclared = ({ codecs, heavy }: Pick<TableDefinition, 'codecs' | 'heavy'>): string[] =>
  [...codecs.blobs, ...codecs.compressed].filter((column) => !heavy.includes(column));
const unknown = ({ schema, heavy }: Pick<TableDefinition, 'schema' | 'heavy'>): string[] =>
  heavy.filter((column) => !Object.hasOwn(schema.shape, column));

describe('the heavy columns of the registry', () => {
  it.each(ROW_TABLES.map((table) => [table.name, table] as const))('%s: each is a column, and no vector or compressed column is missing', (_name, table) => {
    expect(unknown(table)).toEqual([]);
    expect(undeclared(table)).toEqual([]);
  });

  it('are what they are', () => {
    expect(Object.fromEntries(HEAVY_COLUMNS)).toEqual({
      chats: ['compiledIdentityStacks', 'sceneState', 'state'],
      chat_messages: [
        'content', 'opaqueContent', 'description', 'rawResponse', 'reasoningContent', 'reasoningSegments',
        'debugMemoryLogs', 'pendingExternalPrompt', 'pendingExternalPromptFull',
      ],
      conversation_chunks: ['content', 'embedding'],
      memories: ['embedding'],
      help_docs: ['content', 'embedding'],
      help_doc_chunks: ['content', 'embedding'],
      doc_mount_file_links: ['extractedText'],
      doc_mount_chunks: ['content', 'embedding'],
      llm_logs: ['request', 'response'],
    });
  });

  it('the check catches a vector and a compressed column that were not declared, and a name that is no column', () => {
    const planted = defineTable({ name: 'planted', database: 'main', schema: MemorySchema, blob: ['embedding'], compressed: ['content'] });
    expect(undeclared(planted)).toEqual(['embedding', 'content']);
    expect(unknown({ ...planted, heavy: ['embeding'] })).toEqual(['embeding']);
  });

  it('every table that has some can be read by a part of its columns', () => {
    for (const table of ROW_TABLES.filter(({ heavy }) => heavy.length > 0)) {
      // Zod refuses to pick from a schema with a rule over several fields.
      expect(() => (table.schema as z.ZodObject).pick({ id: true })).not.toThrow();
    }
  });
});

describe('lightColumns', () => {
  it('is the row without them', () => {
    expect([...lightColumns(memories), 'embedding'].sort()).toEqual(Object.keys(MemorySchema.shape).sort());
    expect(lightColumns(chats)).toEqual(expect.arrayContaining(['id', 'title', 'participants']));
    expect(lightColumns(chats)).not.toEqual(expect.arrayContaining(['state']));
  });

  it('says so in its type', () => {
    const columns: Exclude<keyof Memory, 'embedding'>[] = lightColumns(memories);
    const heavy: HeavyColumn<'chats'>[] = ['compiledIdentityStacks', 'sceneState', 'state'];
    // @ts-expect-error -- a title is no heavy column
    const light: HeavyColumn<'chats'> = 'title';
    expect(columns).toEqual(lightColumns(memories));
    expect(heavy).not.toContain(light);
  });
});
