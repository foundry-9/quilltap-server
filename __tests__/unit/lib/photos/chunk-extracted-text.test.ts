/**
 * `chunkAndInsertExtractedText` is an indexer like the others: a link's chunks
 * are replaced, and its `chunkCount` set, by `docMountChunks.replaceForLink`
 * in one transaction, behind `withIndexPathLock` for the link's path. It used
 * to delete, insert row by row and then update the count — the interleavable
 * sequence #400 removed — outside the lock.
 */

import { chunkAndInsertExtractedText } from '@/lib/photos/chunk-extracted-text';
import { withIndexPathLock } from '@/lib/mount-index/index-path-lock';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

function makeRepos(log: string[]) {
  return {
    docMountChunks: {
      replaceForLink: jest.fn(async (_linkId: string, _mp: string, chunks: unknown[]) => {
        log.push('replace');
        return chunks.length;
      }),
      deleteByLinkId: jest.fn(),
      bulkInsert: jest.fn(),
    },
    docMountFileLinks: {
      update: jest.fn(async () => { log.push('update'); }),
    },
  };
}

const TEXT = '# A portrait\n\nFriday kept this picture of the sunroom at dusk.';

describe('chunkAndInsertExtractedText', () => {
  it('replaces the link\'s chunks in one call and records the text length', async () => {
    const repos = makeRepos([]);

    const out = await chunkAndInsertExtractedText({
      linkId: 'link-1', mountPointId: 'mp-1', relativePath: 'photos/a.webp', extractedText: TEXT, repos: repos as never,
    });

    expect(out.chunksCreated).toBeGreaterThan(0);
    expect(out.plainTextLength).toBe(TEXT.length);
    const [linkId, mountPointId, chunks] = repos.docMountChunks.replaceForLink.mock.calls[0];
    expect([linkId, mountPointId]).toEqual(['link-1', 'mp-1']);
    expect(chunks).toHaveLength(out.chunksCreated);
    expect(repos.docMountFileLinks.update).toHaveBeenCalledWith('link-1', { plainTextLength: TEXT.length });
    expect(repos.docMountChunks.deleteByLinkId).not.toHaveBeenCalled();
    expect(repos.docMountChunks.bulkInsert).not.toHaveBeenCalled();
  });

  it('retires the chunks of a link whose text is empty', async () => {
    const repos = makeRepos([]);

    const out = await chunkAndInsertExtractedText({
      linkId: 'link-1', mountPointId: 'mp-1', relativePath: 'photos/a.webp', extractedText: '   ', repos: repos as never,
    });

    expect(out).toEqual({ chunksCreated: 0, plainTextLength: 0 });
    expect(repos.docMountChunks.replaceForLink).toHaveBeenCalledWith('link-1', 'mp-1', []);
    expect(repos.docMountFileLinks.update).toHaveBeenCalledWith('link-1', { plainTextLength: 0 });
  });

  it('waits for another indexer of the same file, in any casing', async () => {
    const log: string[] = [];
    const repos = makeRepos(log);
    let release!: () => void;
    const held = withIndexPathLock('mp-1', 'Photos/A.webp', async () => {
      log.push('other:start');
      await new Promise<void>(resolve => { release = resolve; });
      log.push('other:end');
    });

    const mine = chunkAndInsertExtractedText({
      linkId: 'link-1', mountPointId: 'mp-1', relativePath: 'photos/a.webp', extractedText: TEXT, repos: repos as never,
    });
    await new Promise(resolve => setImmediate(resolve));
    expect(log).toEqual(['other:start']);

    release();
    await Promise.all([held, mine]);
    expect(log).toEqual(['other:start', 'other:end', 'replace', 'update']);
  });
});
