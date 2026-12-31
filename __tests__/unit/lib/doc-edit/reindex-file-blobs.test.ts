/**
 * Unit tests for reindexSingleFile's blob-extractedText branch.
 *
 * When a database-backed document store holds a pdf/docx file, its bytes live
 * in doc_mount_blobs (not doc_mount_documents) and its plain-text representation
 * lives in doc_mount_blobs.extractedText. reindexSingleFile must chunk that
 * extracted text — but, crucially, it must NOT re-create the file row via
 * linkFilesystemFile. That helper keys a file row by (sha256, source) and forks
 * a fresh, content-less row when none matches, repointing the link to it and
 * severing the document from its doc_mount_documents / doc_mount_blobs content
 * (the "lists but won't open" orphan). For database-backed stores the file row +
 * link already exist (written by the content writer), so reindex only refreshes
 * chunk metadata on the existing link in place.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn().mockReturnValue({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
  createLogger: jest.fn().mockReturnValue({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('@/lib/mount-index/chunker', () => {
  const chunkDocument = jest.fn().mockReturnValue([
    { chunkIndex: 0, content: 'Hello chunk', tokenCount: 2, headingContext: null },
  ]);
  return {
    chunkDocument,
    // As the real one: a diagram file's source keeps no chunks.
    chunkStoreFile: (path: string, text: string) => (/\.(svg|mmd|dot)$/.test(path) ? [] : chunkDocument(text)),
  };
});

jest.mock('@/lib/repositories/factory');
const getRepositoriesMock = jest.requireMock('@/lib/repositories/factory')
  .getRepositories as jest.Mock;

import { reindexSingleFile } from '@/lib/doc-edit/reindex-file';

const MOUNT_ID = 'mount-xyz';
const EXISTING_LINK_ID = 'link-existing';

interface Repos {
  docMountPoints: { findById: jest.Mock };
  docMountDocuments: { findByMountPointAndPath: jest.Mock };
  docMountBlobs: { findByMountPointAndPath: jest.Mock };
  docMountFiles: {
    findByMountPointAndPath: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
  docMountFileLinks: {
    findByMountPointAndPath: jest.Mock;
    linkFilesystemFile: jest.Mock;
    update: jest.Mock;
  };
  docMountChunks: {
    replaceForLink: jest.Mock;
  };
}

function createRepos(): Repos {
  return {
    docMountPoints: {
      findById: jest.fn().mockResolvedValue({
        id: MOUNT_ID,
        mountType: 'database',
      }),
    },
    docMountDocuments: {
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
    },
    docMountBlobs: {
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
    },
    docMountFiles: {
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
    },
    docMountFileLinks: {
      // The content writer (linkDocumentContent / linkBlobContent) always creates
      // the link before reindex runs, so the link lookup resolves by default.
      findByMountPointAndPath: jest.fn().mockResolvedValue({
        id: EXISTING_LINK_ID,
        fileId: 'file-existing',
        mountPointId: MOUNT_ID,
      }),
      linkFilesystemFile: jest.fn().mockImplementation(async (input) => ({
        id: 'link-mock',
        fileId: 'file-mock',
        ...input,
      })),
      update: jest.fn().mockResolvedValue(undefined),
    },
    docMountChunks: {
      replaceForLink: jest.fn().mockResolvedValue(undefined),
    },
  };
}

describe('reindexSingleFile (blob extractedText branch)', () => {
  let repos: Repos;

  beforeEach(() => {
    jest.clearAllMocks();
    repos = createRepos();
    getRepositoriesMock.mockReturnValue(repos);
  });

  it('chunks extractedText from doc_mount_blobs and refreshes the existing link in place', async () => {
    const blob = {
      id: 'blob-1',
      mountPointId: MOUNT_ID,
      relativePath: 'docs/report.pdf',
      sizeBytes: 54321,
      sha256: 'b'.repeat(64),
      extractedText: 'Extracted body text from the PDF',
      extractedTextSha256: 'c'.repeat(64),
      extractionStatus: 'converted',
      updatedAt: '2026-04-18T00:00:00.000Z',
      lastModified: '2026-04-19T00:00:00.000Z',
    };
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue(blob);

    await reindexSingleFile(MOUNT_ID, 'docs/report.pdf', '');

    // Regression guard: reindex must NOT re-create the file row for a
    // database-backed store — that is what orphaned the document from its
    // content row ("lists but won't open").
    expect(repos.docMountFileLinks.linkFilesystemFile).not.toHaveBeenCalled();

    // Chunk metadata is refreshed on the existing link in place.
    expect(repos.docMountFileLinks.update).toHaveBeenCalledWith(
      EXISTING_LINK_ID,
      expect.objectContaining({
        conversionStatus: 'converted',
        plainTextLength: blob.extractedText.length,
        chunkCount: 1,
        // The link's own time, which an editor may be holding.
        lastModified: blob.lastModified,
      })
    );

    // Chunks were written for the extracted text, keyed by the existing link
    // id, replacing the old ones in one call.
    expect(repos.docMountChunks.replaceForLink).toHaveBeenCalledWith(
      EXISTING_LINK_ID,
      MOUNT_ID,
      [expect.objectContaining({ content: 'Hello chunk' })],
    );
  });

  // #953: a kept `.svg` is a blob whose link text is its album record.
  it('chunks the album record of a kept SVG', async () => {
    const record = '---\ntags: [harbor]\n---\nA chart of the harbor, kept by Rosalind.';
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue({
      id: 'blob-svg', mountPointId: MOUNT_ID, relativePath: 'photos/chart.svg',
      extractedText: record, extractionStatus: 'converted',
      updatedAt: '2026-04-18T00:00:00.000Z', lastModified: '2026-04-19T00:00:00.000Z',
    });

    await reindexSingleFile(MOUNT_ID, 'photos/chart.svg', '');

    expect(jest.requireMock('@/lib/mount-index/chunker').chunkDocument).toHaveBeenCalledWith(record);
    expect(repos.docMountChunks.replaceForLink).toHaveBeenCalledWith(
      EXISTING_LINK_ID, MOUNT_ID, [expect.objectContaining({ content: 'Hello chunk' })],
    );
    expect(repos.docMountFileLinks.update).toHaveBeenCalledWith(
      EXISTING_LINK_ID, expect.objectContaining({ chunkCount: 1, lastModified: '2026-04-19T00:00:00.000Z' }),
    );
  });

  it('keeps no chunks of a diagram\'s own source, in a document or an uploaded blob', async () => {
    repos.docMountDocuments.findByMountPointAndPath.mockResolvedValueOnce({
      content: '<svg xmlns="http://www.w3.org/2000/svg"/>', lastModified: '2026-04-18T00:00:00.000Z',
    });
    await reindexSingleFile(MOUNT_ID, 'art/logo.svg', '');

    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue({
      id: 'blob-mmd', extractedText: 'flowchart TD\n  A --> B', extractionStatus: 'converted',
      updatedAt: '2026-04-18T00:00:00.000Z', lastModified: '2026-04-18T00:00:00.000Z',
    });
    await reindexSingleFile(MOUNT_ID, 'art/kettle.mmd', '');

    expect(repos.docMountChunks.replaceForLink.mock.calls).toEqual([
      [EXISTING_LINK_ID, MOUNT_ID, []],
      [EXISTING_LINK_ID, MOUNT_ID, []],
    ]);
  });

  it('skips reindex when blob has no extractedText', async () => {
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue({
      id: 'blob-2',
      mountPointId: MOUNT_ID,
      relativePath: 'binaries/mystery.bin',
      sizeBytes: 100,
      sha256: 'd'.repeat(64),
      extractedText: null,
      extractionStatus: 'none',
      updatedAt: '2026-04-18T00:00:00.000Z',
    });

    await reindexSingleFile(MOUNT_ID, 'binaries/mystery.bin', '');

    expect(repos.docMountFileLinks.linkFilesystemFile).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.update).not.toHaveBeenCalled();
    // No chunks are written for it; any it had are retired.
    for (const [, , chunks] of repos.docMountChunks.replaceForLink.mock.calls) {
      expect(chunks).toEqual([]);
    }
  });

  it('retires the chunks of a PDF that has lost its extracted text', async () => {
    // New bytes, and the text taken from the old ones is gone. The chunks
    // built from that text used to stay in the index, answering searches.
    repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue({
      id: EXISTING_LINK_ID, fileId: 'file-existing', mountPointId: MOUNT_ID, chunkCount: 4,
    });
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue({
      id: 'blob-3',
      mountPointId: MOUNT_ID,
      relativePath: 'docs/report.pdf',
      sizeBytes: 100,
      sha256: 'd'.repeat(64),
      extractedText: null,
      extractionStatus: 'none',
      updatedAt: '2026-04-18T00:00:00.000Z',
    });

    await reindexSingleFile(MOUNT_ID, 'docs/report.pdf', '');

    // Dropped, and the link's count zeroed with them, in one call.
    expect(repos.docMountChunks.replaceForLink).toHaveBeenCalledWith(EXISTING_LINK_ID, MOUNT_ID, []);
    expect(repos.docMountChunks.replaceForLink).toHaveBeenCalledTimes(1);
  });

  it('retires the chunks of a file on disk that has been emptied', async () => {
    const os = jest.requireActual('os') as typeof import('os');
    const fsp = jest.requireActual('fs/promises') as typeof import('fs/promises');
    const nodePath = jest.requireActual('path') as typeof import('path');
    const dir = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'qt-reindex-'));
    try {
      const abs = nodePath.join(dir, 'draft.md');
      await fsp.writeFile(abs, '   \n');
      repos.docMountPoints.findById.mockResolvedValue({ id: MOUNT_ID, mountType: 'filesystem', basePath: dir });
      repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue({
        id: EXISTING_LINK_ID, fileId: 'file-existing', mountPointId: MOUNT_ID, chunkCount: 2,
      });

      await reindexSingleFile(MOUNT_ID, 'draft.md', abs);

      // The scanner's pass: the chunks go first, then the new bytes are
      // recorded, so the next scan sees the file as unchanged.
      expect(repos.docMountChunks.replaceForLink).toHaveBeenCalledWith(EXISTING_LINK_ID, MOUNT_ID, [], { forDiskFile: expect.any(String) });
      expect(repos.docMountFileLinks.linkFilesystemFile).toHaveBeenCalledWith(
        expect.objectContaining({ relativePath: 'draft.md', plainTextLength: 0, chunkCount: 0 }),
      );
      expect(repos.docMountChunks.replaceForLink.mock.invocationCallOrder[0])
        .toBeLessThan(repos.docMountFileLinks.linkFilesystemFile.mock.invocationCallOrder[0]);
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('skips reindex (and never forks a file row) when the link is missing', async () => {
    // No link yet — reindex must bail rather than fabricate a content-less
    // file row, which is exactly the orphan this branch guards against.
    repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue(null);
    repos.docMountDocuments.findByMountPointAndPath.mockResolvedValue({
      id: 'doc-9',
      mountPointId: MOUNT_ID,
      relativePath: 'orphan.md',
      content: 'content with no link',
      contentSha256: 'a'.repeat(64),
      lastModified: '2026-04-18T00:00:00.000Z',
    });

    await reindexSingleFile(MOUNT_ID, 'orphan.md', '');

    expect(repos.docMountFileLinks.linkFilesystemFile).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.update).not.toHaveBeenCalled();
    expect(repos.docMountChunks.replaceForLink).not.toHaveBeenCalled();
  });

  it('prefers doc_mount_documents over blob when both exist', async () => {
    repos.docMountDocuments.findByMountPointAndPath.mockResolvedValue({
      id: 'doc-1',
      mountPointId: MOUNT_ID,
      relativePath: 'notes.md',
      content: 'native text content',
      contentSha256: 'e'.repeat(64),
      lastModified: '2026-04-18T00:00:00.000Z',
    });
    // A stray blob at the same path: reindex should never consult it.
    repos.docMountBlobs.findByMountPointAndPath.mockResolvedValue({
      id: 'blob-ghost',
      sha256: 'f'.repeat(64),
      sizeBytes: 999,
      extractedText: 'should not be used',
      extractionStatus: 'converted',
      updatedAt: '2026-04-18T00:00:00.000Z',
    });

    await reindexSingleFile(MOUNT_ID, 'notes.md', '');

    expect(repos.docMountBlobs.findByMountPointAndPath).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.linkFilesystemFile).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.update).toHaveBeenCalledWith(
      EXISTING_LINK_ID,
      expect.objectContaining({
        plainTextLength: 'native text content'.length,
        chunkCount: 1,
      })
    );
  });
});
