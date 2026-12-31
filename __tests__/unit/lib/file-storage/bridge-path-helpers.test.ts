/**
 * Picking a free path for an upload (`resolveUniqueRelativePath`).
 *
 * "Free" means no file is linked there, whatever its content. The check used
 * to ask the blob table alone, so a path held by a text document read as free,
 * and an upload of the same name replaced the document.
 */

import { resolveUniqueRelativePath, sanitizeLeafName } from '@/lib/file-storage/bridge-path-helpers';
import { getRepositories } from '@/lib/repositories/factory';

function withPathsTaken(taken: string[]) {
  const held = new Set(taken.map(p => p.toLowerCase()));
  const repos = {
    docMountFolders: { findByMountPointAndPath: async () => null },
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn(async (_mp: string, p: string) => (held.has(p.toLowerCase()) ? { id: `link:${p}` } : null)),
    },
    // What the old check consulted: a document has no row here.
    docMountBlobs: {
      findByMountPointAndPath: jest.fn(async () => null),
    },
  };
  jest.mocked(getRepositories).mockReturnValue(repos as never);
  return repos;
}

describe('resolveUniqueRelativePath', () => {
  it('returns the wanted path when nothing is there', async () => {
    withPathsTaken([]);
    expect(await resolveUniqueRelativePath('mp', 'chat/notes.md')).toBe('chat/notes.md');
  });

  it('steps past a path a text document holds', async () => {
    const repos = withPathsTaken(['notes.md']);

    expect(await resolveUniqueRelativePath('mp', 'notes.md')).toBe('notes (2).md');
    expect(repos.docMountBlobs.findByMountPointAndPath).not.toHaveBeenCalled();
  });

  it('keeps stepping until a name is free, inside the same folder', async () => {
    withPathsTaken(['chat/pic.webp', 'chat/pic (2).webp']);
    expect(await resolveUniqueRelativePath('mp', 'chat/pic.webp')).toBe('chat/pic (3).webp');
  });

  it('counts a path another write has reserved as taken', async () => {
    withPathsTaken([]);
    const reserved = (candidate: string) => candidate === 'pic.webp';
    expect(await resolveUniqueRelativePath('mp', 'pic.webp', reserved)).toBe('pic (2).webp');
  });
});

describe('sanitizeLeafName', () => {
  it('drops directories and unsafe characters, and never answers empty', () => {
    expect(sanitizeLeafName('../../etc/pass:wd')).toBe('pass_wd');
    expect(sanitizeLeafName('..')).toBe('unnamed');
    expect(sanitizeLeafName('My Notes.md')).toBe('My Notes.md');
  });
});
