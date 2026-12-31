/**
 * Two wardrobe items sharing a title in one folder keep their own files.
 * The scan reads `Coat-1.md` before `Coat.md`, so a projection that handed
 * out names in record order traded the two files on every write; a failure
 * between the two writes then left both files holding one item and lost the
 * other. Real readCharacterVaultWardrobe + updateInMount +
 * projectArrayIntoVaultFolder over an in-memory store.
 */
import { describe, expect, it, beforeEach } from '@jest/globals';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => makeLogger()) });
  return { logger: makeLogger() };
});

const store = new Map<string, string>();
let failOnWrite = 0;
let writeCount = 0;

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    docMountDocuments: {
      findManyByMountPointsInFolder: async () =>
        Array.from(store.entries()).map(([relativePath, content]) => ({ id: `doc-${relativePath}`, relativePath, content })),
    },
  }),
}));
jest.mock('@/lib/mount-index/database-store', () => ({
  guardDocumentWrites: async () => undefined,
  writeDatabaseDocument: async (_m: string, p: string, c: string) => {
    writeCount++;
    if (failOnWrite && writeCount === failOnWrite) throw new Error('simulated failure on write ' + writeCount);
    store.set(p, c);
    return { mtime: 1 };
  },
  deleteDatabaseDocument: async (_m: string, p: string) => store.delete(p),
  DatabaseStoreError: class extends Error { code = ''; },
}));
jest.mock('@/lib/mount-index/folder-paths', () => ({ ensureFolderPath: jest.fn(async () => 'folder-id') }));
jest.mock('@/lib/wardrobe/pool', () => ({ loadWearablePool: jest.fn() }));

import { readCharacterVaultWardrobe } from '@/lib/wardrobe/vault-readers';
import { updateInMount } from '@/lib/wardrobe/vault-writes';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const mount = { mountPointId: 'm-1', scope: 'character' as const, characterId: 'char-1' };

function coat(id: string, body: string): string {
  return ['---', `id: ${id}`, 'title: Coat', 'types:', '  - top', 'createdAt: 2026-06-15T00:00:00.000Z', 'updatedAt: 2026-06-15T00:00:00.000Z', '---', '', body].join('\n');
}
const idAt = (p: string) => /id: (\S+)/.exec(store.get(p) ?? '')?.[1];

beforeEach(() => {
  store.clear(); writeCount = 0; failOnWrite = 0;
  store.set('Wardrobe/Coat.md', coat(A, 'Item A, a wool coat.'));
  store.set('Wardrobe/Coat-1.md', coat(B, 'Item B, a rain coat.'));
});

describe('same-title wardrobe items', () => {
  it('keeps each item at its own file across a write', async () => {
    const before = (await readCharacterVaultWardrobe('m-1', 'char-1'))!.items.map((i) => i.id);
    expect(before).toEqual([B, A]);
    await updateInMount(mount, B, { description: 'patched' } as any);
    expect(idAt('Wardrobe/Coat.md')).toBe(A);
    expect(idAt('Wardrobe/Coat-1.md')).toBe(B);
  });

  it('loses no item when the second file write fails', async () => {
    failOnWrite = 2;
    await expect(updateInMount(mount, B, { description: 'patched' } as any)).rejects.toThrow('simulated');
    const ids = (await readCharacterVaultWardrobe('m-1', 'char-1'))!.items.map((i) => i.id);
    expect(ids.sort()).toEqual([A, B]);
  });
});
