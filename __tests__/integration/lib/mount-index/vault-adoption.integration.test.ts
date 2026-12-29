/**
 * Which old vault an unlinked character is given back, on a real instance: a
 * populated one in the database, and never one that lives in a folder, since a
 * vault is read only from the database (L343).
 */

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { CHARACTER_VAULT_KEYSTONES } from '@/lib/characters/vault/layout';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { stopMountWatchers } from '@/lib/mount-index/watcher';
import { getRepositories } from '@/lib/repositories/factory';

let instance: RealInstance;
let root: string;
const repos = () => getRepositories();

/** A character whose link to its vault was lost, and the vault. */
async function unlinked(name: string): Promise<{ id: string; vault: string }> {
  const character = await repos().characters.create({ name } as any);
  await repos().characters.update(character.id, { characterDocumentMountPointId: null } as any);
  return { id: character.id, vault: character.characterDocumentMountPointId! };
}

beforeAll(async () => {
  instance = await startRealInstance('vault-adoption', { template: true });
  root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'vault-adoption-')));
}, 240_000);

afterAll(async () => {
  stopMountWatchers();
  await instance?.stop();
  await fsp.rm(root, { recursive: true, force: true });
});

it('leaves an old vault in a folder where it is, and makes one that opens', async () => {
  const { id, vault } = await unlinked('Ottoline');
  // It belongs to no one now, so it may go, and these patterns keep properties.json on its list.
  await repos().docMountPoints.update(vault, { includePatterns: [] });
  await deconvertStoreToFilesystem(vault, path.join(root, 'ottoline'));
  const listed = (await repos().docMountFileLinks.findByMountPointId(vault)).map((link) => link.relativePath);
  expect(listed).toEqual(expect.arrayContaining([...CHARACTER_VAULT_KEYSTONES]));

  const result = await ensureCharacterVault({ id, name: 'Ottoline', characterDocumentMountPointId: null });

  expect(result.mountPointId).not.toBe(vault);
  expect(result.created).toBe(true);
  expect((await repos().docMountPoints.findById(result.mountPointId))?.mountType).toBe('database');
  expect((await repos().characters.findById(id))?.name).toBe('Ottoline');
  expect(await repos().docMountPoints.findById(vault)).toMatchObject({ mountType: 'filesystem', name: 'Ottoline Character Vault' });
});

it('gives back a populated vault that is in the database', async () => {
  const { id, vault } = await unlinked('Peregrine');

  const result = await ensureCharacterVault({ id, name: 'Peregrine', characterDocumentMountPointId: null });

  expect(result).toMatchObject({ mountPointId: vault, created: false, adopted: true });
  expect((await repos().characters.findById(id))?.name).toBe('Peregrine');
});
