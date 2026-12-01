/**
 * @jest-environment node
 *
 * `DocMountFileLinksRepository.searchFilesRanked` — the ordering behind the
 * composer's `#` document menu: an exact file name, then a file-name prefix,
 * then a file-name substring, then a path substring, with the limit applied
 * after the ordering.
 *
 * Runs the real repository against an in-memory SQLite DB (mirrors
 * doc-mount-find-in-folder-containing.integration.test.ts).
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import path from 'path';
import { createHash } from 'crypto';

function loadDriver(): any {
  try {
    return require(path.join(
      __dirname, '..', '..', '..', '..', '..',
      'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers'
    ));
  } catch {
    try {
      return require('better-sqlite3-multiple-ciphers');
    } catch {
      return require(path.join(__dirname, '..', '..', '..', '..', '..', 'node_modules', 'better-sqlite3'));
    }
  }
}
const Database = loadDriver();

import { logger } from '@/lib/logger';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let db: any;
let links: DocMountFileLinksRepository;

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});

  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await new DocMountDocumentsRepository().findByFileId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

async function writeDoc(mountPointId: string, relativePath: string) {
  // Distinct content per path: links to the same bytes share one file row.
  const content = `# ${mountPointId}:${relativePath}`;
  await links.linkDocumentContent({
    mountPointId,
    relativePath,
    fileName: relativePath.slice(relativePath.lastIndexOf('/') + 1),
    folderId: null,
    fileType: 'markdown',
    content,
    contentSha256: sha(content),
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
  } as never);
}

const paths = (rows: Array<{ relativePath: string }>) => rows.map((r) => r.relativePath);

describe('searchFilesRanked', () => {
  it('orders exact name, then name prefix, then name substring, then path substring', async () => {
    await writeDoc('mp-1', 'scenes/01-opening.md');        // path substring only
    await writeDoc('mp-1', 'drafts/old-scen.md');          // name substring
    await writeDoc('mp-1', 'drafts/scenario.md');          // name prefix
    await writeDoc('mp-1', 'deep/folder/scen');            // exact name
    await writeDoc('mp-1', 'unrelated/notes.md');          // no match

    const rows = await links.searchFilesRanked('scen', ['mp-1'], 20);

    expect(paths(rows)).toEqual([
      'deep/folder/scen',
      'drafts/scenario.md',
      'drafts/old-scen.md',
      'scenes/01-opening.md',
    ]);
    expect(rows.map((r) => r.matchRank)).toEqual([0, 1, 2, 3]);
  });

  it('applies the limit after the ordering, so the best match is never cut', async () => {
    // Written weakest first: an insertion-order LIMIT would drop the exact name.
    await writeDoc('mp-1', 'scenes/a.md');
    await writeDoc('mp-1', 'scenes/b.md');
    await writeDoc('mp-1', 'x/my-scen-notes.md');
    await writeDoc('mp-1', 'x/scen');

    const rows = await links.searchFilesRanked('scen', ['mp-1'], 2);

    expect(paths(rows)).toEqual(['x/scen', 'x/my-scen-notes.md']);
  });

  it('breaks a tie by the shorter path, then alphabetically', async () => {
    await writeDoc('mp-1', 'b/scene.md');
    await writeDoc('mp-1', 'a/scene.md');
    await writeDoc('mp-1', 'scene.md');
    await writeDoc('mp-1', 'a/very/deep/scene.md');

    const rows = await links.searchFilesRanked('scene.md', ['mp-1'], 20);

    expect(paths(rows)).toEqual(['scene.md', 'a/scene.md', 'b/scene.md', 'a/very/deep/scene.md']);
  });

  it('matches without regard to case', async () => {
    await writeDoc('mp-1', 'Scenes/Opening.MD');

    expect(paths(await links.searchFilesRanked('opening.md', ['mp-1'], 20))).toEqual(['Scenes/Opening.MD']);
    expect((await links.searchFilesRanked('OPENING.MD', ['mp-1'], 20))[0].matchRank).toBe(0);
  });

  it('treats % and _ in the query as themselves', async () => {
    await writeDoc('mp-1', 'a_b.md');
    await writeDoc('mp-1', 'axb.md');
    await writeDoc('mp-1', '100%.md');

    expect(paths(await links.searchFilesRanked('a_b', ['mp-1'], 20))).toEqual(['a_b.md']);
    expect(paths(await links.searchFilesRanked('%', ['mp-1'], 20))).toEqual(['100%.md']);
  });

  it('searches only the stores it is given', async () => {
    await writeDoc('mp-1', 'scene.md');
    await writeDoc('mp-2', 'scene-two.md');

    expect(paths(await links.searchFilesRanked('scene', ['mp-2'], 20))).toEqual(['scene-two.md']);
    expect(await links.searchFilesRanked('scene', [], 20)).toEqual([]);
    expect(await links.searchFilesRanked('', ['mp-1'], 20)).toEqual([]);
  });

  it('carries the link id and the file id', async () => {
    await writeDoc('mp-1', 'scene.md');

    const [row] = await links.searchFilesRanked('scene', ['mp-1'], 20);

    expect(row.id).toEqual(expect.any(String));
    expect(row.fileId).toEqual(expect.any(String));
    expect(row.id).not.toBe(row.fileId);
    expect(row.mountPointId).toBe('mp-1');
    expect(row.fileName).toBe('scene.md');
  });
});
