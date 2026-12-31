/**
 * The character cutover and the wardrobe of a vault-authoritative character.
 *
 * Under the 4.4/4.5 overlay, a character with `readPropertiesFromDocumentStore`
 * on read its garments from its vault's `Wardrobe/` folder, so a garment file
 * could be made or edited there by hand without a `wardrobe_items` row ever
 * changing. The cutover's wardrobe projection sweeps every item file it is not
 * given; projecting only the rows deleted the vault-only garments and wrote the
 * stale rows over the vault's edits. The vault's items now win by id, and the
 * rows the vault lacks are added.
 *
 * Real here: processOneCharacter, projectVaultWardrobe, readCharacterVaultWardrobe
 * and projectArrayIntoVaultFolder. The document store is an in-memory map; the
 * legacy rows, ensureCharacterVault and the managed-field writer are stubbed.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';

/** relativePath -> content, for the one mount point in play. */
const store = new Map<string, string>();
const deleted: string[] = [];
const legacyRows: any[] = [];

jest.mock('../../../../../migrations/lib/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../../../lib/logger', () => {
  const make = (): any => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: () => make() });
  return { logger: make() };
});
jest.mock('../../../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: () => true,
  getSQLiteDatabase: () => ({}),
  sqliteTableExists: () => true,
  getSQLiteTableColumns: () => [],
}));
jest.mock('../../../../../lib/paths', () => ({
  // This test file itself: any path that exists, so the vault listing reads the links.
  getMountIndexDatabasePath: () => __filename,
  getLLMLogsDatabasePath: () => __filename,
  getBackupsDir: () => __dirname,
}));
jest.mock('../../../../../lib/mount-index/character-vault', () => ({
  ...(jest.requireActual('../../../../../lib/mount-index/character-vault') as object),
  ensureCharacterVault: jest.fn(),
}));
jest.mock('../../../../../migrations/lib/legacy-wardrobe-rows', () => ({
  readLegacyWardrobeRows: () => legacyRows,
}));
jest.mock('../../../../../lib/characters/vault/write', () => ({ writeCharacterVaultManagedFields: jest.fn() }));
jest.mock('../../../../../lib/mount-index/folder-paths', () => ({ ensureFolderPath: jest.fn(async () => 'folder-id') }));

const REQUIRED = [
  'properties.json',
  'identity.md',
  'description.md',
  'manifesto.md',
  'personality.md',
  'example-dialogues.md',
];

jest.mock('../../../../../lib/repositories/factory', () => ({
  getRepositories: () => ({
    docMountPoints: { findById: async (id: string) => ({ id }) },
    docMountFolders: { findByMountPointAndPath: async () => null },
    docMountFileLinks: {
      findByMountPointAndPath: async (_mountPointId: string, p: string) => (store.has(p) ? { relativePath: p } : null),
      findByMountPointId: async () => [
        ...REQUIRED.map((p) => ({ relativePath: p, fileId: p })),
        ...[...store.keys()].map((p) => ({ relativePath: p, fileId: p })),
      ],
    },
    docMountDocuments: {
      findByFileId: async () => null,
      findManyByMountPointsInFolder: async (_mountPointIds: string[], folder: string, ext: string) =>
        [...store.entries()]
          .filter(([p]) => p.startsWith(`${folder}/`) && p.endsWith(ext))
          .map(([relativePath, content]) => ({ id: `doc-${relativePath}`, mountPointId: 'mp-1', relativePath, content })),
    },
  }),
}));
jest.mock('../../../../../lib/mount-index/database-store', () => ({
  guardDocumentWrites: async () => undefined,
  writeDatabaseDocument: async (_mountPointId: string, p: string, c: string) => {
    store.set(p, c);
    return { mtime: 1 };
  },
  readDatabaseDocumentIfExists: async (_mountPointId: string, p: string) =>
    REQUIRED.includes(p) ? 'kept' : store.get(p) ?? null,
  deleteDatabaseDocument: async (_mountPointId: string, p: string) => {
    deleted.push(p);
    store.delete(p);
  },
  DatabaseStoreError: class extends Error {
    code = 'NOT_FOUND';
  },
}));

const COAT_ID = '11111111-1111-4111-8111-111111111111';
const SCARF_ID = '22222222-2222-4222-8222-222222222222';
const BOOTS_ID = '33333333-3333-4333-8333-333333333333';

function row(id: string, title: string, description: string, types: string[]) {
  return {
    id,
    characterId: 'char-1',
    title,
    description,
    types,
    componentItemIds: [],
    appropriateness: null,
    isDefault: false,
    replace: false,
    migratedFromClothingRecordId: null,
    archivedAt: null,
    folder: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function garmentFile(id: string, title: string, type: string, body: string): string {
  return `---\nid: ${id}\ntitle: ${title}\ntypes:\n  - ${type}\n---\n${body}\n`;
}

describe('cutover-characters-to-vault: the wardrobe of a vault-authoritative character', () => {
  let mod: typeof import('@/migrations/scripts/cutover-characters-to-vault');

  beforeEach(async () => {
    store.clear();
    deleted.length = 0;
    legacyRows.length = 0;
    // A garment the row also holds, edited in the vault since.
    store.set('Wardrobe/Coat.md', garmentFile(COAT_ID, 'Coat', 'top', 'A green coat, edited in the vault.'));
    // A garment made by hand in the vault, with no row.
    store.set('Wardrobe/Silk Scarf.md', garmentFile(SCARF_ID, 'Silk Scarf', 'accessories', 'A silk scarf.'));
    // The stale row for the coat, and a row the vault never got.
    legacyRows.push(row(COAT_ID, 'Coat', 'A grey coat (stale row).', ['top']));
    legacyRows.push(row(BOOTS_ID, 'Riding Boots', 'Brown riding boots.', ['footwear']));
    mod = await import('@/migrations/scripts/cutover-characters-to-vault');
  });

  async function cutOver() {
    return mod.processOneCharacter({
      id: 'char-1',
      name: 'Wardrobe Tester',
      characterDocumentMountPointId: 'mp-1',
      readPropertiesFromDocumentStore: 1,
    } as any);
  }

  it('keeps a garment file that exists only in the vault', async () => {
    const outcome = await cutOver();

    expect(outcome.flag).toBe(1);
    expect(outcome.blockedReason).toBeUndefined();
    expect(deleted).not.toContain('Wardrobe/Silk Scarf.md');
    expect(store.get('Wardrobe/Silk Scarf.md')).toContain('A silk scarf.');
  });

  it('does not write a stale row over a garment edited in the vault', async () => {
    await cutOver();

    const coat = store.get('Wardrobe/Coat.md');
    expect(coat).toContain('edited in the vault');
    expect(coat).not.toContain('stale row');
  });

  it('still projects a row whose garment the vault lacks', async () => {
    await cutOver();

    const boots = store.get('Wardrobe/Riding Boots.md');
    expect(boots).toBeDefined();
    expect(boots).toContain(BOOTS_ID);
    expect(boots).toContain('Brown riding boots.');
  });
});
