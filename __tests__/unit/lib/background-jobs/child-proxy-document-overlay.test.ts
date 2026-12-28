/**
 * The job child's single-path document reads see the job's own buffered
 * document writes.
 *
 * In the child a `linkDocumentContent` is only buffered. Before the fix only
 * the folder read (`findManyByMountPointsInFolder`) answered through the
 * document overlay, so:
 *   - two edits of one database document in one autonomous turn: the second
 *     read the pre-turn text and its whole-content write dropped the first;
 *   - `pathTaken` called a path the job had just created free.
 *
 * The reads that list a whole store follow the job's deletes (#1106), and
 * nothing else.
 */
jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

import { getRepositories as mockedRealRepositories } from '@/lib/database/repositories';
import { logger } from '@/lib/logger';
import {
  runWithJobScope,
  flushPendingWrites,
  getChildRepositoriesProxy,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy';

const mockedRepoSource = mockedRealRepositories as jest.MockedFunction<typeof mockedRealRepositories>;

const snapshotDoc = {
  id: 'doc-n', fileId: 'file-n', linkId: 'link-n', mountPointId: 'mp-1',
  relativePath: 'notes.md', fileName: 'notes.md', folderId: null, fileType: 'markdown',
  content: 'alpha\nbeta\n', contentSha256: 'a'.repeat(64), plainTextLength: 11,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  lastModified: '2026-01-01T00:00:00.000Z', linkGroupId: null,
};
const snapshotLink = {
  id: 'link-n', fileId: 'file-n', mountPointId: 'mp-1', relativePath: 'notes.md', fileName: 'notes.md',
  folderId: null, fileType: 'markdown', sha256: 'a'.repeat(64), lastModified: '2026-01-01T00:00:00.000Z',
};

function write(content: string, relativePath = 'notes.md', lastModified?: string) {
  return {
    mountPointId: 'mp-1', relativePath, fileName: relativePath, folderId: null, fileType: 'markdown',
    content, contentSha256: 'b'.repeat(64), plainTextLength: content.length, fileSizeBytes: content.length,
    ...(lastModified ? { lastModified } : {}),
  };
}

function useRepos(opts: { existing: boolean }) {
  mockedRepoSource.mockReturnValue({
    docMountDocuments: {
      findByMountPointAndPath: jest.fn(async (_mp: string, rel: string) => (opts.existing && rel.toLowerCase() === 'notes.md' ? snapshotDoc : null)),
      findManyByMountPointsInFolder: jest.fn(async () => []),
    },
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn(async (_mp: string, rel: string) => (opts.existing && rel.toLowerCase() === 'notes.md' ? snapshotLink : null)),
      linkDocumentContent: jest.fn(),
      deleteWithGC: jest.fn(),
    },
  } as never);
}

beforeEach(() => {
  __resetProxyCacheForTesting();
  process.env.QUILLTAP_JOB_CHILD = '1';
});
afterAll(() => { delete process.env.QUILLTAP_JOB_CHILD; });

describe('child proxy — single-path document reads see the job\'s own writes', () => {
  it('a second in-job edit of one database document keeps the first edit', async () => {
    useRepos({ existing: true });
    const writes = await runWithJobScope('job-turn', async () => {
      const repos = getChildRepositoriesProxy();
      const r1 = await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'notes.md');
      await repos.docMountFileLinks.linkDocumentContent(write(r1!.content.replace('alpha', 'ALPHA')) as never);
      const r2 = await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'Notes.md');
      await repos.docMountFileLinks.linkDocumentContent(write(r2!.content.replace('beta', 'BETA')) as never);
      return flushPendingWrites();
    });
    const last = writes.filter((w) => w.method === 'docMountFileLinks.linkDocumentContent').pop()!;
    expect((last.args[0] as { content: string }).content).toBe('ALPHA\nBETA\n');
  });

  it('a document created this job is found by both single-path reads, with the writer\'s mtime', async () => {
    useRepos({ existing: false });
    await runWithJobScope('job-create', async () => {
      const repos = getChildRepositoriesProxy();
      expect(await repos.docMountFileLinks.findByMountPointAndPath('mp-1', 'fresh.md')).toBeNull();
      await repos.docMountFileLinks.linkDocumentContent(write('', 'fresh.md', '2026-12-01T10:00:00.000Z') as never);
      const link = await repos.docMountFileLinks.findByMountPointAndPath('mp-1', 'fresh.md');
      expect(link).not.toBeNull();
      expect(link!.relativePath).toBe('fresh.md');
      const doc = await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'fresh.md');
      expect(doc!.content).toBe('');
      expect(doc!.lastModified).toBe('2026-12-01T10:00:00.000Z');
    });
  });

  it('a link deleted this job reads as gone, and comes back when the job writes the path again', async () => {
    useRepos({ existing: true });
    await runWithJobScope('job-delete', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'notes.md');
      await repos.docMountFileLinks.deleteWithGC('link-n');
      expect(await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'notes.md')).toBeNull();
      expect(await repos.docMountFileLinks.findByMountPointAndPath('mp-1', 'notes.md')).toBeNull();
      await repos.docMountFileLinks.linkDocumentContent(write('again') as never);
      const doc = await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'notes.md');
      expect(doc!.content).toBe('again');
    });
  });

  it('a write made before the job deleted the link does not resurrect it', async () => {
    useRepos({ existing: true });
    await runWithJobScope('job-write-delete', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.docMountFileLinks.linkDocumentContent(write('edited') as never);
      await repos.docMountFileLinks.deleteWithGC('link-n');
      expect(await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'notes.md')).toBeNull();
    });
  });
});

