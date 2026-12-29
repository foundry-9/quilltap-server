/**
 * Dressing-instructions cascade and file helpers.
 *
 * The cascade must probe nearest-tier-first (character > group > project >
 * general), stop at the first non-blank `Wardrobe/instructions.md`, treat a
 * blank file as absent, and stay deterministic when a tier has several
 * mounts. The write helper must clear by deleting (tolerating NOT_FOUND) and
 * write trimmed content otherwise.
 */

import { describe, expect, it, beforeEach } from '@jest/globals';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const readVaultTextFileMock = jest.fn<Promise<string | null>, [mountPointId: string, path: string]>();
jest.mock('@/lib/characters/vault/readers', () => ({
  readVaultFile: (...args: [string, string]) => readVaultTextFileMock(...args),
}));

const getGeneralMountPointIdMock = jest.fn<Promise<string | null>, []>();
jest.mock('@/lib/instance-settings', () => ({
  getGeneralMountPointId: () => getGeneralMountPointIdMock(),
}));

const writeDatabaseDocumentMock = jest.fn();
const deleteDatabaseDocumentIfExistsMock = jest.fn();
jest.mock('@/lib/mount-index/database-store', () => {
  class DatabaseStoreError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'DatabaseStoreError';
      this.code = code;
    }
  }
  return {
    DatabaseStoreError,
    readDatabaseDocumentIfExists: (...args: [string, string]) => readVaultTextFileMock(...args),
    writeDatabaseDocument: (...args: unknown[]) => writeDatabaseDocumentMock(...args),
    deleteDatabaseDocumentIfExists: (...args: unknown[]) => deleteDatabaseDocumentIfExistsMock(...args),
  };
});

const ensureFolderPathMock = jest.fn();
jest.mock('@/lib/mount-index/folder-paths', () => ({
  ensureFolderPath: (...args: unknown[]) => ensureFolderPathMock(...args),
}));

const assertFixedPathsFreeMock = jest.fn();
jest.mock('@/lib/mount-index/vault-projection', () => ({
  assertFixedPathsFree: (...args: unknown[]) => assertFixedPathsFreeMock(...args),
}));

import {
  resolveWardrobeInstructions,
  readWardrobeInstructionsFile,
  writeWardrobeInstructionsFile,
} from '@/lib/wardrobe/wardrobe-instructions';
import { DatabaseStoreError } from '@/lib/mount-index/database-store';
import { readError } from '@/__tests__/helpers/sqlite-fault';

const PATH = 'Wardrobe/instructions.md';

/** Configure per-mount file contents; unlisted mounts read as missing. */
function filesByMount(map: Record<string, string | null>) {
  readVaultTextFileMock.mockImplementation(async (mountPointId: string, path: string) => {
    expect(path).toBe(PATH);
    return map[mountPointId] ?? null;
  });
}

beforeEach(() => {
  readVaultTextFileMock.mockReset();
  getGeneralMountPointIdMock.mockReset().mockResolvedValue('m-general');
  writeDatabaseDocumentMock.mockReset().mockResolvedValue({ mtime: 1 });
  deleteDatabaseDocumentIfExistsMock.mockReset().mockResolvedValue(true);
  assertFixedPathsFreeMock.mockReset().mockResolvedValue(undefined);
  ensureFolderPathMock.mockReset().mockResolvedValue('folder-id');
});

