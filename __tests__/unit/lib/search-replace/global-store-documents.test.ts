/**
 * The sweep over documents in the Scriptorium's stores: which class a file
 * is, which files are left to the class that owns them, and that every write
 * goes through the document core under the file's own mtime.
 */

import { classifyStoreDocument, storeDocumentsHandler } from '@/lib/search-replace/global/store-documents';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';
import { getRepositories } from '@/lib/repositories/factory';
import { readDocument, writeDocument, DocumentConflictError } from '@/lib/documents/core';
import { resolveOperatorDocPathInStore } from '@/lib/documents/operator-doc-actions';
import { resolveSearchableStores } from '@/lib/mount-index/searchable-stores';
import { classifyMountOrThrow } from '@/lib/mount-index/reach';
import { linkedAlbumFolder } from '@/lib/photos/album-places';
import { safeQuery } from '@/lib/database/repositories/safe-query';
import { sqliteError } from '../../../helpers/sqlite-fault';
import type { ReplaceTargetId } from '@/lib/search-replace/targets';
import { slowRowsInEachTest } from '../../../helpers/slow-rows';

jest.mock('@/lib/logger', () => {
  const make = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => make()),
  });
  return { logger: make() };
});
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/lib/documents/core', () => {
  class MockDocumentConflictError extends Error {}
  return { readDocument: jest.fn(), writeDocument: jest.fn(), DocumentConflictError: MockDocumentConflictError };
});
jest.mock('@/lib/documents/operator-doc-actions', () => ({ resolveOperatorDocPathInStore: jest.fn() }));
jest.mock('@/lib/mount-index/searchable-stores', () => ({ resolveSearchableStores: jest.fn() }));
jest.mock('@/lib/mount-index/reach', () => ({ classifyMountOrThrow: jest.fn() }));
jest.mock('@/lib/photos/album-places', () => ({ linkedAlbumFolder: jest.fn(async () => null) }));
// Folder names only: the modules that own them drag in the whole feature.
jest.mock('@/lib/post-office/mailbox', () => ({ MAIL_FOLDER: 'Mail' }));
jest.mock('@/lib/file-storage/conversation-summary-vault-bridge', () => ({ SUMMARIES_FOLDER: 'Conversation Summaries' }));
jest.mock('@/lib/mount-index/character-vault', () => ({ CHARACTER_WARDROBE_FOLDER: 'Wardrobe' }));
jest.mock('@/lib/mount-index/scenarios-common', () => ({ SCENARIOS_FOLDER: 'Scenarios' }));
jest.mock('@/lib/themes/drafts/location', () => ({ THEME_DRAFTS_FOLDER: 'Themes' }));

const run = { matcher: createTextMatcher('Old Town', 'New Town'), userId: 'user-1', stopRequested: () => false };
const wanted = (...ids: ReplaceTargetId[]) => new Set<ReplaceTargetId>(ids);
const noReport = jest.fn();

