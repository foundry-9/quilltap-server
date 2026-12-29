/**
 * A re-apply of the embedding profile rewrites every stored vector, a page at
 * a time, while the rest of the server goes on. What changes meanwhile stands
 * (refactor 5.1, S3.P4): a vector embedded again is not overwritten by the
 * shortened old one, and when another profile is made the default, or the
 * default's own output is changed, the pass ends, since the longer vectors are
 * then of the new standard.
 */

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { outsideConnectionTurn, withConnectionTurn } from '@/lib/database/connection-turn';
import { blobToFloat32, float32ToBlob } from '@/lib/embedding/float32-conversion';
import { reapplyEmbeddingProfile } from '@/lib/embedding/reapply-profile';
import { getRepositories } from '@/lib/repositories/factory';
import type { EmbeddingProfile } from '@/lib/schemas/types';

const WIDE = 8;
const TARGET = 4;
/** One full page of `reapplyTable`, and the start of a second. */
const MEMORIES = 510;
const LAST_OF_PAGE_ONE = 'm-0499';
const AT = '2026-05-04T10:00:00.000Z';

let instance: RealInstance;
let profile: EmbeddingProfile;
let other: EmbeddingProfile;
const main = () => getRawDatabase()!;
const mount = () => getRawMountIndexDatabase()!;

const vector = (seed: number) => Float32Array.from({ length: WIDE }, (_, i) => Math.sin(seed * 7 + i + 1));
const memoryId = (i: number) => `m-${String(i).padStart(4, '0')}`;
const vectorOf = (id: string) => blobToFloat32(
  (main().prepare('SELECT embedding FROM memories WHERE id = ?').get(id) as { embedding: Buffer }).embedding);
const lengthsIn = (db: ReturnType<typeof main>, table: string) => (db.prepare(
  `SELECT embedding FROM "${table}" WHERE embedding IS NOT NULL ORDER BY id`).all() as { embedding: Buffer }[])
  .map((row) => blobToFloat32(row.embedding).length);

/** Run `then` when the row `id` has been rewritten, as soon as the pass waits for anything. */
function onRewriteOf(id: string, then: () => void): void {
  // Not in the trigger itself: a connection cannot write while it runs a statement.
  main().function('something_happens', { deterministic: false }, () => { queueMicrotask(then); return 1; });
  main().exec(`CREATE TEMP TRIGGER on_rewrite AFTER UPDATE OF embedding ON main."memories" WHEN NEW.id = '${id}'
    BEGIN SELECT something_happens(); END`);
}
/** Make `other` the default: the stored flags, as `makeDefault` leaves them. */
const magnitude = (v: Float32Array) => Math.hypot(...v);
/** Edit the default profile while the pass runs, as saving its form does. */
const editDefault = (column: string, value: unknown) => {
  main().prepare(`UPDATE embedding_profiles SET "${column}" = ? WHERE id = ?`).run(value, profile.id);
};
const makeOtherDefault = () => { main().prepare('UPDATE embedding_profiles SET "isDefault" = ("id" = ?)').run(other.id); };

