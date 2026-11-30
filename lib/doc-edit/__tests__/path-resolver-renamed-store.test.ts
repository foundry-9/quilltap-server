/**
 * A renamed store still answers to the name it used to carry: an address
 * written before the rename (`qtap://Novel Drafts/…` in a chat, a
 * `mount_point` a character remembers) resolves to the same store. The
 * fallback opens nothing a current name would not:
 *
 *  - the holder of a name always wins it;
 *  - access is decided as it always was, by the stores the caller may reach;
 *  - a peer's vault is as read-only under an old name as under the new one;
 *  - a hidden vault's old name gives nothing away.
 *
 * Runs the real path resolver with only the repositories and
 * `getGeneralMountPointId` mocked, mirroring `path-resolver.mountpool.test.ts`.
 */

import { resolveDocEditPath, getAccessibleMountPoints, PathResolutionError } from '../path-resolver';
import { assertWriteDoesNotTargetPeerVault } from '@/lib/tools/handlers/doc-edit/shared';
import { parseQtapUri, qtapUriToResolverInput } from '../qtap-uri';
import type { TieredMountPool } from '@/lib/mount-index/tiered-mount-pool';

import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';

jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: jest.fn(),
}));

jest.mock('@/lib/mount-index/database-store', () => ({
  listDatabaseFiles: jest.fn(),
  readDatabaseDocument: jest.fn(),
  writeDatabaseDocument: jest.fn(),
  DatabaseStoreError: class DatabaseStoreError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  },
}));

const db = { enabled: true, mountType: 'database', basePath: '' } as const;

/** Renamed from "Novel Drafts". */
const NOVEL = { ...db, id: 'mp-novel', name: 'Novel', formerNames: ['Novel Drafts'], storeType: 'documents' };
const LORE = { ...db, id: 'mp-lore', name: 'Lore', formerNames: [], storeType: 'documents' };
/** Out of this chat's reach; renamed from "Ledger". */
const ACCOUNTS = { ...db, id: 'mp-accounts', name: 'Accounts', formerNames: ['Ledger'], storeType: 'documents' };
/** A peer's vault, renamed with its character from "Tester". */
const PEER_VAULT = {
  ...db,
  id: 'mp-peer-vault',
  name: 'Testy Character Vault',
  formerNames: ['Tester Character Vault'],
  storeType: 'character',
};

let stores: Array<typeof NOVEL>;

function mockWorld() {
  jest.mocked(getGeneralMountPointId).mockResolvedValue(null);
  jest.mocked(getRepositories).mockReturnValue({
    docMountPoints: {
      findById: jest.fn().mockImplementation(async (id: string) => stores.find((s) => s.id === id) ?? null),
      findEnabled: jest.fn().mockImplementation(async () => stores),
      findAll: jest.fn().mockImplementation(async () => stores),
    },
    characters: {
      findById: jest.fn().mockImplementation(async (id: string) =>
        id === 'peer' ? { id: 'peer', name: 'Testy', characterDocumentMountPointId: PEER_VAULT.id } : null),
    },
  } as never);
}

function pool(ids: string[]): TieredMountPool {
  return {
    characterMountPointId: null,
    participantMountPointIds: [],
    groupMountPointIds: [],
    projectMountPointIds: ids,
    globalMountPointId: null,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  stores = [NOVEL, LORE, ACCOUNTS, PEER_VAULT];
  mockWorld();
});

describe('a store reached by a name it used to carry', () => {
  const reach = { mountPool: pool([NOVEL.id, LORE.id]) };

  it('resolves to the renamed store, and reports its current name', async () => {
    const resolved = await resolveDocEditPath('document_store', 'ch1.md', { ...reach, mountPoint: 'Novel Drafts' });
    expect(resolved).toMatchObject({ mountPointId: NOVEL.id, mountPointName: 'Novel', relativePath: 'ch1.md' });
  });

  it('keeps a qtap:// address written before the rename working', async () => {
    const target = qtapUriToResolverInput(parseQtapUri('qtap://Novel%20Drafts/scenes/01-opening.md'));
    const resolved = await resolveDocEditPath(target.scope, target.path, { ...reach, mountPoint: target.mount_point });
    expect(resolved).toMatchObject({ mountPointId: NOVEL.id, relativePath: 'scenes/01-opening.md' });
  });

  it('still resolves the current name and the id', async () => {
    for (const ref of ['novel', NOVEL.id]) {
      const resolved = await resolveDocEditPath('document_store', 'ch1.md', { ...reach, mountPoint: ref });
      expect(resolved.mountPointId).toBe(NOVEL.id);
    }
  });

  it('gives the name to the store that holds it now', async () => {
    // Another store takes "Novel Drafts"; the repository strips it from NOVEL.
    const taker = { ...db, id: 'mp-taker', name: 'Novel Drafts', formerNames: [], storeType: 'documents' };
    stores = [{ ...NOVEL, formerNames: [] }, LORE, taker];
    const resolved = await resolveDocEditPath('document_store', 'ch1.md', {
      mountPool: pool([NOVEL.id, LORE.id, taker.id]),
      mountPoint: 'Novel Drafts',
    });
    expect(resolved.mountPointId).toBe(taker.id);
  });

  it('lists a former name with each reachable store, for the tools that match by reference', async () => {
    const listed = await getAccessibleMountPoints({ mountPool: pool([NOVEL.id, LORE.id]) });
    expect(listed.map((mp) => [mp.name, mp.formerNames])).toEqual([
      ['Novel', ['Novel Drafts']],
      ['Lore', []],
    ]);
  });
});

describe('a former name opens nothing a current name would not', () => {
  it('refuses a store outside the caller\'s reach, saying which wall it is', async () => {
    await expect(
      resolveDocEditPath('document_store', 'q3.md', { mountPool: pool([NOVEL.id]), mountPoint: 'Ledger' }),
    ).rejects.toMatchObject({ code: 'ACCESS_DENIED', message: expect.stringContaining('"Accounts"') });
  });

  it('does not admit that a hidden vault exists, under its old name or its new one', async () => {
    for (const ref of ['Tester Character Vault', 'Testy Character Vault']) {
      const attempt = resolveDocEditPath('document_store', 'metadata.json', { mountPool: pool([NOVEL.id]), mountPoint: ref });
      await expect(attempt).rejects.toBeInstanceOf(PathResolutionError);
      await expect(attempt).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  });

  it('keeps a peer\'s vault read-only under the name it used to carry', async () => {
    for (const ref of ['Tester Character Vault', 'testy character vault', PEER_VAULT.id]) {
      await expect(assertWriteDoesNotTargetPeerVault(ref, ['peer'])).rejects.toMatchObject({
        code: 'ACCESS_DENIED',
        message: expect.stringContaining("Testy's vault is read-only"),
      });
    }
    await expect(assertWriteDoesNotTargetPeerVault('Novel Drafts', ['peer'])).resolves.toBeUndefined();
  });
});