describe('resolveWardrobeInstructions', () => {
  it('lets the character tier win and stops probing there', async () => {
    filesByMount({ 'm-char': 'You wear tweed.', 'm-group': 'group text', 'm-general': 'general text' });
    const result = await resolveWardrobeInstructions({
      characterMountPointId: 'm-char',
      groupMountPointIds: ['m-group'],
      projectMountPointIds: ['m-project'],
    });
    expect(result).toEqual({ content: 'You wear tweed.', tier: 'character', mountPointId: 'm-char' });
    expect(readVaultTextFileMock).toHaveBeenCalledTimes(1);
  });

  it('cascades character → group → project → general and continues past blanks', async () => {
    filesByMount({ 'm-char': '   \n', 'm-group': null, 'm-project': '  You dress plainly.  ' });
    const result = await resolveWardrobeInstructions({
      characterMountPointId: 'm-char',
      groupMountPointIds: ['m-group'],
      projectMountPointIds: ['m-project'],
    });
    expect(result).toEqual({ content: 'You dress plainly.', tier: 'project', mountPointId: 'm-project' });
    const probedMounts = readVaultTextFileMock.mock.calls.map((c) => c[0]);
    expect(probedMounts).toEqual(['m-char', 'm-group', 'm-project']);
  });

  it('falls through to the general tier and returns null when nothing is found', async () => {
    filesByMount({ 'm-general': 'General guidance.' });
    const hit = await resolveWardrobeInstructions({
      characterMountPointId: null,
      groupMountPointIds: [],
      projectMountPointIds: [],
    });
    expect(hit).toEqual({ content: 'General guidance.', tier: 'general', mountPointId: 'm-general' });

    filesByMount({});
    const miss = await resolveWardrobeInstructions({
      characterMountPointId: 'm-char',
      groupMountPointIds: ['m-group'],
      projectMountPointIds: [],
    });
    expect(miss).toBeNull();
  });

  it('skips the general tier when the General mount is unprovisioned', async () => {
    getGeneralMountPointIdMock.mockResolvedValue(null);
    filesByMount({ 'm-general': 'should never be read' });
    const result = await resolveWardrobeInstructions({
      characterMountPointId: null,
      groupMountPointIds: [],
      projectMountPointIds: [],
    });
    expect(result).toBeNull();
    expect(readVaultTextFileMock).not.toHaveBeenCalled();
  });

  it('still answers the nearer instructions when General cannot be looked up (S1.P14)', async () => {
    getGeneralMountPointIdMock.mockRejectedValue(readError('instance_settings'));
    filesByMount({ 'm-char': 'You wear tweed.' });
    const result = await resolveWardrobeInstructions({
      characterMountPointId: 'm-char',
      groupMountPointIds: [],
      projectMountPointIds: [],
    });
    expect(result?.tier).toBe('character');
  });

  it('probes multi-mount tiers deduped and in the tier order given — never sorted by id', async () => {
    filesByMount({});
    await resolveWardrobeInstructions({
      characterMountPointId: null,
      groupMountPointIds: ['m-b', 'm-a', 'm-b'],
      projectMountPointIds: ['m-z', 'm-y'],
    });
    const probedMounts = readVaultTextFileMock.mock.calls.map((c) => c[0]);
    expect(probedMounts).toEqual(['m-b', 'm-a', 'm-z', 'm-y', 'm-general']);
  });

  it('the first group in membership order wins a two-group collision (was: the smallest mount id)', async () => {
    filesByMount({ 'm-b': 'First group rules.', 'm-a': 'Second group rules.' });
    const result = await resolveWardrobeInstructions({
      characterMountPointId: null,
      groupMountPointIds: ['m-b', 'm-a'],
      projectMountPointIds: [],
    });
    expect(result).toEqual({ content: 'First group rules.', tier: 'group', mountPointId: 'm-b' });
  });
});

describe('readWardrobeInstructionsFile', () => {
  it('returns trimmed content, and null for blank or missing files', async () => {
    filesByMount({ 'm-1': '  hello  ' });
    await expect(readWardrobeInstructionsFile('m-1')).resolves.toBe('hello');
    filesByMount({ 'm-1': '   ' });
    await expect(readWardrobeInstructionsFile('m-1')).resolves.toBeNull();
    filesByMount({});
    await expect(readWardrobeInstructionsFile('m-1')).resolves.toBeNull();
  });
});

describe('writeWardrobeInstructionsFile', () => {
  it('writes trimmed content after ensuring the Wardrobe folder', async () => {
    await writeWardrobeInstructionsFile('m-1', '  You wear tweed.  ');
    expect(ensureFolderPathMock).toHaveBeenCalledWith('m-1', 'Wardrobe');
    expect(writeDatabaseDocumentMock).toHaveBeenCalledWith('m-1', PATH, 'You wear tweed.');
    expect(deleteDatabaseDocumentIfExistsMock).not.toHaveBeenCalled();
  });

  it('clears by deleting, tolerating a missing file', async () => {
    deleteDatabaseDocumentIfExistsMock.mockResolvedValue(false);
    await expect(writeWardrobeInstructionsFile('m-1', null)).resolves.toBeUndefined();
    await expect(writeWardrobeInstructionsFile('m-1', '   ')).resolves.toBeUndefined();
    expect(deleteDatabaseDocumentIfExistsMock).toHaveBeenCalledTimes(2);
    expect(deleteDatabaseDocumentIfExistsMock).toHaveBeenCalledWith('m-1', PATH);
    expect(writeDatabaseDocumentMock).not.toHaveBeenCalled();
  });

  it('neither writes, clears nor makes a folder when an upload holds the path (#1033)', async () => {
    assertFixedPathsFreeMock.mockRejectedValue(new Error('held by an upload'));
    await expect(writeWardrobeInstructionsFile('m-1', 'You prefer wool.')).rejects.toThrow('held by an upload');
    await expect(writeWardrobeInstructionsFile('m-1', '  ')).rejects.toThrow('held by an upload');
    expect(assertFixedPathsFreeMock).toHaveBeenCalledWith('m-1', [PATH]);
    expect(ensureFolderPathMock).not.toHaveBeenCalled();
    expect(writeDatabaseDocumentMock).not.toHaveBeenCalled();
    expect(deleteDatabaseDocumentIfExistsMock).not.toHaveBeenCalled();
  });

  it('rethrows delete failures', async () => {
    deleteDatabaseDocumentIfExistsMock.mockRejectedValue(new DatabaseStoreError('locked', 'CONFLICT'));
    await expect(writeWardrobeInstructionsFile('m-1', null)).rejects.toThrow('locked');
  });
});
