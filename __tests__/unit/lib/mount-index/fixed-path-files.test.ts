/**
 * The files Quilltap reads and writes at a fixed path, against real SQLite,
 * when an upload that is not a document sits at one of those paths (#1033).
 *
 * The readers see documents only, so such an upload looked like an absent
 * file: a save replaced it and a clear deleted it, without a word. Now a save
 * or a clear is refused and names the file, with nothing written, and the
 * writers that lay down a whole record rename the upload aside first.
 */

import path from 'path';
import { createHash, randomUUID } from 'crypto';

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});
jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));
// The chunking pass and the embedding queue are not run.
jest.mock('@/lib/mount-index/post-write-reindex', () => ({
  reindexAfterDatabaseWrite: jest.fn(async () => undefined),
}));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({ getGeneralMountPointId: jest.fn() }));

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { setAsideUpload } from '@/lib/mount-index/vault-projection';
import { ensureGeneralStateFile, writeGeneralState } from '@/lib/mount-index/general-state';
import { writeWardrobeInstructionsFile } from '@/lib/wardrobe/wardrobe-instructions';
import { DEPICTION_GUIDELINES_FILENAME, writeStoreFile } from '@/lib/image-gen/aesthetic';
import { applyDocumentStoreWriteOverlay, writeCharacterVaultManagedFields } from '@/lib/characters/vault/write';
import {
  ensureCharacterMetadataFile,
  ensureCharacterPropertiesFile,
  scaffoldCharacterMount,
} from '@/lib/characters/vault/scaffold';
import {
  applyProjectStoreWriteOverlay,
  writeProjectStoreManagedFields,
} from '@/lib/projects/project-store/overlay';
import type { Character, CharacterRow } from '@/lib/schemas/character.types';
import type { Project } from '@/lib/schemas/project.types';

// Latin-1 "café\n": not valid UTF-8, so the ingest keeps it whole as a blob.
const LATIN1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
const STORE = randomUUID();
const CHARACTER = { id: randomUUID(), name: 'Ottoline Marsh', characterDocumentMountPointId: STORE } as unknown as CharacterRow;
const PROJECT = { id: randomUUID(), name: 'The Lamp Survey', officialMountPointId: STORE } as unknown as Project;

let db: any;
let links: DocMountFileLinksRepository;
let documents: DocMountDocumentsRepository;
let blobs: DocMountBlobsRepository;

/** Put an upload that is not a document at a path; returns its link id. */
async function upload(relativePath: string, data: Buffer = LATIN1): Promise<string> {
  const { link } = await links.linkBlobContent({
    mountPointId: STORE,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    originalFileName: path.posix.basename(relativePath),
    originalMimeType: 'text/plain',
    storedMimeType: 'text/plain',
    sha256: createHash('sha256').update(data).digest('hex'),
    data,
    fileType: 'blob',
  } as never);
  return link.id;
}

async function expectUploadAt(relativePath: string, linkId: string, data: Buffer = LATIN1) {
  const link = await links.findByMountPointAndPath(STORE, relativePath);
  expect(link?.id).toBe(linkId);
  expect((await blobs.readDataByFileId(link!.fileId))!.equals(data)).toBe(true);
  expect(await documents.findByMountPointAndPath(STORE, relativePath)).toBeNull();
}

const textAt = async (relativePath: string) =>
  (await documents.findByMountPointAndPath(STORE, relativePath))?.content ?? null;

const refusalOf = (relativePath: string) => ({
  name: 'FixedPathOccupiedError',
  relativePath,
  message: expect.stringContaining(`"${relativePath}"`),
});

