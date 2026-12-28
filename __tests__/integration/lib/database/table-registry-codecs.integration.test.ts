/**
 * The registry stores each column the way the repositories do today (refactor
 * 5.1, S3.P5): every codec a definition works out is compared with the one the
 * repository's own collection has on a real instance.
 *
 * S3.P7 makes the registry the source of both, and this comparison goes then.
 */

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getCollection } from '@/lib/database/manager';
import { SQLiteCollection } from '@/lib/database/backends/sqlite/backend';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { ALL_TABLES, type TableCodecs, type TableDefinition } from '@/lib/database/tables';
import { getRepositories } from '@/lib/repositories/factory';

/** The column sets a collection was made with. They are private to it. */
interface CollectionColumns {
  jsonColumns: Set<string>;
  arrayColumns: Set<string>;
  booleanColumns: Set<string>;
  blobColumns: Set<string>;
  compressedColumns: Set<string>;
}

/** Tables whose repositories read and write them with raw SQL, and the columns that SQL encodes. */
const ENCODED_BY_HAND: Record<string, Partial<TableCodecs>> = {
  held_mail: {},
  chat_avatar_timeline: {},
  chat_disguise_timeline: { json: ['snapshot', 'knownTo'] },
  chat_wardrobe_history: { json: ['slots'], booleans: ['isCurrent'] },
};

const WITH_SCHEMA = ALL_TABLES.filter((table): table is TableDefinition => table.kind === 'schema');

/** What `SQLiteCollection.hydrateRow` takes for a boolean by its name alone. */
const looksBoolean = (column: string): boolean =>
  column.startsWith('is') || ['enabled', 'active', 'npc'].includes(column);

const sorted = (columns: Iterable<string>): string[] => [...columns].sort();

const HANDLES = { main: getRawDatabase, mountIndex: getRawMountIndexDatabase, llmLogs: getRawLLMLogsDatabase };

const columnsOnDisk = ({ database, name }: TableDefinition): string[] =>
  HANDLES[database]()!.prepare('SELECT name FROM pragma_table_info(?)').pluck().all(name) as string[];

const codecsOf = (codecs: Partial<TableCodecs>) => ({
  json: sorted(codecs.json ?? []),
  arrays: sorted(codecs.arrays ?? []),
  booleans: sorted(codecs.booleans ?? []),
  blobs: sorted(codecs.blobs ?? []),
  compressed: sorted(codecs.compressed ?? []),
});

let instance: RealInstance;
/** Every collection the repositories read and write through, by table. */
const collections = new Map<string, CollectionColumns>();

beforeAll(async () => {
  instance = await startRealInstance('qt-table-registry', { template: true });

  type Opened = { getCollection?: () => Promise<unknown> };
  const repos = getRepositories();
  const found: unknown[] = [];
  for (const repo of Object.values(repos) as Opened[]) {
    if (typeof repo?.getCollection === 'function') found.push(await repo.getCollection());
  }
  // The two tables a repository reaches beside its own.
  await repos.chats.getMessages('5b1f7f0e-7a53-4f0c-9a55-0d6b2f0c1a11');
  await repos.connections.getApiKeys();
  found.push(await getCollection('chat_messages'), await getCollection('api_keys'));

  for (const collection of found) {
    if (!(collection instanceof SQLiteCollection)) throw new Error('A repository answered another kind of collection');
    collections.set(collection.name, collection as unknown as CollectionColumns);
  }
});
afterAll(async () => { await instance?.stop(); });

it('has a definition with a schema for every table a repository opens as a collection', () => {
  expect(collections.size).toBeGreaterThan(40);
  expect(sorted([...collections.keys(), ...Object.keys(ENCODED_BY_HAND)])).toEqual(sorted(WITH_SCHEMA.map((table) => table.name)));
});

it.each(WITH_SCHEMA.map((table) => [table.name, table] as const))('%s: the codecs are the ones in use', (name, table) => {
  const byHand = ENCODED_BY_HAND[name];
  if (byHand) {
    expect(codecsOf(table.codecs)).toEqual(codecsOf(byHand));
    return;
  }

  const today = collections.get(name)!;
  const columns = columnsOnDisk(table);
  // A project's or group's collection also has codecs for the fields that live
  // in its vault. No column holds them, so no row is ever decoded by them.
  const stored = (codec: Set<string>) => columns.filter((column) => codec.has(column));
  // The guess is made for a column no other codec has claimed.
  const guessed = columns.filter((column) => looksBoolean(column)
    && !today.jsonColumns.has(column) && !today.blobColumns.has(column) && !today.compressedColumns.has(column));

  expect(codecsOf(table.codecs)).toEqual({
    json: sorted(stored(today.jsonColumns)),
    arrays: sorted(stored(today.arrayColumns)),
    booleans: sorted(new Set([...stored(today.booleanColumns), ...guessed])),
    blobs: sorted(stored(today.blobColumns)),
    compressed: sorted(stored(today.compressedColumns)),
  });
});

it('is where the two booleans only their names gave away are written down', () => {
  const messages = WITH_SCHEMA.find((table) => table.name === 'chat_messages')!;
  expect(sorted(messages.codecs.booleans).filter((column) => !collections.get('chat_messages')!.booleanColumns.has(column)))
    .toEqual(['isEstablishedFact', 'isSilentMessage']);
});
