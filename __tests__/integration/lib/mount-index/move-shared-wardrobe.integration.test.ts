/**
 * The move of the old shared garments into Quilltap General replaces nothing that is
 * there (refactor 5.1, S2.P2, L052). It avoided name clashes only among the garments of
 * one run, so a garment of the same title in General was written over, and a second
 * start undid what a person had done to the files of the first.
 *
 * The table of the old garments is the one a version before 4.7 had.
 */

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import {
  deleteDatabaseDocument, listDatabaseFiles, moveDatabaseDocument, readDatabaseDocument, writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { readGeneralWardrobe } from '@/lib/mount-index/general-wardrobe';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { getRepositories } from '@/lib/repositories/factory';
import { moveSharedWardrobeToGeneral } from '@/lib/startup/move-shared-wardrobe-to-general';

jest.setTimeout(60_000);

const COAT = '3b1f0a52-5a0e-4c86-9a43-0c5c0c1d2e01';
const HAT = '3b1f0a52-5a0e-4c86-9a43-0c5c0c1d2e02';
const SUIT = '3b1f0a52-5a0e-4c86-9a43-0c5c0c1d2e03';
const THEIR_COAT = '9d2c7b14-7f3d-4a55-8c11-5e6f7a8b9c0d';
const THEIR_SUIT = '9d2c7b14-7f3d-4a55-8c11-5e6f7a8b9c0e';
const FLAG = 'shared_wardrobe_moved_to_general_v1';
const AT = '2025-01-02T00:00:00.000Z';

const garment = (id: string, title: string, body: string, more = '') => `---\nid: ${id}\ntitle: ${title}\ntypes:\n  - top\n${more}---\n\n${body}\n`;

let instance: RealInstance;
let general: string;

beforeEach(async () => {
  instance = await startRealInstance('move-shared-wardrobe', { template: true });
  await ensureBuiltInStores();
  general = (await getGeneralMountPointId())!;
  writeInstanceSettingTextSync(FLAG, 'false');
  getRawDatabase()!.exec(`DROP TABLE IF EXISTS "wardrobe_items"; CREATE TABLE "wardrobe_items" (
    "id" TEXT PRIMARY KEY, "characterId" TEXT, "title" TEXT NOT NULL, "description" TEXT, "types" TEXT NOT NULL DEFAULT '[]',
    "componentItemIds" TEXT, "appropriateness" TEXT, "isDefault" INTEGER DEFAULT 0, "migratedFromClothingRecordId" TEXT,
    "archivedAt" TEXT, "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL)`);
}, 240_000);
afterEach(async () => { jest.restoreAllMocks(); await instance?.stop(); });

function addRow(id: string, title: string, parts: string[] = []): void {
  getRawDatabase()!.prepare(
    `INSERT INTO "wardrobe_items" ("id", "title", "description", "types", "componentItemIds", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, title, 'From the old wardrobe.', '["top"]', JSON.stringify(parts), AT, AT);
}
const rowIds = () => (getRawDatabase()!.prepare(`SELECT "id" FROM "wardrobe_items" ORDER BY "id"`).all() as Array<{ id: string }>).map((r) => r.id);
const files = async () => (await listDatabaseFiles(general, { folder: 'Wardrobe' })).filter((f) => f.kind !== 'folder').map((f) => f.relativePath).sort();
const text = async (path: string) => (await readDatabaseDocument(general, path)).content;
const put = (path: string, content: string) => writeDatabaseDocument(general, path, content);
const ids = async () => (await readGeneralWardrobe(true)).map((i) => i.id).sort();
/** A start whose files are written and whose rows cannot be deleted. */
async function startThatKeepsItsRows(): Promise<void> {
  getRawDatabase()!.exec(`CREATE TRIGGER keep_rows BEFORE DELETE ON "wardrobe_items" BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);
  await expect(moveSharedWardrobeToGeneral()).rejects.toThrow('disk I/O error');
  getRawDatabase()!.exec('DROP TRIGGER keep_rows');
  expect(readInstanceSettingTextSync(FLAG)).not.toBe('true');
}

it('moves the garments into an empty wardrobe, an outfit with its parts', async () => {
  addRow(COAT, 'Coat');
  addRow(HAT, 'Coat');
  addRow(SUIT, 'Suit', [COAT, HAT]);
  expect(await moveSharedWardrobeToGeneral()).toMatchObject({ moved: 3, deleted: 3 });
  expect(await files()).toEqual(['Wardrobe/Coat-1.md', 'Wardrobe/Coat.md', 'Wardrobe/Suit.md']);
  expect((await readGeneralWardrobe()).find((i) => i.id === SUIT)?.componentItemIds).toEqual([COAT, HAT]);
  expect([rowIds(), readInstanceSettingTextSync(FLAG)]).toEqual([[], 'true']);
});

it('a garment of the same title is kept beside the one that arrives', async () => {
  const theirs = garment(THEIR_COAT, 'Coat', 'Mine, of grey wool.');
  await put('Wardrobe/Coat.md', theirs);
  addRow(COAT, 'Coat');
  expect(await moveSharedWardrobeToGeneral()).toMatchObject({ moved: 1, deleted: 1 });
  expect(await text('Wardrobe/Coat.md')).toBe(theirs);
  expect(await ids()).toEqual([COAT, THEIR_COAT].sort());
  expect([rowIds(), readInstanceSettingTextSync(FLAG)]).toEqual([[], 'true']);
});

it('each outfit keeps its own coat when a second one arrives', async () => {
  await put('Wardrobe/Coat.md', garment(THEIR_COAT, 'Coat', 'Mine, of grey wool.'));
  await put('Wardrobe/Best suit.md', garment(THEIR_SUIT, 'Best suit', 'For Sundays.', 'componentItems:\n  - coat\n'));
  addRow(COAT, 'Coat');
  addRow(SUIT, 'Old suit', [COAT]);
  await moveSharedWardrobeToGeneral();
  const parts = Object.fromEntries((await readGeneralWardrobe()).map((i) => [i.id, i.componentItemIds]));
  expect(parts).toEqual({ [THEIR_COAT]: [], [THEIR_SUIT]: [THEIR_COAT], [COAT]: [], [SUIT]: [COAT] });
  expect(await text('Wardrobe/Best suit.md')).toContain('For Sundays.');
});

it('a file, a note and a folder that have the name are left alone', async () => {
  await put('Wardrobe/coat.md', 'A note about coats.');
  await storeMountFile({
    mountPointId: general, relativePath: 'Wardrobe/Coat-1.md', data: Buffer.from([0xff, 0xfe, 0x00, 0xc3]), originalMimeType: 'text/markdown',
    originalFileName: 'Coat-1.md', collisionStrategy: 'overwrite',
  } as never);
  await put('Wardrobe/Coat-2.md/inside.md', 'In a folder with an odd name.');
  addRow(COAT, 'Coat');
  await moveSharedWardrobeToGeneral();
  expect(await files()).toEqual(['Wardrobe/Coat-1.md', 'Wardrobe/Coat-2.md/inside.md', 'Wardrobe/Coat-3.md', 'Wardrobe/coat.md']);
  expect(await text('Wardrobe/coat.md')).toBe('A note about coats.');
});

it.each([['there are some', 'Dress for the weather.'], ['there are none', null]])(
  'a garment named Instructions does not become the dressing instructions (%s)', async (_case, instructions) => {
    if (instructions) await put('Wardrobe/instructions.md', instructions);
    addRow(COAT, 'Instructions');
    await moveSharedWardrobeToGeneral();
    expect(await ids()).toEqual([COAT]);
    if (instructions) expect(await text('Wardrobe/instructions.md')).toBe(instructions);
    else expect(await files()).toEqual(['Wardrobe/Instructions-1.md']);
  });

describe('a second start, after the rows could not be deleted', () => {
  it('makes no copy, and keeps what a person did to the garments meanwhile', async () => {
    addRow(COAT, 'Coat');
    addRow(HAT, 'Hat');
    await startThatKeepsItsRows();
    const edited = garment(COAT, 'Coat', 'Mended at the elbow.');
    await put('Wardrobe/Coat.md', edited);
    await moveDatabaseDocument(general, 'Wardrobe/Hat.md', 'Wardrobe/Formal/Top hat.md');

    expect(await moveSharedWardrobeToGeneral()).toMatchObject({ moved: 2, deleted: 2 });
    expect(await files()).toEqual(['Wardrobe/Coat.md', 'Wardrobe/Formal/Top hat.md']);
    expect(await text('Wardrobe/Coat.md')).toBe(edited);
    expect([rowIds(), readInstanceSettingTextSync(FLAG)]).toEqual([[], 'true']);
  });

  it('makes no copy of a garment that took a suffix', async () => {
    await put('Wardrobe/Coat.md', garment(THEIR_COAT, 'Coat', 'Mine, of grey wool.'));
    addRow(COAT, 'Coat');
    await startThatKeepsItsRows();
    await moveSharedWardrobeToGeneral();
    expect(await files()).toEqual(['Wardrobe/Coat-1.md', 'Wardrobe/Coat.md']);
    expect(rowIds()).toEqual([]);
  });
});

it('moves nothing while what is in Quilltap General cannot be read, and does at the next start', async () => {
  await put('Wardrobe/Coat.md', garment(THEIR_COAT, 'Coat', 'Mine, of grey wool.'));
  addRow(COAT, 'Coat');
  const mend = instance.breakTable('doc_mount_documents');
  try {
    expect(await moveSharedWardrobeToGeneral()).toMatchObject({ moved: 0, deleted: 0, skipped: true });
  } finally {
    mend();
  }
  expect([rowIds(), readInstanceSettingTextSync(FLAG)]).toEqual([[COAT], 'false']);
  expect(await moveSharedWardrobeToGeneral()).toMatchObject({ moved: 1, deleted: 1 });
  expect(await ids()).toEqual([COAT, THEIR_COAT].sort());
});

it('a garment that arrives at the free name while it is written is kept', async () => {
  addRow(COAT, 'Coat');
  const links = getRepositories().docMountFileLinks;
  const real = links.linkDocumentContent.bind(links) as (input: unknown) => Promise<never>;
  let done = false;
  jest.spyOn(links, 'linkDocumentContent').mockImplementation((async (input: unknown) => {
    if (!done) { done = true; await put('Wardrobe/Coat.md', garment(THEIR_COAT, 'Coat', 'Mine, of grey wool.')); }
    return real(input);
  }) as never);
  await moveSharedWardrobeToGeneral();
  expect(await ids()).toEqual([COAT, THEIR_COAT].sort());
});

it('waits while Quilltap General takes no write', async () => {
  addRow(COAT, 'Coat');
  await getRepositories().docMountPoints.update(general, { conversionStatus: 'converting' } as never);
  expect(await moveSharedWardrobeToGeneral()).toMatchObject({ moved: 0, skipped: true });
  expect(rowIds()).toEqual([COAT]);
  await getRepositories().docMountPoints.update(general, { conversionStatus: 'idle' } as never);
  expect(await moveSharedWardrobeToGeneral()).toMatchObject({ moved: 1 });
  await deleteDatabaseDocument(general, 'Wardrobe/Coat.md');
  expect(await moveSharedWardrobeToGeneral()).toMatchObject({ alreadyDone: true });
  expect(await files()).toEqual([]);
});
