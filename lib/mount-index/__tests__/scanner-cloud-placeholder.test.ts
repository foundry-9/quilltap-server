/**
 * The scanner must not read a file a cloud-sync provider has evicted: reading
 * it downloads it. A store pointed at an iCloud-synced ~/Documents (23,615 of
 * 24,153 files evicted) faulted them in one at a time and held the startup
 * gate for its full five-minute cap. A skipped file keeps its index entry.
 */

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}));

jest.mock('fs/promises', () => ({
  __esModule: true,
  default: {
    stat: jest.fn(),
    readdir: jest.fn(),
    readFile: jest.fn(),
  },
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/mount-index/converters', () => ({
  convertBufferToPlainText: jest.fn(),
}));

jest.mock('@/lib/files/cloud-placeholder', () => ({
  isEvictedCloudPlaceholder: jest.fn(),
}));

// The store's folder is reachable here; what a scan does when it is not is
// scanner-safety.test.ts.
jest.mock('@/lib/mount-index/base-path-availability', () => ({
  checkBasePathAvailability: jest.fn(async () => ({ available: true })),
  assertBasePathAvailable: jest.fn(async () => undefined),
}));

import fs from 'fs/promises';
import { processMountFile, scanMountPoint } from '@/lib/mount-index/scanner';
import { getRepositories } from '@/lib/repositories/factory';
import { convertBufferToPlainText } from '@/lib/mount-index/converters';
import { isEvictedCloudPlaceholder } from '@/lib/files/cloud-placeholder';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

const mockStat = fs.stat as jest.Mock;
const mockReaddir = fs.readdir as jest.Mock;
const mockReadFile = fs.readFile as jest.Mock;
const mockConvert = convertBufferToPlainText as jest.Mock;
const mockIsEvicted = isEvictedCloudPlaceholder as jest.Mock;
const mockGetRepositories = getRepositories as jest.Mock;

const mountPoint = {
  id: 'mp-docs',
  name: 'Documents',
  basePath: '/Users/me/Documents',
  mountType: 'filesystem',
  includePatterns: [],
  excludePatterns: [],
  enabled: true,
} as unknown as DocMountPoint;

function makeRepos(existing: Array<{ id: string; relativePath: string }> = []) {
  return {
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
      deleteWithGC: jest.fn().mockResolvedValue(undefined),
      linkFilesystemFile: jest.fn(),
      update: jest.fn(),
    },
    docMountFiles: {
      findByMountPointId: jest.fn().mockResolvedValue(existing),
      countByMountPointId: jest.fn().mockResolvedValue({ files: existing.length, bytes: 0, linkChunks: 0 }),
    },
    docMountFolders: {
      readEveryOfMountPoint: jest.fn().mockResolvedValue({ rows: [], skipped: [] }),
    },
    docMountChunks: {
      deleteByLinkId: jest.fn(),
      bulkInsert: jest.fn(),
    },
    docMountPoints: {
      updateScanStatus: jest.fn().mockResolvedValue(undefined),
      updateLastScanned: jest.fn().mockResolvedValue(undefined),
    },
  };
}

function fileEntry(name: string) {
  return { name, isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStat.mockResolvedValue({ size: 4096, blocks: 0, mtime: new Date(0) });
});

describe('processMountFile', () => {
  it('returns in-cloud without hashing or reading an evicted file', async () => {
    mockGetRepositories.mockReturnValue(makeRepos());
    mockIsEvicted.mockReturnValue(true);

    const outcome = await processMountFile(mountPoint, '/Users/me/Documents/notes.md', 'notes.md');

    expect(outcome).toEqual({ status: 'in-cloud' });
    expect(mockReadFile).not.toHaveBeenCalled();
    expect(mockConvert).not.toHaveBeenCalled();
  });

  it('hashes a resident file as before', async () => {
    mockGetRepositories.mockReturnValue(makeRepos());
    mockIsEvicted.mockReturnValue(false);
    mockReadFile.mockResolvedValue(Buffer.from(''));
    mockConvert.mockResolvedValue('');

    const outcome = await processMountFile(mountPoint, '/Users/me/Documents/notes.md', 'notes.md');

    expect(mockReadFile).toHaveBeenCalledWith('/Users/me/Documents/notes.md');
    expect(outcome).toEqual({ status: 'empty' });
  });

  it('does not stat a file type the scanner ignores', async () => {
    mockGetRepositories.mockReturnValue(makeRepos());

    const outcome = await processMountFile(mountPoint, '/Users/me/Documents/song.m4a', 'song.m4a');

    expect(outcome).toEqual({ status: 'unsupported' });
    expect(mockStat).not.toHaveBeenCalled();
  });

  it('leaves an evicted picture unread, entry and all (#1032)', async () => {
    const repos = makeRepos();
    repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue({
      id: 'link-1', source: 'filesystem', sha256: 'a'.repeat(64),
    });
    mockGetRepositories.mockReturnValue(repos);
    mockIsEvicted.mockReturnValue(true);

    const outcome = await processMountFile(mountPoint, '/Users/me/Documents/pier.webp', 'pier.webp');

    expect(outcome).toEqual({ status: 'in-cloud' });
    expect(mockReadFile).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.linkFilesystemFile).not.toHaveBeenCalled();
  });
});

describe('scanMountPoint', () => {
  it('counts evicted files and keeps their existing index entries', async () => {
    const repos = makeRepos([{ id: 'link-1', relativePath: 'notes.md' }]);
    mockGetRepositories.mockReturnValue(repos);
    mockReaddir.mockResolvedValue([fileEntry('notes.md'), fileEntry('plan.txt')]);
    mockIsEvicted.mockReturnValue(true);

    const result = await scanMountPoint(mountPoint);

    expect(result.filesScanned).toBe(2);
    expect(result.filesInCloud).toBe(2);
    expect(result.filesDeleted).toBe(0);
    expect(result.errors).toEqual([]);
    expect(repos.docMountFileLinks.deleteWithGC).not.toHaveBeenCalled();
    expect(mockReadFile).not.toHaveBeenCalled();
  });
});