describe('child proxy — the job\'s own writes are found by the store\'s path rule (S8.P1)', () => {
  it('a document the job wrote is not the one whose name differs in an accented letter\'s case', async () => {
    useRepos({ existing: false });
    await runWithJobScope('job-twins', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.docMountFileLinks.linkDocumentContent(write('small', 'Café/menu.md') as never);

      expect(await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'CAFÉ/menu.md')).toBeNull();
      expect(await repos.docMountFileLinks.findByMountPointAndPath('mp-1', 'CAFÉ/menu.md')).toBeNull();
      expect((await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'café/MENU.md'))!.content).toBe('small');
      expect(await repos.docMountDocuments.findManyByMountPointsInFolder(['mp-1'], 'CAFÉ')).toEqual([]);
      expect(await repos.docMountDocuments.findManyByMountPointsInFolder(['mp-1'], 'café')).toHaveLength(1);
    });
  });

  it('two documents that differ only so keep a text each', async () => {
    useRepos({ existing: false });
    await runWithJobScope('job-both-twins', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.docMountFileLinks.linkDocumentContent(write('small', 'Café.md') as never);
      await repos.docMountFileLinks.linkDocumentContent(write('large', 'CAFÉ.md') as never);
      expect((await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'Café.md'))!.content).toBe('small');
      expect((await repos.docMountDocuments.findByMountPointAndPath('mp-1', 'CAFÉ.md'))!.content).toBe('large');
    });
  });
});

describe('child proxy — whole-store reads follow the job\'s deletes (#1106)', () => {
  const other = { ...snapshotLink, id: 'link-o', relativePath: 'other.md' };
  const warnings = () => jest.mocked(logger.warn).mock.calls.filter(([message]) => String(message).includes('read-your-writes'));

  beforeEach(() => {
    jest.mocked(logger.warn).mockClear();
    mockedRepoSource.mockReturnValue({
      docMountDocuments: { findByMountPointId: jest.fn(async () => [snapshotDoc, { ...snapshotDoc, linkId: 'link-o', relativePath: 'other.md' }]) },
      docMountBlobs: { listByMountPoint: jest.fn(async () => [{ id: 'link-o', linkId: 'link-n' }, { id: 'link-n', linkId: 'link-o' }]) },
      docMountFileLinks: {
        findByMountPointId: jest.fn(async () => [snapshotLink, other]),
        linkDocumentContent: jest.fn(),
        deleteWithGC: jest.fn(),
      },
      docMountFiles: { findByMountPointId: jest.fn(async () => [snapshotLink, other]) },
    } as never);
  });

  const listed = async () => {
    const repos = getChildRepositoriesProxy();
    return {
      links: (await repos.docMountFileLinks.findByMountPointId('mp-1')).map((l) => l.id),
      files: (await repos.docMountFiles.findByMountPointId('mp-1')).map((l) => l.id),
      documents: (await repos.docMountDocuments.findByMountPointId('mp-1')).map((d) => d.linkId),
      blobs: (await repos.docMountBlobs.listByMountPoint('mp-1')).map((b) => b.linkId),
    };
  };

  it('drops only the deleted link, by its link id, without a read-after-write warning', async () => {
    await runWithJobScope('job-list', async () => {
      const both = ['link-n', 'link-o'];
      expect(await listed()).toEqual({ links: both, files: both, documents: both, blobs: both });
      await getChildRepositoriesProxy().docMountFileLinks.deleteWithGC('link-n');
      expect(await listed()).toEqual({ links: ['link-o'], files: ['link-o'], documents: ['link-o'], blobs: ['link-o'] });
    });
    expect(warnings()).toEqual([]);
  });

  it('keeps a path written again after the delete, not one written before it', async () => {
    await runWithJobScope('job-rewrite', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.docMountFileLinks.linkDocumentContent(write('before') as never);
      await repos.docMountFileLinks.deleteWithGC('link-n');
      expect((await repos.docMountFileLinks.findByMountPointId('mp-1')).map((l) => l.id)).toEqual(['link-o']);

      await repos.docMountFileLinks.linkDocumentContent(write('after') as never);
      const documents = await repos.docMountDocuments.findByMountPointId('mp-1');
      expect(documents.map((d) => [d.relativePath, d.content])).toEqual([['notes.md', 'after'], ['other.md', snapshotDoc.content]]);
      expect((await repos.docMountFileLinks.findByMountPointId('mp-1')).map((l) => l.relativePath)).toEqual(['notes.md', 'other.md']);
    });
  });

  it('still warns when the job wrote a document, which a listing does not add', async () => {
    await runWithJobScope('job-create-list', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.docMountFileLinks.linkDocumentContent(write('new', 'fresh.md') as never);
      expect(await repos.docMountFileLinks.findByMountPointId('mp-1')).toHaveLength(2);
    });
    expect(warnings()).toHaveLength(1);
  });
});