beforeAll(async () => {
  instance = await startRealInstance('reapply-while-things-change');
  const make = (name: string, isDefault: boolean) => getRepositories().embeddingProfiles.create({
    name, provider: 'OLLAMA', modelName: 'm', baseUrl: 'http://localhost:11434', isDefault, tags: [],
    truncateToDimensions: TARGET, normalizeL2: true,
  } as never);
  profile = await make('Short vectors', true);
  other = await make('Long vectors', false);
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(() => {
  main().prepare(`UPDATE embedding_profiles SET "isDefault" = ("id" = ?), "provider" = 'OLLAMA', "modelName" = 'm',
    "dimensions" = NULL, "truncateToDimensions" = ?, "normalizeL2" = 1`).run(profile.id, TARGET);
  main().exec('DELETE FROM memories; DELETE FROM conversation_chunks; DELETE FROM help_docs; DELETE FROM help_doc_chunks');
  mount().exec('DELETE FROM doc_mount_chunks');
  const memory = main().prepare(
    'INSERT INTO memories (id, characterId, content, summary, embedding, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)');
  main().transaction(() => {
    for (let i = 0; i < MEMORIES; i++) memory.run(memoryId(i), 'c', 'x', 'x', float32ToBlob(vector(i)), AT, AT);
  })();
  mount().prepare(
    'INSERT INTO doc_mount_chunks (id, linkId, mountPointId, chunkIndex, content, tokenCount, embedding, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, 1, ?, ?, ?)',
  ).run('d-1', 'l', 'p', 'x', float32ToBlob(vector(1)), AT, AT);
});
afterEach(() => {
  jest.restoreAllMocks();
  globalThis.__quilltapMountIndexDegraded = undefined;
  main().exec('DROP TRIGGER IF EXISTS on_rewrite');
});

it('a vector embedded again while a page waits for the connection is not overwritten by the old one', async () => {
  // Once the backup is made, a job's results are being saved and hold the
  // connection; among them is a new vector for the first memory.
  const exec = main().exec.bind(main());
  let saved: Promise<void> | undefined;
  jest.spyOn(main(), 'exec').mockImplementation(((sql: string) => {
    const answer = exec(sql);
    if (sql.startsWith('VACUUM INTO')) {
      exec('BEGIN IMMEDIATE');
      saved = outsideConnectionTurn(() => withConnectionTurn('main', 'a job', async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        main().prepare('UPDATE memories SET embedding = ? WHERE id = ?').run(float32ToBlob(vector(9_000)), memoryId(0));
        exec('COMMIT');
      }));
    }
    return answer;
  }) as never);

  await reapplyEmbeddingProfile(profile);
  await saved;

  const stored = vectorOf(memoryId(0));
  const [a, b] = vector(9_000);
  expect(stored).toHaveLength(TARGET);
  expect(stored[1] / stored[0]).toBeCloseTo(b / a, 1);
});

it('when another profile is made the default between two pages, the later pages keep their length', async () => {
  onRewriteOf(LAST_OF_PAGE_ONE, makeOtherDefault);

  await reapplyEmbeddingProfile(profile);

  const lengths = lengthsIn(main(), 'memories');
  expect(lengths.slice(0, 500).every((length) => length === TARGET)).toBe(true);
  expect(lengths.slice(500)).toEqual(Array(MEMORIES - 500).fill(WIDE));
  expect(lengthsIn(mount(), 'doc_mount_chunks')).toEqual([WIDE]);
});

it('when it is made the default before the documents\' turn, their vectors keep their length', async () => {
  onRewriteOf(memoryId(MEMORIES - 1), makeOtherDefault);

  const result = await reapplyEmbeddingProfile(profile);

  expect(new Set(lengthsIn(main(), 'memories'))).toEqual(new Set([TARGET]));
  expect(lengthsIn(mount(), 'doc_mount_chunks')).toEqual([WIDE]);
  expect(result.totalTruncated).toBe(MEMORIES);
  expect(result.mountBackupPath).toBeNull();
});

it.each([
  ['truncateToDimensions', WIDE],
  ['truncateToDimensions', null],
  ['truncateToDimensions', TARGET - 1],
  ['dimensions', WIDE],
  ['modelName', 'another-model'],
  ['provider', 'OPENAI'],
])('when the default profile\'s %s becomes %s between two pages, the later pages keep their length', async (column, value) => {
  onRewriteOf(LAST_OF_PAGE_ONE, () => editDefault(column, value));

  const result = await reapplyEmbeddingProfile(profile);

  expect(lengthsIn(main(), 'memories').slice(500)).toEqual(Array(MEMORIES - 500).fill(WIDE));
  expect(lengthsIn(mount(), 'doc_mount_chunks')).toEqual([WIDE]);
  expect(result).toMatchObject({ stopped: true, totalTruncated: 500, mountBackupPath: null });
});

it.each([
  ['main', 0, 'backupPath'],
  ['mountIndex', MEMORIES, 'mountBackupPath'],
] as const)('when it is widened while the backup of %s waits for the connection, nothing more is done', async (database, done, backup) => {
  let letGo: () => void = () => {};
  const held = withConnectionTurn(database, 'a job', () => new Promise<void>((resolve) => { letGo = resolve; }));

  const pass = reapplyEmbeddingProfile(profile);
  // Until the pass has nothing left to do but wait for that turn.
  await new Promise((resolve) => setTimeout(resolve, 300));
  editDefault('truncateToDimensions', WIDE);
  letGo();
  await held;
  const result = await pass;

  expect(result).toMatchObject({ stopped: true, totalTruncated: done, [backup]: null });
  expect(lengthsIn(mount(), 'doc_mount_chunks')).toEqual([WIDE]);
});

it('when only its normalization is switched off, the pass goes on and the later pages follow the new setting', async () => {
  // Nothing is queued for this change, so a pass that ended here would leave the rest too long.
  onRewriteOf(LAST_OF_PAGE_ONE, () => editDefault('normalizeL2', 0));

  const result = await reapplyEmbeddingProfile(profile);

  expect(result).toMatchObject({ stopped: false, totalTruncated: MEMORIES + 1 });
  expect(new Set(lengthsIn(main(), 'memories'))).toEqual(new Set([TARGET]));
  expect(magnitude(vectorOf(memoryId(0)))).toBeCloseTo(1, 1);
  const last = memoryId(MEMORIES - 1);
  expect(magnitude(vectorOf(last))).toBeCloseTo(magnitude(vector(MEMORIES - 1).slice(0, TARGET)), 1);
  expect(magnitude(vectorOf(last))).not.toBeCloseTo(1, 1);
});

it('a profile that is not the default when the pass begins rewrites nothing and makes no backup', async () => {
  makeOtherDefault();

  const result = await reapplyEmbeddingProfile(profile);

  expect(result.totalTruncated).toBe(0);
  expect(result.backupPath).toBeNull();
  expect(new Set(lengthsIn(main(), 'memories'))).toEqual(new Set([WIDE]));
});

it('a default that cannot be read ends the pass with an error, and the later pages keep their length', async () => {
  onRewriteOf(LAST_OF_PAGE_ONE, () => {
    // From here on the profiles cannot be read.
    const prepare = main().prepare.bind(main());
    jest.spyOn(main(), 'prepare').mockImplementation(((sql: string) => {
      if (sql.includes('"embedding_profiles"')) throw sqliteError('SQLITE_IOERR_READ');
      return prepare(sql);
    }) as never);
  });

  await expect(reapplyEmbeddingProfile(profile)).rejects.toMatchObject({ code: 'READ_FAILED' });

  jest.restoreAllMocks();
  const lengths = lengthsIn(main(), 'memories');
  expect(lengths.slice(500)).toEqual(Array(MEMORIES - 500).fill(WIDE));
});

it('a mount index that is open but damaged is left alone, and the main database is done', async () => {
  // As the start-up integrity check leaves it: marked, with its connection open.
  globalThis.__quilltapMountIndexDegraded = true;

  const result = await reapplyEmbeddingProfile(profile);

  expect(result).toMatchObject({ stopped: false, totalTruncated: MEMORIES, mountBackupPath: null });
  expect(new Set(lengthsIn(main(), 'memories'))).toEqual(new Set([TARGET]));
  expect(lengthsIn(mount(), 'doc_mount_chunks')).toEqual([WIDE]);
});