describe('classifyStoreDocument', () => {
  it('calls every text file in an unowned store a plain document', () => {
    expect(classifyStoreDocument(null, 'Mail/letter.md')).toBe('documents');
    expect(classifyStoreDocument(null, 'Atlas/Old Town.md')).toBe('documents');
    expect(classifyStoreDocument(null, 'properties.json')).toBe('documents');
  });

  it('sorts the item folders of an owned store into their classes', () => {
    expect(classifyStoreDocument('general', 'Atlas/Old Town.md')).toBe('atlas');
    expect(classifyStoreDocument('project', 'wardrobe/Coats/Red Coat.md')).toBe('wardrobe');
    expect(classifyStoreDocument('group', 'Inventory/lamp.json')).toBe('inventory');
    expect(classifyStoreDocument('character', 'Disguises/The Stranger.md')).toBe('disguises');
    expect(classifyStoreDocument('character', 'Mail/2026-01-01 letter.md')).toBe('mail');
    expect(classifyStoreDocument('general', 'Scenarios/The Docks.md')).toBe('scenarios');
    expect(classifyStoreDocument('character', 'Knowledge/History.md')).toBe('documents');
  });

  it('leaves a character\'s managed files to the Characters class', () => {
    expect(classifyStoreDocument('character', 'identity.md')).toBeNull();
    expect(classifyStoreDocument('character', 'Properties.json')).toBeNull();
    expect(classifyStoreDocument('character', 'Prompts/Default.md')).toBeNull();
    expect(classifyStoreDocument('character', 'Scenarios/Market day.md')).toBeNull();
    // A note the operator keeps at the vault's root is nobody's field.
    expect(classifyStoreDocument('character', 'notes.md')).toBe('documents');
  });

  it('leaves mirrors to their sources', () => {
    expect(classifyStoreDocument('character', 'Conversation Summaries/A night.md')).toBeNull();
    expect(classifyStoreDocument('character', 'Commonplace/Self.md')).toBeNull();
  });

  it('leaves a project\'s or group\'s overlay files to their own class', () => {
    expect(classifyStoreDocument('project', 'instructions.md')).toBeNull();
    expect(classifyStoreDocument('group', 'description.md')).toBeNull();
    expect(classifyStoreDocument('project', 'state.json')).toBeNull();
    expect(classifyStoreDocument('project', 'Notes/instructions.md')).toBe('documents');
    expect(classifyStoreDocument('character', 'instructions.md')).toBe('documents');
  });

  it('never touches tool definitions, theme drafts, kept pictures or General\'s state', () => {
    expect(classifyStoreDocument('general', 'Tools/roll.tool.json')).toBeNull();
    expect(classifyStoreDocument('general', 'Themes/draft-1/theme.json')).toBeNull();
    expect(classifyStoreDocument('character', 'photos/portrait.md')).toBeNull();
    expect(classifyStoreDocument('general', 'state.json')).toBeNull();
  });

  it('leaves the folder a linked album is really in alone, in an owned store only (#1156)', () => {
    expect(classifyStoreDocument('project', 'pictures/notes.md', 'pictures')).toBeNull();
    expect(classifyStoreDocument('project', 'Pictures/prints/label.txt', 'pictures')).toBeNull();
    expect(classifyStoreDocument('project', 'media/pictures/notes.md', 'media/pictures')).toBeNull();
    // Beside the folder, not in it; and a store with no linked album.
    expect(classifyStoreDocument('project', 'pictures.md', 'pictures')).toBe('documents');
    expect(classifyStoreDocument('project', 'pictures-old/notes.md', 'pictures')).toBe('documents');
    expect(classifyStoreDocument('project', 'pictures/notes.md')).toBe('documents');
    // An item folder that is the album as well keeps its records' class.
    expect(classifyStoreDocument('project', 'Atlas/Harbor.md', 'Atlas')).toBe('atlas');
    // A store of the operator's own has no album: `photos/` is not skipped there either.
    expect(classifyStoreDocument(null, 'pictures/notes.md', 'pictures')).toBe('documents');
  });
});