describe('child proxy — a document the job wrote closed reads as closed in the same job', () => {
  const CLOSING = '---\ncharacter_write: false\n---\nNo dice after midnight.\n';
  const flagsAt = async (relativePath: string) => {
    const link = await getChildRepositoriesProxy().docMountFileLinks.findByMountPointAndPath('mp-1', relativePath);
    return link && { read: link.allowCharacterRead, write: link.allowCharacterWrite, embed: link.allowEmbed };
  };
  const text = (content: string, relativePath: string, closing: object = {}) => ({ ...write(content, relativePath), fileType: 'txt', ...closing });

  it('keeps the flags its writer closed: the copy of a closed file under a name that is not Markdown', async () => {
    useRepos({ existing: false });
    await runWithJobScope('job-closed-copy', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.docMountFileLinks.linkDocumentContent(text(CLOSING, 'rules.txt', { allowCharacterWrite: false }) as never);
      expect(await flagsAt('rules.txt')).toEqual({ read: true, write: false, embed: true });
      // The same text with no word from the writer is a text file like any other.
      await repos.docMountFileLinks.linkDocumentContent(text(CLOSING, 'plain.txt') as never);
      expect(await flagsAt('plain.txt')).toEqual({ read: true, write: true, embed: true });
    });
  });

  it('stays closed over a later write in the job while its text asks for it, and opens when the line is gone', async () => {
    useRepos({ existing: false });
    await runWithJobScope('job-closed-then-saved', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.docMountFileLinks.linkDocumentContent(text(CLOSING, 'rules.txt', { allowCharacterWrite: false }) as never);
      await repos.docMountFileLinks.linkDocumentContent(text(`${CLOSING}Nor before noon.\n`, 'rules.txt') as never);
      expect(await flagsAt('rules.txt')).toEqual({ read: true, write: false, embed: true });
      await repos.docMountFileLinks.linkDocumentContent(text('Dice at any hour.\n', 'rules.txt') as never);
      expect(await flagsAt('rules.txt')).toEqual({ read: true, write: true, embed: true });
    });
  });

  it('stays closed when the entry before the job was closed beyond its path and the new text still asks for it', async () => {
    mockedRepoSource.mockReturnValue({
      docMountFileLinks: {
        findByMountPointAndPath: jest.fn(async () => ({
          ...snapshotLink, relativePath: 'rules.txt', fileName: 'rules.txt', fileType: 'txt',
          allowEmbed: true, allowCharacterRead: false, allowCharacterWrite: true,
        })),
        linkDocumentContent: jest.fn(),
      },
    } as never);
    await runWithJobScope('job-closed-before', async () => {
      const repos = getChildRepositoriesProxy();
      await repos.docMountFileLinks.linkDocumentContent(text('---\ncharacter_read: false\n---\nStill sealed.\n', 'rules.txt') as never);
      expect(await flagsAt('rules.txt')).toEqual({ read: false, write: false, embed: false });
    });
  });
});
