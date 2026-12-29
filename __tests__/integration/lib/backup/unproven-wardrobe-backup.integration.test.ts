/**
 * The wardrobe items of an older version that are in no vault (L350). Their
 * table, `wardrobe_items`, waits to be dropped until they are, and a replace
 * restore empties it. A backup therefore carries the ones a restore can put
 * into a vault, and names the others, so that a replace is refused.
 *
 * On a real instance, with the retired table made again as an upgrade that is
 * still waiting has it.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/embedding/vector-store');

import '../../../helpers/real-instance-mocks';
import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { IncompleteBackupError } from '@/lib/backup/unread-parts';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { deleteInstanceSettingSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';

const NOW = '2026-05-01T12:00:00.000Z';
const SHARED_MOVED = 'shared_wardrobe_moved_to_general_v1';
const PROJECTED = 'wardrobe_folder_projected_characters_v1';

let instance: RealInstance;
const zips: string[] = [];
const repos = () => getRepositories();
const main = () => getRawDatabase()!;

const makeTable = () => main().exec(`CREATE TABLE "wardrobe_items" (
  "id" TEXT PRIMARY KEY, "characterId" TEXT, "title" TEXT NOT NULL, "description" TEXT, "types" TEXT NOT NULL DEFAULT '[]',
  "appropriateness" TEXT, "isDefault" INTEGER DEFAULT 0, "migratedFromClothingRecordId" TEXT, "componentItemIds" TEXT, "archivedAt" TEXT,
  "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL,
  FOREIGN KEY ("characterId") REFERENCES "characters"("id") ON DELETE CASCADE)`);
function row(characterId: string | null, title: string, types = '["top"]'): string {
  const id = crypto.randomUUID();
  main().prepare(`INSERT INTO "wardrobe_items" ("id", "characterId", "title", "types", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, characterId, title, types, NOW, NOW);
  return id;
}
const titles = () => (main().prepare('SELECT title FROM "wardrobe_items" ORDER BY title').all() as Array<{ title: string }>).map((r) => r.title);
const character = async (name: string) => (await repos().characters.create({ name } as never)).id;
const withoutVault = async (name: string) => {
  const id = await character(name);
  main().prepare('UPDATE "characters" SET "characterDocumentMountPointId" = NULL WHERE "id" = ?').run(id);
  return id;
};
async function backUp() {
  const made = await createBackup(SINGLE_USER_ID);
  zips.push(made.zipPath);
  return made;
}
const wardrobePart = (manifest: Awaited<ReturnType<typeof backUp>>['manifest']) => manifest.unread?.filter((part) => part.name === 'wardrobe_items') ?? [];

beforeAll(async () => { instance = await startRealInstance('unproven-wardrobe-backup'); }, 240_000);
beforeEach(async () => {
  main().exec('DROP TABLE IF EXISTS "wardrobe_items"');
  main().exec('DELETE FROM "characters"');
  makeTable();
  writeInstanceSettingTextSync(SHARED_MOVED, 'true');
  deleteInstanceSettingSync(PROJECTED);
});
afterAll(async () => {
  for (const zip of zips) fs.rmSync(zip, { force: true });
  await instance?.stop();
});

it('names the items of a character without a vault, and does not replace over them', async () => {
  const holder = await withoutVault('Perpetua Finch');
  row(holder, 'Blue Coat');
  row(holder, 'Straw Hat');

  const { zipPath, manifest } = await backUp();

  expect(wardrobePart(manifest)).toEqual([
    { kind: 'rows', name: 'wardrobe_items', count: 2, contents: expect.stringMatching(/2 .*"Blue Coat", "Straw Hat"/) },
  ]);
  expect(manifest.warnings).toContainEqual(expect.stringMatching(/2 wardrobe items.*"Blue Coat", "Straw Hat"/));
  await expect(restore(zipPath, { mode: 'replace' })).rejects.toThrow(IncompleteBackupError);
  expect(titles()).toEqual(['Blue Coat', 'Straw Hat']);
}, 240_000);

it('has nothing to say of items that are proven to be in a vault', async () => {
  const recorded = await character('Perpetua Finch');
  row(recorded, 'Blue Coat');
  writeInstanceSettingTextSync(PROJECTED, JSON.stringify([recorded]));
  const holding = await character('Otto Crane');
  const inVault = row(holding, 'Straw Hat');
  await repos().wardrobe.create({ characterId: holding, title: 'Straw Hat', types: ['top'] } as never, { id: inVault });

  const { manifest } = await backUp();

  expect(wardrobePart(manifest)).toEqual([]);
  expect(manifest.counts.wardrobeItems).toBe(0);
}, 240_000);

it('has nothing to say of an empty table, or of none', async () => {
  expect(wardrobePart((await backUp()).manifest)).toEqual([]);
  main().exec('DROP TABLE "wardrobe_items"');
  expect(wardrobePart((await backUp()).manifest)).toEqual([]);
}, 240_000);

it('takes a table that cannot be read for a gap, not for an empty one', async () => {
  row(await withoutVault('Perpetua Finch'), 'Blue Coat');
  const db = main();
  const prepare = db.prepare.bind(db);
  const spy = jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    if (/FROM "wardrobe_items"/.test(sql)) throw Object.assign(new Error('database disk image is malformed'), { code: 'SQLITE_CORRUPT' });
    return prepare(sql);
  }) as never);
  let manifest: Awaited<ReturnType<typeof backUp>>['manifest'];
  try { ({ manifest } = await backUp()); } finally { spy.mockRestore(); }
  expect(wardrobePart(manifest)).toEqual([{ kind: 'table', name: 'wardrobe_items', contents: expect.stringMatching(/wardrobe items/) }]);
}, 240_000);

it('names an item no restore could write, and one of an archived character', async () => {
  const vaulted = await character('Otto Crane');
  row(vaulted, 'Shapeless Thing', '[]');
  const archived = await character('Perpetua Finch');
  row(archived, 'Blue Coat');
  main().prepare('UPDATE "characters" SET "archivedAt" = ? WHERE "id" = ?').run(NOW, archived);
  expect(wardrobePart((await backUp()).manifest)).toEqual([expect.objectContaining({ count: 2 })]);
}, 240_000);

it('carries the items a restore can put into a vault, and a replace puts them there', async () => {
  const late = await character('Otto Crane');
  const hat = row(late, 'Straw Hat');
  deleteInstanceSettingSync(SHARED_MOVED);
  const scarf = row(null, 'Shared Scarf');

  const { zipPath, manifest } = await backUp();
  expect(wardrobePart(manifest)).toEqual([]);
  expect(manifest.counts.wardrobeItems).toBe(2);

  await restore(zipPath, { mode: 'replace' });
  expect((await repos().wardrobe.findByCharacterId(late)).map((item) => item.id)).toEqual([hat]);
  const { getGeneralMountPointId } = await import('@/lib/instance-settings');
  const { readSharedWardrobe } = await import('@/lib/mount-index/shared-wardrobe');
  expect((await readSharedWardrobe((await getGeneralMountPointId())!, true)).map((item) => item.id)).toEqual([scarf]);
}, 240_000);