describe('storeDocumentsHandler', () => {
  const dbStore = { id: 'db-1', name: 'Field Notes', mountType: 'database', enabled: true, conversionStatus: 'idle' };
  const fsStore = { id: 'fs-1', name: 'Obsidian', mountType: 'filesystem', enabled: true, conversionStatus: 'idle' };
  let repos: { docMountDocuments: Record<string, jest.Mock>; docMountFileLinks: Record<string, jest.Mock> };

  beforeEach(() => {
    jest.clearAllMocks();
    repos = {
      docMountDocuments: { findByMountPointId: jest.fn(async () => []) },
      docMountFileLinks: { findByMountPointId: jest.fn(async () => []) },
    };
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    jest.mocked(resolveSearchableStores).mockResolvedValue({ stores: [dbStore, fsStore], enabledCount: 2, excludedCount: 0 } as never);
    jest.mocked(classifyMountOrThrow).mockImplementation(async (id: string) =>
      (id === 'db-1' ? { scope: 'general', ownerId: null, ownerName: 'Quilltap General', archived: false } : null) as never,
    );
    jest.mocked(resolveOperatorDocPathInStore).mockImplementation(async (mountPointId: string, filePath: string) =>
      ({ mountPointId, relativePath: filePath }) as never,
    );
  });

  it('counts each class from one walk, reading a folder store through the core', async () => {
    repos.docMountDocuments.findByMountPointId.mockResolvedValue([
      { relativePath: 'Atlas/Old Town.md', fileType: 'markdown', content: '---\nname: Old Town\n---\nOld Town.\n' },
      { relativePath: 'Lore/River.md', fileType: 'markdown', content: 'The river skirts Old Town.' },
      { relativePath: 'Tools/roll.tool.json', fileType: 'json', content: '{"title":"Old Town roll"}' },
      { relativePath: 'scan.pdf', fileType: 'pdf', content: 'Old Town' },
    ]);
    repos.docMountFileLinks.findByMountPointId.mockResolvedValue([
      { relativePath: 'Daily/Monday.md', fileType: 'markdown' },
      { relativePath: 'image.png', fileType: 'blob' },
    ]);
    jest.mocked(readDocument).mockResolvedValue({ content: 'Walked to Old Town.', mtime: 5, size: 19, source: 'document' });

    const previews = await storeDocumentsHandler.scan(run, wanted('documents', 'atlas'));

    expect(previews.map((p) => [p.id, p.records, p.occurrences])).toEqual([
      ['documents', 2, 2],
      ['atlas', 1, 2],
    ]);
    expect(resolveOperatorDocPathInStore).toHaveBeenCalledTimes(1);
    expect(resolveOperatorDocPathInStore).toHaveBeenCalledWith('fs-1', 'Daily/Monday.md');
    expect(previews[0].samples.map((s) => s.location)).toEqual(['Lore/River.md in Field Notes', 'Daily/Monday.md in Obsidian']);
    expect(writeDocument).not.toHaveBeenCalled();
  });

  it('skips what is in a linked album of an owned store kept in a folder, and asks no other store (#1156)', async () => {
    jest.mocked(classifyMountOrThrow).mockImplementation(async (id: string) =>
      (id === 'fs-1' ? { scope: 'project', ownerId: 'p-1', ownerName: 'Harbor', archived: false } : null) as never);
    jest.mocked(linkedAlbumFolder).mockImplementation(async (store) => (store?.id === 'fs-1' ? 'pictures' : null));
    repos.docMountFileLinks.findByMountPointId.mockResolvedValue([
      { relativePath: 'pictures/captions.md', fileType: 'markdown' },
      { relativePath: 'Daily/Monday.md', fileType: 'markdown' },
    ]);
    jest.mocked(readDocument).mockResolvedValue({ content: 'Walked to Old Town.', mtime: 5, size: 19, source: 'document' });

    const previews = await storeDocumentsHandler.scan(run, wanted('documents'));

    expect(previews.map((p) => [p.id, p.records])).toEqual([['documents', 1]]);
    expect(resolveOperatorDocPathInStore).toHaveBeenCalledTimes(1);
    expect(resolveOperatorDocPathInStore).toHaveBeenCalledWith('fs-1', 'Daily/Monday.md');
    expect(jest.mocked(linkedAlbumFolder).mock.calls.map(([store]) => store?.id)).toEqual(['fs-1']);
  });

  it('L345: leaves an owned store alone, and says so, when where its album is cannot be read', async () => {
    jest.mocked(classifyMountOrThrow).mockImplementation(async (id: string) =>
      (id === 'fs-1' ? { scope: 'project', ownerId: 'p-1', ownerName: 'Harbor', archived: false } : null) as never);
    // As the real one: it throws only for a caller that asks for the strict answer.
    jest.mocked(linkedAlbumFolder).mockImplementation(async (_store, options) => {
      if (options?.strict) throw Object.assign(new Error("EIO: i/o error, lstat '/x/photos'"), { code: 'EIO' });
      return null;
    });
    repos.docMountFileLinks.findByMountPointId.mockResolvedValue([{ relativePath: 'pictures/captions.md', fileType: 'markdown' }]);
    jest.mocked(readDocument).mockResolvedValue({ content: 'Walked to Old Town.', mtime: 5, size: 19, source: 'document' });

    const [outcome] = await storeDocumentsHandler.apply(run, wanted('documents'), noReport);

    expect(writeDocument).not.toHaveBeenCalled();
    expect(JSON.stringify(outcome)).toContain('\\"Obsidian\\" could not be read and was left alone');
  });

  it('writes the store\'s current text back under its own mtime', async () => {
    repos.docMountDocuments.findByMountPointId.mockResolvedValue([
      { relativePath: 'Lore/River.md', fileType: 'markdown', content: 'The river skirts Old Town.' },
      { relativePath: 'Lore/Hills.md', fileType: 'markdown', content: 'Nothing of note.' },
    ]);
    // The text moved on since the listing was read: the write uses what the core reads now.
    jest.mocked(readDocument).mockResolvedValue({
      content: 'The river skirts Old Town, and Old Town knows it.',
      mtime: 42,
      size: 50,
      source: 'document',
    });

    const [outcome] = await storeDocumentsHandler.apply(run, wanted('documents'), noReport);

    expect(readDocument).toHaveBeenCalledTimes(1);
    expect(writeDocument).toHaveBeenCalledWith(
      { mountPointId: 'db-1', relativePath: 'Lore/River.md' },
      'The river skirts New Town, and New Town knows it.',
      42,
    );
    expect(outcome).toMatchObject({ id: 'documents', recordsChanged: 1, occurrences: 2, reembedQueued: 1, errorCount: 0 });
  });

  it('never writes back the extracted text of an uploaded blob', async () => {
    repos.docMountFileLinks.findByMountPointId.mockResolvedValue([{ relativePath: 'upload.md', fileType: 'markdown' }]);
    jest.mocked(readDocument).mockResolvedValue({ content: 'Old Town', mtime: 1, size: 8, source: 'blob-bytes' });

    const [outcome] = await storeDocumentsHandler.apply(run, wanted('documents'), noReport);

    expect(writeDocument).not.toHaveBeenCalled();
    expect(outcome.recordsChanged).toBe(0);
  });

  it('reports a document that changed under it and goes on', async () => {
    repos.docMountDocuments.findByMountPointId.mockResolvedValue([
      { relativePath: 'a.md', fileType: 'markdown', content: 'Old Town' },
      { relativePath: 'b.md', fileType: 'markdown', content: 'Old Town' },
    ]);
    jest.mocked(readDocument).mockResolvedValue({ content: 'Old Town', mtime: 1, size: 8, source: 'document' });
    jest.mocked(writeDocument)
      .mockRejectedValueOnce(new DocumentConflictError('mtime mismatch'))
      .mockResolvedValueOnce({ mtime: 2 });

    const [outcome] = await storeDocumentsHandler.apply(run, wanted('documents'), noReport);

    expect(outcome.recordsChanged).toBe(1);
    expect(outcome.errorCount).toBe(1);
    expect(outcome.errors[0]).toBe('a.md in Field Notes: it changed while the replace was running and was left as it is');
    expect(noReport).toHaveBeenLastCalledWith('documents', 2, 2);
  });

  it('leaves a store that is being converted alone, and says so', async () => {
    jest.mocked(resolveSearchableStores).mockResolvedValue({
      stores: [{ ...dbStore, conversionStatus: 'converting' }],
      enabledCount: 1,
      excludedCount: 0,
    } as never);

    const [preview] = await storeDocumentsHandler.scan(run, wanted('documents'));

    expect(repos.docMountDocuments.findByMountPointId).not.toHaveBeenCalled();
    expect(preview.notes).toEqual(['"Field Notes" was left alone: it is being converted.']);
  });

  it('says that a store could not be read, in the preview and in the replace', async () => {
    // As the repository fails: it answers its fallback outside the strict scope.
    repos.docMountDocuments.findByMountPointId.mockImplementation(() =>
      safeQuery(async () => { throw sqliteError('SQLITE_IOERR_READ'); }, 'Error finding documents', {}, []));

    const [preview] = await storeDocumentsHandler.scan(run, wanted('documents'));
    const [outcome] = await storeDocumentsHandler.apply(run, wanted('documents'), noReport);

    const said = expect.stringMatching(/^"Field Notes" could not be read and was left alone/);
    expect(preview.notes).toEqual([said]);
    expect(outcome.notes).toEqual([said]);
  });

  it('fails, for the engine to report, when the list of stores cannot be read', async () => {
    jest.mocked(resolveSearchableStores).mockRejectedValue(sqliteError('SQLITE_IOERR_READ'));

    await expect(storeDocumentsHandler.scan(run, wanted('documents'))).rejects.toMatchObject({ code: 'SQLITE_IOERR_READ' });
    await expect(storeDocumentsHandler.apply(run, wanted('documents'), noReport)).rejects.toMatchObject({ code: 'SQLITE_IOERR_READ' });
  });

  it('counts a disguise as rewritten but never as queued for embedding', async () => {
    repos.docMountDocuments.findByMountPointId.mockResolvedValue([
      { relativePath: 'Disguises/Stranger.md', fileType: 'markdown', content: 'A stranger from Old Town.' },
    ]);
    jest.mocked(readDocument).mockResolvedValue({ content: 'A stranger from Old Town.', mtime: 1, size: 25, source: 'document' });

    const [outcome] = await storeDocumentsHandler.apply(run, wanted('disguises'), noReport);

    expect(outcome).toMatchObject({ id: 'disguises', recordsChanged: 1, reembedQueued: 0 });
  });

  it('says how many JSON files hold the term but do not parse', async () => {
    repos.docMountDocuments.findByMountPointId.mockResolvedValue([
      { relativePath: 'Inventory/lamp.json', fileType: 'json', content: '{ "title": Old Town' },
    ]);
    const [preview] = await storeDocumentsHandler.scan(run, wanted('inventory'));
    expect(preview.records).toBe(0);
    expect(preview.notes[0]).toContain('1 file holds the term but could not be read as the JSON');
  });

  // Every read here is a synchronous SQLite call, or none at all. A pass is
  // several walks one after another, so each case queues its work inside the
  // walk it is about, and looks at how far that walk had come when it was served.
  describe('giving the server a turn', () => {
    slowRowsInEachTest();
    const NAMES = ['a', 'b', 'c'];
    const inFolder = NAMES.map((name) => ({ relativePath: `${name}.md`, fileType: 'markdown' }));
    const inDatabase = inFolder.map((file) => ({ ...file, content: 'Old Town' }));

    it('lets waiting work in between the stores it lists', async () => {
      let served = false;
      setImmediate(() => { served = true; });
      await storeDocumentsHandler.scan(run, wanted('documents'));
      expect(served).toBe(true);
    });

    it.each([
      ['a database store', 'docMountDocuments', inDatabase],
      ['a folder store', 'docMountFileLinks', inFolder],
    ] as const)('lets waiting work in between the files it lists of %s', async (_what, source, files) => {
      let reached = 0;
      let reachedWhenServed = -1;
      const listed = files.map((file, i) => Object.defineProperty({ ...file }, 'fileType', {
        get: () => { reached = i + 1; return 'markdown'; },
      }));
      repos[source].findByMountPointId.mockImplementation(async () => {
        setImmediate(() => { reachedWhenServed = reached; });
        return listed;
      });
      jest.mocked(readDocument).mockResolvedValue({ content: 'Old Town', mtime: 1, size: 8, source: 'document' });
      await storeDocumentsHandler.scan(run, wanted('documents'));
      expect(reachedWhenServed).toBeGreaterThan(0);
      expect(reachedWhenServed).toBeLessThan(files.length);
    });

    it('lets waiting work in between the documents of a preview', async () => {
      repos.docMountFileLinks.findByMountPointId.mockResolvedValue(inFolder);
      let readWhenServed = -1;
      jest.mocked(readDocument).mockImplementation(async () => {
        if (readWhenServed < 0) {
          readWhenServed = 0;
          setImmediate(() => { readWhenServed = jest.mocked(readDocument).mock.calls.length; });
        }
        return { content: 'Old Town', mtime: 1, size: 8, source: 'document' };
      });
      const [preview] = await storeDocumentsHandler.scan(run, wanted('documents'));
      expect(preview.records).toBe(NAMES.length);
      expect(readWhenServed).toBeGreaterThan(0);
      expect(readWhenServed).toBeLessThan(NAMES.length);
    });

    it('lets waiting work in while it works out which documents to rewrite', async () => {
      // None holds the term, so the matcher is asked in this walk alone.
      repos.docMountDocuments.findByMountPointId.mockResolvedValue(
        inFolder.map((file) => ({ ...file, content: 'Nothing of note.' })));
      let looks = 0;
      let looksWhenServed = -1;
      const look = () => {
        if (looks++ === 0) setImmediate(() => { looksWhenServed = looks; });
      };
      const matcher: typeof run.matcher = {
        ...run.matcher,
        count: (text) => { look(); return run.matcher.count(text); },
        replace: (text) => { look(); return run.matcher.replace(text); },
      };
      await storeDocumentsHandler.apply({ ...run, matcher }, wanted('documents'), noReport);
      expect(looksWhenServed).toBeGreaterThan(0);
      expect(looksWhenServed).toBeLessThan(looks);
    });

    it('hears a stop that arrives during the first write', async () => {
      repos.docMountFileLinks.findByMountPointId.mockResolvedValue(inFolder);
      jest.mocked(readDocument).mockResolvedValue({ content: 'Old Town', mtime: 1, size: 8, source: 'document' });
      let stop = false;
      jest.mocked(writeDocument).mockImplementationOnce(async () => {
        setImmediate(() => { stop = true; });
        return { mtime: 2 };
      });
      const [outcome] = await storeDocumentsHandler.apply({ ...run, stopRequested: () => stop }, wanted('documents'), noReport);
      expect(writeDocument).toHaveBeenCalledTimes(1);
      expect(outcome.recordsChanged).toBe(1);
    });
  });

  it('hears a stop that is asked for while the stores are listed', async () => {
    let stop = false;
    repos.docMountDocuments.findByMountPointId.mockImplementation(async () => {
      setImmediate(() => { stop = true; });
      return [{ relativePath: 'a.md', fileType: 'markdown', content: 'Old Town' }];
    });
    const [outcome] = await storeDocumentsHandler.apply({ ...run, stopRequested: () => stop }, wanted('documents'), noReport);
    expect(writeDocument).not.toHaveBeenCalled();
    expect(outcome.recordsChanged).toBe(0);
  });
});