beforeEach(async () => {
  jest.clearAllMocks();
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    jest.spyOn(logger, level).mockImplementation(() => {});
  }
  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  const files = new DocMountFilesRepository();
  const folders = new DocMountFoldersRepository();
  documents = new DocMountDocumentsRepository();
  blobs = new DocMountBlobsRepository();
  const chunks = new DocMountChunksRepository();
  // First access mints each table.
  await files.findBySha256('seed');
  await folders.findByMountPointId('seed');
  await documents.findByFileId('seed');
  await chunks.findByLinkId('seed');
  await blobs.findByFileId('seed');
  await links.findByMountPointId('seed');

  jest.mocked(getGeneralMountPointId).mockResolvedValue(STORE);
  jest.mocked(getGeneralMountPointId).mockResolvedValue(STORE);
  jest.mocked(getRepositories).mockReturnValue({
    docMountPoints: {
      findById: jest.fn(async (id: string) =>
        id === STORE ? { id, name: 'Vault', mountType: 'database', storeType: 'character', enabled: true, conversionStatus: 'idle' } : null),
      refreshStats: jest.fn(async () => undefined),
    },
    docMountFileLinks: links,
    docMountFiles: files,
    docMountFolders: folders,
    docMountDocuments: documents,
    docMountBlobs: blobs,
    docMountChunks: chunks,
    projects: { findByIdRaw: jest.fn(async () => PROJECT) },
    characters: { findHoldersOfStores: jest.fn(async () => [{ id: CHARACTER.id, name: CHARACTER.name, mountPointId: STORE, archivedAt: null }]) },
  } as never);
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('a save or a clear is refused, and the upload is unchanged', () => {
  it.each([['text', 'You prefer wool.'], ['a blank', '  '], ['null', null]])(
    'dressing instructions: %s', async (_what, content) => {
      const linkId = await upload('Wardrobe/instructions.md');
      await expect(writeWardrobeInstructionsFile(STORE, content)).rejects.toMatchObject(refusalOf('Wardrobe/instructions.md'));
      await expectUploadAt('Wardrobe/instructions.md', linkId);
    },
  );

  it.each([['text', 'Always in profile.'], ['a blank', '']])('depiction guidelines: %s', async (_what, content) => {
    const linkId = await upload(DEPICTION_GUIDELINES_FILENAME);
    await expect(writeStoreFile(STORE, DEPICTION_GUIDELINES_FILENAME, content)).rejects.toMatchObject(refusalOf(DEPICTION_GUIDELINES_FILENAME));
    await expectUploadAt(DEPICTION_GUIDELINES_FILENAME, linkId);
  });

  it('General state', async () => {
    const linkId = await upload('state.json');
    await expect(writeGeneralState({ lamps: 3 })).rejects.toMatchObject(refusalOf('state.json'));
    await expectUploadAt('state.json', linkId);
  });

  it('a character patch, and none of its other files are written', async () => {
    await writeDatabaseDocument(STORE, 'identity.md', 'A surveyor.');
    const linkId = await upload('personality.md');
    await expect(
      applyDocumentStoreWriteOverlay(CHARACTER.id, { identity: 'A cartographer.', personality: 'Dry.' }, CHARACTER),
    ).rejects.toMatchObject(refusalOf('personality.md'));
    await expectUploadAt('personality.md', linkId);
    expect(await textAt('identity.md')).toBe('A surveyor.');
  });

  it('a character patch over the second file of the physical description', async () => {
    const linkId = await upload('physical-prompts.json');
    await expect(
      applyDocumentStoreWriteOverlay(CHARACTER.id, { physicalDescription: null }, CHARACTER),
    ).rejects.toMatchObject(refusalOf('physical-prompts.json'));
    await expectUploadAt('physical-prompts.json', linkId);
    expect(await textAt('physical-description.md')).toBeNull();
  });

  it.each([
    ['description.md', { state: { lamps: 3 }, description: 'New.' }],
    ['state.json', { description: 'New.', state: { lamps: 3 } }],
    ['properties.json', { description: 'New.', color: '#112233' }],
  ])('a project patch touching %s, and none of its other files are written', async (held, patch) => {
    const linkId = await upload(held);
    await expect(applyProjectStoreWriteOverlay(PROJECT.id, patch as Partial<Project>)).rejects.toMatchObject(refusalOf(held));
    await expectUploadAt(held, linkId);
    for (const other of ['description.md', 'instructions.md', 'state.json', 'properties.json']) {
      expect(await textAt(other)).toBeNull();
    }
  });
});

describe('a save elsewhere, or over a document, is not refused', () => {
  it('writes and clears a file that is a document or absent', async () => {
    await upload('personality.md');
    await writeWardrobeInstructionsFile(STORE, null);
    await writeWardrobeInstructionsFile(STORE, 'You prefer wool.');
    await writeWardrobeInstructionsFile(STORE, 'You prefer linen.');
    expect(await textAt('Wardrobe/instructions.md')).toBe('You prefer linen.');
    await writeWardrobeInstructionsFile(STORE, '');
    expect(await links.findByMountPointAndPath(STORE, 'Wardrobe/instructions.md')).toBeNull();
    await applyDocumentStoreWriteOverlay(CHARACTER.id, { identity: 'A cartographer.' }, CHARACTER);
    expect(await textAt('identity.md')).toBe('A cartographer.');
  });
});

describe('seeding counts an upload as present', () => {
  it('metadata.json and General state.json are left alone', async () => {
    const sheet = await upload('metadata.json');
    const state = await upload('state.json');
    expect(await ensureCharacterMetadataFile(STORE)).toBe(false);
    expect(await ensureGeneralStateFile()).toBe(false);
    await expectUploadAt('metadata.json', sheet);
    await expectUploadAt('state.json', state);
  });

  it('a scaffold keeps an upload at an ordinary file and moves one off properties.json', async () => {
    const identity = await upload('identity.md');
    const properties = await upload('properties.json');
    await scaffoldCharacterMount(STORE);
    await expectUploadAt('identity.md', identity);
    await expectUploadAt('properties-1.json', properties);
    expect(await textAt('properties.json')).not.toBeNull();
  });
});

describe('a record that cannot do without the file renames the upload aside', () => {
  it('seeds properties.json beside the renamed upload', async () => {
    const linkId = await upload('properties.json');
    expect(await ensureCharacterPropertiesFile(STORE)).toBe(true);
    await expectUploadAt('properties-1.json', linkId);
    expect(JSON.parse((await textAt('properties.json'))!)).toMatchObject({ aliases: [] });
    expect(await ensureCharacterPropertiesFile(STORE)).toBe(false);
  });

  it('takes the next name when the first is held too, by a document or an upload', async () => {
    await writeDatabaseDocument(STORE, 'properties-1.json', '{"mine":true}');
    const linkId = await upload('properties.json');
    expect(await setAsideUpload(STORE, 'properties.json')).toBe('properties-2.json');
    await expectUploadAt('properties-2.json', linkId);
    expect(await textAt('properties-1.json')).toBe('{"mine":true}');
  });

  it('moves nothing when the path holds a document or nothing', async () => {
    await writeDatabaseDocument(STORE, 'properties.json', '{}');
    expect(await setAsideUpload(STORE, 'properties.json')).toBeNull();
    expect(await setAsideUpload(STORE, 'state.json')).toBeNull();
    expect(await textAt('properties.json')).toBe('{}');
  });

  it('a whole-character projection', async () => {
    const linkId = await upload('personality.md');
    const character = {
      ...CHARACTER, personality: 'Dry.', aliases: [], systemPrompts: [], scenarios: [],
    } as unknown as Character;
    await writeCharacterVaultManagedFields(STORE, { character });
    await expectUploadAt('personality-1.md', linkId);
    expect(await textAt('personality.md')).toBe('Dry.');
  });

  it('a whole-project projection', async () => {
    const linkId = await upload('state.json');
    await writeProjectStoreManagedFields(STORE, { ...PROJECT, state: { lamps: 3 } } as Project);
    await expectUploadAt('state-1.json', linkId);
    expect(JSON.parse((await textAt('state.json'))!)).toEqual({ lamps: 3 });
  });
});
