/**
 * @jest-environment node
 *
 * Regression tests for the SHA-256 image deduplication flow in lib/images.ts.
 *
 * The hash itself comes from `sha256OfBuffer` (`lib/utils/sha256`); this file
 * covers the *dedup decision* that consumes the hash inside createFile(). From
 * refactor 4.17 Phase 8 part 2 the decision reads the content lookup over the
 * mount index (`findStoredFilesBySha256`, #659) and no `files` row is written:
 *
 *   - the same bytes already stored with meta (anywhere) → that stored file is
 *     returned (no new write), and gains the new subjects
 *   - the same bytes stored only without meta (a document, a store-browser
 *     upload: never a `files` row before) → a fresh file is stored
 *   - no stored copy → a fresh file is stored, its meta and subjects beside
 *     its link
 *
 * Exercised through uploadImage(), the image dialog's upload entry.
 *
 * getRepositories, writeUserUploadToMountStore and the tag helpers are
 * globally mocked in jest.setup.ts; we configure them per test via
 * jest.mocked() rather than redefining them.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// --- sharp: dimension probing is incidental here; return fixed metadata. ----
const mockMetadata = jest.fn(async () => ({ width: 64, height: 64 }));
const mockSharp = jest.fn(() => ({ metadata: mockMetadata }));
(mockSharp as any).default = mockSharp;
jest.mock('sharp', () => mockSharp);

// --- webp conversion: pass through unchanged so the test buffer's hash is stable.
jest.mock('@/lib/files/webp-conversion', () => ({
  convertToWebP: jest.fn(async (buffer: Buffer, mimeType: string, filename: string) => ({
    wasConverted: false,
    buffer,
    mimeType,
    filename,
  })),
}));

import { uploadImage } from '@/lib/images';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { getRepositories } from '@/lib/repositories/factory';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';

const USER = '22222222-2222-4222-8222-222222222222';
const CHAT = '33333333-3333-4333-8333-333333333333';

type Link = { id: string; mountPointId: string; relativePath: string; fileName: string; originalFileName: string; sha256: string; fileSizeBytes: number; createdAt: string; updatedAt: string };

function link(id: string, sha256: string, mountPointId = 'some-store'): Link {
  return {
    id,
    mountPointId,
    relativePath: `images/${id}.webp`,
    fileName: `${id}.webp`,
    originalFileName: `${id}.webp`,
    sha256,
    fileSizeBytes: 1234,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

let links: Link[] = [];
let withMeta = new Set<string>();
const filesCreate = jest.fn();
const addSubjects = jest.fn(async (_linkId: string, _subjectIds: readonly string[]) => 1);

function installRepos() {
  jest.mocked(getRepositories).mockReturnValue({
    files: { create: filesCreate, findBySha256: jest.fn(), update: jest.fn(), delete: jest.fn() },
    docMountFileLinks: {
      findBySha256: jest.fn(async (sha: string) => links.filter((l) => l.sha256 === sha)),
      findByIdsWithContent: jest.fn(async (ids: string[]) => links.filter((l) => ids.includes(l.id))),
    },
    docMountLinkMeta: {
      findByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.filter((id) => withMeta.has(id)).map((id) => [id, { linkId: id, category: 'IMAGE', source: 'UPLOADED', width: 64, height: 64, tags: [] }]))),
      addSubjects,
    },
  } as never);
}

const bytes = (text: string) => Buffer.from(text);
const fileOf = (buffer: Buffer, name = 'pic.png') => new File([new Uint8Array(buffer)], name, { type: 'image/png' });

beforeEach(() => {
  jest.clearAllMocks();
  links = [];
  withMeta = new Set();
  installRepos();
  jest.mocked(writeUserUploadToMountStore).mockImplementation(async (input: any) => {
    const written = link('fresh-link', sha256OfBuffer(input.content), 'mock-uploads-mount');
    links.push(written);
    withMeta.add('fresh-link');
    return {
      storageKey: 'mount-blob:mock-uploads-mount:blob',
      mountPointId: 'mock-uploads-mount',
      blobId: 'blob',
      linkId: 'fresh-link',
      relativePath: written.relativePath,
      storedMimeType: 'image/webp',
      sizeBytes: input.content.length,
      sha256: written.sha256,
    } as never;
  });
});

describe('image upload dedup (lib/images.ts createFile)', () => {
  it('returns the stored file when identical bytes are already stored with meta, writing nothing', async () => {
    const buffer = bytes('identical bytes');
    links.push(link('existing-link', sha256OfBuffer(buffer)));
    withMeta.add('existing-link');

    const result = await uploadImage(fileOf(buffer), USER);

    expect(result.id).toBe('existing-link');
    expect(result.filepath).toBe('/api/v1/files/existing-link');
    expect(writeUserUploadToMountStore).not.toHaveBeenCalled();
    expect(filesCreate).not.toHaveBeenCalled();
  });

  it('files the reused stored file for the new subjects', async () => {
    const buffer = bytes('linked bytes');
    links.push(link('existing-link', sha256OfBuffer(buffer)));
    withMeta.add('existing-link');

    await uploadImage(fileOf(buffer), USER, [CHAT]);

    expect(addSubjects).toHaveBeenCalledWith('existing-link', [CHAT]);
  });

  it('stores a fresh file when the same bytes are held only by a link with no meta (never a row before)', async () => {
    const buffer = bytes('document bytes');
    links.push(link('document-link', sha256OfBuffer(buffer)));

    const result = await uploadImage(fileOf(buffer), USER);

    expect(result.id).toBe('fresh-link');
    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(1);
    expect(addSubjects).not.toHaveBeenCalled();
  });

  it('stores a fresh file when no copy is stored, with no files row', async () => {
    const result = await uploadImage(fileOf(bytes('brand new')), USER);

    expect(result.id).toBe('fresh-link');
    expect(result.width).toBe(64);
    expect(filesCreate).not.toHaveBeenCalled();
  });

  it('keys dedup on content: different bytes probe a different hash', async () => {
    const stored = bytes('stored bytes');
    links.push(link('existing-link', sha256OfBuffer(stored)));
    withMeta.add('existing-link');

    const result = await uploadImage(fileOf(bytes('other bytes')), USER);

    expect(result.id).toBe('fresh-link');
  });
});

describe('link meta beside the link (refactor 4.17 Phases 7 and 8)', () => {
  it('a fresh file passes the bridge its meta, and its subjects', async () => {
    await uploadImage(fileOf(bytes('meta bytes')), USER, [CHAT]);

    const input = jest.mocked(writeUserUploadToMountStore).mock.calls[0][0] as { meta?: Record<string, unknown>; subjects?: string[]; subfolder?: string };
    expect(input.subfolder).toBe('images');
    expect(input.meta).toEqual(expect.objectContaining({ category: 'IMAGE', source: 'UPLOADED', width: 64, height: 64 }));
    expect(input.subjects).toEqual([CHAT]);
  });
});
