/**
 * An autonomous turn's document edit and an edit saved while the turn ran
 * (#869), end to end over a real mount index: the job child's repository
 * proxy buffers the character's write, the user's write lands, and the parent
 * replays the job's.
 *
 * Before the fix the replay wrote the character's whole text over the user's.
 */

import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';

jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/repositories/locator', () => ({
  ...jest.requireActual('@/lib/repositories/locator'),
  getRepositories: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));
jest.mock('@/lib/doc-edit', () => ({ ...jest.requireActual('@/lib/doc-edit'), resolveDocEditPath: jest.fn() }));
jest.mock('@/lib/documents/core', () => {
  const actual = jest.requireActual('@/lib/documents/core');
  return { ...actual, readDocument: jest.fn(actual.readDocument) };
});
jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianWriteAnnouncement: jest.fn(async () => null),
  postLibrarianCopyAnnouncement: jest.fn(async () => null),
  postLibrarianOpenAnnouncement: jest.fn(async () => null),
  toLibrarianOpenKind: jest.fn(() => 'character'),
  documentHiddenFromCharacters: jest.fn(async () => false),
  postLibrarianEditRefusedAnnouncement: jest.fn(async () => null),
  contentHiddenFromCharacters: (content: string) => content.includes('character_read: false'),
}));

import { getRepositories as realRepositories } from '@/lib/database/repositories';
import { getRepositories } from '@/lib/repositories/factory';
import { getRepositories as locatedRepositories } from '@/lib/repositories/locator';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import {
  runWithJobScope,
  flushPendingWrites,
  getChildRepositoriesProxy,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import {
  deleteDatabaseDocument,
  deleteDatabaseFolder,
  moveDatabaseDocument,
  readDatabaseBlobForDocument,
  readDatabaseDocument,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { resolveDocEditPath } from '@/lib/doc-edit';
import { ensureDocument, readDocument, renameDocument } from '@/lib/documents/core';
import { handleInsertText, handleWriteFile } from '@/lib/tools/handlers/doc-edit/text-handlers';
import { handleOpenDocument } from '@/lib/tools/handlers/doc-edit/document-ui-handlers';
import { handleCopyFile } from '@/lib/tools/handlers/doc-edit/file-management-handlers';
import {
  postLibrarianCopyAnnouncement,
  postLibrarianEditRefusedAnnouncement,
} from '@/lib/services/librarian-notifications/writer';
import { sha256OfString } from '@/lib/utils/sha256';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

// The real binding, by absolute path (the bare name is a stand-in in Jest).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const STORE = randomUUID();
const PLAN = 'Drafts/Plan.md';
const TEXT = '# Plan\n\nMeet at the pier.\n\nBring the lamp.\n\nLeave by dawn.\n';
const refusal = jest.mocked(postLibrarianEditRefusedAnnouncement);

let db: any;
let repos: any;

/** Give both repository doors this container: the real one, or the job child's. */
function useContainer(container: unknown) {
  jest.mocked(getRepositories).mockReturnValue(container as never);
  jest.mocked(locatedRepositories).mockReturnValue(container as never);
}

const pause = () => new Promise(resolve => setTimeout(resolve, 5));
const stored = async (relativePath = PLAN) => readDatabaseDocument(STORE, relativePath);

/** Read, change and write a document, as the four edit tools do. */
async function edit(relativePath: string, change: (text: string) => string, mergeBase: 'base' | null = 'base') {
  const { content, mtime } = await readDatabaseDocument(STORE, relativePath);
  await writeDatabaseDocument(STORE, relativePath, change(content), mtime, { mergeBase: mergeBase && content });
}

/** Have every path resolve to this one in the database store. */
function resolveTo(relativePath: string) {
  const resolved = {
    absolutePath: '', scope: 'document_store' as const, mountPointId: STORE, mountPointName: 'Notes',
    mountType: 'database' as const, basePath: '', relativePath,
  };
  jest.mocked(resolveDocEditPath).mockResolvedValue(resolved);
  return resolved;
}

/** The real doc_write_file, with no `expected_mtime`. */
async function toolWrite(content: string, relativePath = PLAN) {
  resolveTo(relativePath);
  const res = await handleWriteFile({ path: relativePath, content }, { chatId: 'chat-1', userId: 'user-1' } as never);
  expect(res).toMatchObject({ success: true });
}

/** Every path the store holds, and how many content rows. */
const paths = () => db.prepare('SELECT relativePath FROM doc_mount_file_links ORDER BY relativePath').all()
  .map((r: { relativePath: string }) => r.relativePath);
const contentRows = () => db.prepare('SELECT COUNT(*) AS n FROM doc_mount_files').get().n;

/** What a job buffers: the work runs against the child's proxy and writes nothing. */
async function buffered(work: () => Promise<void>): Promise<ChildWritePayload[]> {
  process.env.QUILLTAP_JOB_CHILD = '1';
  useContainer(getChildRepositoriesProxy());
  try {
    return await runWithJobScope(`job-${randomUUID()}`, async () => {
      await work();
      return flushPendingWrites();
    });
  } finally {
    delete process.env.QUILLTAP_JOB_CHILD;
    useContainer(repos);
    // The replay's own time is later than the turn's.
    await pause();
  }
}

const apply = (writes: ChildWritePayload[], chatId: string | undefined = 'chat-1') =>
  applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN', chatId);

beforeEach(async () => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  db = new Database(':memory:');
  (globalThis as any).__quilltapMountIndexDatabase = db;
  (globalThis as any).__quilltapMountIndexDegraded = false;
  repos = {
    docMountFileLinks: new DocMountFileLinksRepository(),
    docMountFiles: new DocMountFilesRepository(),
    docMountFolders: new DocMountFoldersRepository(),
    docMountDocuments: new DocMountDocumentsRepository(),
    docMountChunks: new DocMountChunksRepository(),
    docMountBlobs: new DocMountBlobsRepository(),
    chats: { findById: async () => null },
    characters: { findByStorePointerRaw: async () => null },
    docMountPoints: {
      findById: async (id: string) => ({
        id, name: 'Notes', mountType: 'database', enabled: true, conversionStatus: 'idle',
        includePatterns: [], excludePatterns: [],
      }),
      refreshStats: async () => undefined,
    },
  };
  jest.mocked(realRepositories).mockReturnValue(repos);
  useContainer(repos);
  jest.mocked(getRawDatabase).mockReturnValue({ exec: jest.fn() } as never);
  await repos.docMountFiles.findBySha256('seed');
  await repos.docMountFolders.findByMountPointId('seed');
  await repos.docMountDocuments.findByFileId('seed');
  await repos.docMountChunks.findByLinkId('seed');
  await repos.docMountBlobs.findByFileId('seed');
  await repos.docMountFileLinks.findByMountPointId('seed');
  await writeDatabaseDocument(STORE, PLAN, TEXT);
  await pause();
});

afterEach(() => {
  db.close();
  delete (globalThis as any).__quilltapMountIndexDatabase;
  delete (globalThis as any).__quilltapMountIndexDegraded;
});

it('puts the character\'s edit onto the text the user saved meanwhile', async () => {
  const writes = await buffered(() => edit(PLAN, t => t.replace('the pier', 'the lighthouse')));
  await edit(PLAN, t => `${t}\nThe user adds: pack the charts.\n`);
  const users = await stored();

  await apply(writes);

  const after = await stored();
  expect(after.content).toBe(`${TEXT.replace('the pier', 'the lighthouse')}\nThe user adds: pack the charts.\n`);
  expect(after.mtime).toBeGreaterThan(users.mtime);
  const file = db.prepare('SELECT f.sha256, f.fileSizeBytes FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId').get();
  expect(file).toEqual({ sha256: sha256OfString(after.content), fileSizeBytes: Buffer.byteLength(after.content) });
  expect(refusal).not.toHaveBeenCalled();
});

it('keeps the user\'s text and tells the chat when both changed the same line', async () => {
  const writes = await buffered(() => edit(PLAN, t => t.replace('the pier', 'the lighthouse')));
  await edit(PLAN, t => t.replace('the pier', 'the station'));
  const users = await stored();

  await apply(writes);

  expect(await stored()).toEqual(users);
  expect(refusal.mock.calls).toEqual([[{
    chatId: 'chat-1', displayTitle: 'Plan.md', filePath: PLAN, mountPoint: STORE, reason: 'changed', hiddenFromCharacters: false,
  }]]);
});

it('keeps both edits of one document in a turn, before and after a merge', async () => {
  const work = async () => {
    await edit(PLAN, t => t.replace('the pier', 'the lighthouse'));
    await pause();
    await edit(PLAN, t => t.replace('by dawn', 'by dusk'));
  };
  const both = TEXT.replace('the pier', 'the lighthouse').replace('by dawn', 'by dusk');

  await apply(await buffered(work));
  expect((await stored()).content).toBe(both);

  await writeDatabaseDocument(STORE, PLAN, TEXT);
  await pause();
  const writes = await buffered(work);
  await edit(PLAN, t => t.replace('the lamp', 'two lamps'));
  await apply(writes);
  expect((await stored()).content).toBe(both.replace('the lamp', 'two lamps'));
  expect(refusal).not.toHaveBeenCalled();
});

it('lands a later edit after an earlier one of the same document was refused, and tells of it once', async () => {
  const writes = await buffered(async () => {
    await edit(PLAN, t => t.replace('the pier', 'the lighthouse'));
    await pause();
    await edit(PLAN, t => t.replace('by dawn', 'by dusk'));
  });
  await edit(PLAN, t => t.replace('the pier', 'the station'));

  await apply(writes);

  expect((await stored()).content).toBe(TEXT.replace('the pier', 'the station').replace('by dawn', 'by dusk'));
  expect(refusal).toHaveBeenCalledTimes(1);
});

it('never merges a whole-file replacement; it is refused and told', async () => {
  const writes = await buffered(() => edit(PLAN, () => 'Rewritten.\n', null));
  await edit(PLAN, t => `${t}\nThe user's line.\n`);

  await apply(writes);

  expect((await stored()).content).toBe(`${TEXT}\nThe user's line.\n`);
  expect(refusal).toHaveBeenCalledTimes(1);
});

it('refuses a merge that would leave a JSON file broken', async () => {
  await writeDatabaseDocument(STORE, 'list.json', '{\n  "a": 1,\n\n\n  "z": 2\n}\n');
  await pause();
  const writes = await buffered(() => edit('list.json', () => '{\n  "a": 1\n\n\n}\n'));
  const users = '{\n  "a": 1,\n\n  "m": 3,\n\n  "z": 2\n}\n';
  await edit('list.json', () => users);

  await apply(writes);

  // Each side's change is on lines of its own, and the two together do not parse.
  expect((await stored('list.json')).content).toBe(users);
  expect(refusal).toHaveBeenCalledTimes(1);
});

it('refuses a merge that would leave the front matter broken', async () => {
  const base = '---\na: 1\nb: 2\nc: 3\n---\n\nText.\n';
  await writeDatabaseDocument(STORE, PLAN, base);
  await pause();
  const writes = await buffered(() => edit(PLAN, t => t.replace('c: 3\n', 'c: 3\nstatus: final\n')));
  await edit(PLAN, t => t.replace('a: 1\n', 'a: 1\nstatus: draft\n'));
  const users = await stored();

  await apply(writes);

  expect(await stored()).toEqual(users);
  expect(refusal).toHaveBeenCalledTimes(1);
});

it('does not change a document the user closed to characters meanwhile', async () => {
  const writes = await buffered(() => edit(PLAN, t => t.replace('by dawn', 'by dusk')));
  await edit(PLAN, t => `---\ncharacter_write: false\n---\n${t}`);
  const users = await stored();

  await apply(writes);

  expect(await stored()).toEqual(users);
  expect(refusal).toHaveBeenCalledTimes(1);
});

it('merges into an uploaded text file, and into a kept SVG with its record', async () => {
  const upload = (relativePath: string, text: string, mimeType: string, record?: string) =>
    repos.docMountFileLinks.linkBlobContent({
      mountPointId: STORE, relativePath, fileName: path.posix.basename(relativePath), folderId: null,
      originalFileName: 'upload', originalMimeType: mimeType, storedMimeType: mimeType,
      sha256: sha256OfString(text), data: Buffer.from(text),
      ...(record ? { extractedText: record, extractedTextSha256: sha256OfString(record), extractionStatus: 'converted' } : {}),
    });
  const change = async (relativePath: string, from: string, to: string) => {
    const read = (await readDatabaseBlobForDocument(STORE, relativePath))!;
    await writeDatabaseDocument(STORE, relativePath, read.content.replace(from, to), read.mtime, { mergeBase: read.content });
  };
  const svg = '<svg xmlns="http://www.w3.org/2000/svg">\n<circle r="4"/>\n<g/>\n<rect width="9"/>\n</svg>\n';
  await upload('notes.md', TEXT, 'text/markdown');
  await upload('photos/chart.svg', svg, 'image/svg+xml', 'Kept by Rosalind.');
  await pause();

  const writes = await buffered(async () => {
    await change('notes.md', 'the pier', 'the lighthouse');
    await change('photos/chart.svg', 'r="4"', 'r="5"');
  });
  await change('notes.md', 'by dawn', 'by dusk');
  await change('photos/chart.svg', 'width="9"', 'width="8"');
  await apply(writes);

  expect((await stored('notes.md')).content).toBe(TEXT.replace('the pier', 'the lighthouse').replace('by dawn', 'by dusk'));
  expect(await readDatabaseBlobForDocument(STORE, 'photos/chart.svg')).toMatchObject({
    source: 'blob-bytes', content: svg.replace('r="4"', 'r="5"').replace('width="9"', 'width="8"'),
  });
  expect((await repos.docMountBlobs.findByMountPointAndPath(STORE, 'photos/chart.svg')).extractedText).toBe('Kept by Rosalind.');
  expect(refusal).not.toHaveBeenCalled();
});

it('says nothing where there is no chat, and marks a document hidden from characters', async () => {
  const clash = async (users: (t: string) => string) => {
    const writes = await buffered(() => edit(PLAN, t => t.replace('the pier', 'the lighthouse')));
    await edit(PLAN, users);
    return writes;
  };
  await applyWritesUnsafe('job-sweep', await clash(t => t.replace('the pier', 'the station')), 'AUTONOMOUS_ROOM_TURN');
  expect(refusal).not.toHaveBeenCalled();

  await writeDatabaseDocument(STORE, PLAN, TEXT);
  await pause();
  await apply(await clash(t => `---\ncharacter_read: false\n---\n${t.replace('the pier', 'the station')}`));
  expect(refusal).toHaveBeenCalledWith(expect.objectContaining({ hiddenFromCharacters: true }));
});

it('replays an edit of an unchanged document exactly as the turn made it', async () => {
  const writes = await buffered(() => edit(PLAN, t => t.replace('the pier', 'the lighthouse')));
  const input = writes.find(w => w.method === 'docMountFileLinks.linkDocumentContent')!.args[0] as { lastModified: string };

  await apply(writes);

  expect(await stored()).toMatchObject({
    content: TEXT.replace('the pier', 'the lighthouse'),
    mtime: new Date(input.lastModified).getTime(),
  });
});

describe('doc_write_file with no expected_mtime (#1005)', () => {
  it('does not replace what the user saved during the turn, and says so', async () => {
    const writes = await buffered(() => toolWrite('Rewritten.\n'));
    await edit(PLAN, t => `${t}\nThe user's line.\n`);

    await apply(writes);

    expect((await stored()).content).toBe(`${TEXT}\nThe user's line.\n`);
    expect(refusal.mock.calls).toEqual([[expect.objectContaining({ filePath: PLAN, reason: 'changed' })]]);
  });

  it('lands twice in one turn when nobody else changed the document', async () => {
    await apply(await buffered(async () => {
      await toolWrite('First.\n');
      await pause();
      await toolWrite('Second.\n');
    }));
    expect((await stored()).content).toBe('Second.\n');
    expect(refusal).not.toHaveBeenCalled();
  });

  it('starts a new document where the character filed the old one away, or deleted it', async () => {
    await apply(await buffered(async () => {
      await moveDatabaseDocument(STORE, PLAN, 'Archive/Plan.md');
      await toolWrite('A new plan.\n');
    }));
    expect((await stored()).content).toBe('A new plan.\n');
    expect((await stored('Archive/Plan.md')).content).toBe(TEXT);

    await pause();
    await apply(await buffered(async () => {
      await deleteDatabaseDocument(STORE, PLAN);
      await toolWrite('A third plan.\n');
    }));
    expect((await stored()).content).toBe('A third plan.\n');
    expect(refusal).not.toHaveBeenCalled();
  });
});

describe('a document deleted or moved while the turn ran (#1007)', () => {
  const change = () => edit(PLAN, t => t.replace('the pier', 'the lighthouse'));
  const gone = {
    chatId: 'chat-1', displayTitle: 'Plan.md', filePath: PLAN, mountPoint: STORE, reason: 'gone', hiddenFromCharacters: false,
  };

  it('is not brought back by an edit, and the refusal is told once', async () => {
    const writes = await buffered(async () => {
      await change();
      await pause();
      await edit(PLAN, t => t.replace('by dawn', 'by dusk'));
    });
    await deleteDatabaseDocument(STORE, PLAN);

    await apply(writes);

    expect(paths()).toEqual([]);
    expect(contentRows()).toBe(0);
    expect(refusal.mock.calls).toEqual([[gone]]);
  });

  it('is not brought back by a whole-file write', async () => {
    const writes = await buffered(() => toolWrite('Rewritten.\n'));
    await deleteDatabaseDocument(STORE, PLAN);

    await apply(writes);

    expect(paths()).toEqual([]);
    expect(refusal.mock.calls).toEqual([[gone]]);
  });

  it('keeps its text at its new address, and nothing appears at the old one', async () => {
    const writes = await buffered(change);
    await moveDatabaseDocument(STORE, PLAN, 'Archive/Plan.md');

    await apply(writes);

    expect(paths()).toEqual(['Archive/Plan.md']);
    expect((await stored('Archive/Plan.md')).content).toBe(TEXT);
    expect(refusal.mock.calls).toEqual([[gone]]);
  });

  it('still saves a document the turn created and then edited', async () => {
    await apply(await buffered(async () => {
      await writeDatabaseDocument(STORE, 'New.md', TEXT);
      await pause();
      await edit('New.md', t => t.replace('the pier', 'the lighthouse'));
    }));
    expect((await stored('New.md')).content).toBe(TEXT.replace('the pier', 'the lighthouse'));
    expect(refusal).not.toHaveBeenCalled();
  });

  it('is not named when it is hidden from characters', async () => {
    await writeDatabaseDocument(STORE, PLAN, `---\ncharacter_read: false\n---\n${TEXT}`);
    await pause();
    const writes = await buffered(change);
    await deleteDatabaseDocument(STORE, PLAN);
    await apply(writes);
    expect(refusal).toHaveBeenCalledWith({ ...gone, hiddenFromCharacters: true });
  });

  it('refuses the same edit in this process, and still writes one that never said a document was there', async () => {
    const { mtime } = await stored();
    await deleteDatabaseDocument(STORE, PLAN);
    await expect(writeDatabaseDocument(STORE, PLAN, 'x', mtime, { mergeBase: TEXT })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(paths()).toEqual([]);
    await writeDatabaseDocument(STORE, PLAN, 'x', mtime);
    expect(paths()).toEqual([PLAN]);
  });
});

describe('a new document whose path is taken before it is saved (#1090)', () => {
  const NEW = 'Drafts/New.md';
  const THEIRS = 'The other text.\n\nWith two lines.\n';
  const taken = {
    chatId: 'chat-1', displayTitle: 'New.md', filePath: NEW, mountPoint: STORE, reason: 'taken', hiddenFromCharacters: false,
  };

  it('is not written over the file there, and the refusal is told', async () => {
    const writes = await buffered(() => toolWrite('Mine.\n', NEW));
    await writeDatabaseDocument(STORE, NEW, THEIRS);
    const theirs = await stored(NEW);

    await apply(writes);

    expect(await stored(NEW)).toEqual(theirs);
    expect(refusal.mock.calls).toEqual([[taken]]);
  });

  it('takes its later edits with it, merged into nothing, and tells of it once', async () => {
    const writes = await buffered(async () => {
      await toolWrite(TEXT, NEW);
      await pause();
      await edit(NEW, t => t.replace('by dawn', 'by dusk'));
      await pause();
      await toolWrite(`${TEXT}More.\n`, NEW);
    });
    // Alike enough that the edit alone would merge.
    const theirs = TEXT.replace('the pier', 'the station');
    await writeDatabaseDocument(STORE, NEW, theirs);

    await apply(writes);

    expect((await stored(NEW)).content).toBe(theirs);
    expect(refusal.mock.calls).toEqual([[taken]]);
  });

  it('is refused in this process too, with the other file intact', async () => {
    const link = repos.docMountFileLinks.linkDocumentContent.bind(repos.docMountFileLinks);
    jest.spyOn(repos.docMountFileLinks, 'linkDocumentContent').mockImplementationOnce(async (input: any) => {
      // Someone else's write lands after every check, just before this one.
      await writeDatabaseDocument(STORE, NEW, THEIRS);
      return link(input);
    });
    jest.mocked(resolveDocEditPath).mockResolvedValue({
      absolutePath: '', scope: 'document_store', mountPointId: STORE, mountPointName: 'Notes',
      mountType: 'database', basePath: '', relativePath: NEW,
    } as never);

    const res = await handleWriteFile({ path: NEW, content: 'Mine.\n' }, { chatId: 'chat-1', userId: 'user-1' } as never);

    expect(res).toMatchObject({ success: false, error: expect.stringContaining('something is there now') });
    expect((await stored(NEW)).content).toBe(THEIRS);
  });

  it('is saved where nobody took the path, and so is a rewrite of it in the same turn', async () => {
    await apply(await buffered(async () => {
      await toolWrite('First.\n', NEW);
      await pause();
      await toolWrite('Second.\n', NEW);
    }));
    expect((await stored(NEW)).content).toBe('Second.\n');
    expect(refusal).not.toHaveBeenCalled();
  });

  it('replaces a file the turn itself moved to the path', async () => {
    await apply(await buffered(async () => {
      await moveDatabaseDocument(STORE, PLAN, NEW);
      await toolWrite('Rewritten in its new place.\n', NEW);
    }));
    expect(paths()).toEqual([NEW]);
    expect((await stored(NEW)).content).toBe('Rewritten in its new place.\n');
    expect(refusal).not.toHaveBeenCalled();
  });

  it('replaces a file the turn moved to the path after deleting the one there', async () => {
    await writeDatabaseDocument(STORE, NEW, THEIRS);
    await apply(await buffered(async () => {
      await deleteDatabaseDocument(STORE, NEW);
      await moveDatabaseDocument(STORE, PLAN, NEW);
      await toolWrite('Rewritten in its new place.\n', NEW);
    }));
    expect((await stored(NEW)).content).toBe('Rewritten in its new place.\n');
    expect(refusal).not.toHaveBeenCalled();
  });

  it('is not named when either text is hidden from characters', async () => {
    const hidden = `---\ncharacter_read: false\n---\n${THEIRS}`;
    const writes = await buffered(() => toolWrite('Mine.\n', NEW));
    await writeDatabaseDocument(STORE, NEW, hidden);
    await apply(writes);
    expect(refusal).toHaveBeenLastCalledWith({ ...taken, hiddenFromCharacters: true });

    const more = await buffered(() => toolWrite(hidden, 'Drafts/Other.md'));
    await writeDatabaseDocument(STORE, 'Drafts/Other.md', THEIRS);
    await apply(more);
    expect(refusal).toHaveBeenLastCalledWith(expect.objectContaining({ displayTitle: 'Other.md', hiddenFromCharacters: true }));
  });

  it('says nothing of a blank document nobody announced, which had nothing to lose', async () => {
    const writes = await buffered(async () => {
      expect(await ensureDocument(resolveTo(NEW))).toMatchObject({ created: true });
    });
    await writeDatabaseDocument(STORE, NEW, THEIRS);
    await apply(writes);
    expect((await stored(NEW)).content).toBe(THEIRS);
    expect(refusal).not.toHaveBeenCalled();
  });

  describe('when a tool made it empty (#1111)', () => {
    const chat = { chatId: 'chat-1', userId: 'user-1' } as never;
    /** The real doc_insert_text, at the end of the new file. */
    const insert = async (content: string) =>
      expect(await handleInsertText({ path: NEW, content, position: { at: 'end' } }, chat)).toMatchObject({ success: true });
    /** The real doc_open_document: at NEW, or with no path given. */
    const open = async (input: { path?: string; create?: boolean }) => {
      const res = await handleOpenDocument(input, chat);
      expect(res).toMatchObject({ success: true, result: { isNew: true } });
      return (res.result as { filePath: string }).filePath;
    };
    const makers: Array<[string, () => Promise<unknown>]> = [
      ['doc_write_file', () => toolWrite('', NEW)],
      ['doc_open_document', () => open({ path: NEW, create: true })],
    ];

    beforeEach(() => {
      resolveTo(NEW);
      repos.chatDocuments = { openDocument: async () => ({ id: 'cd-1' }) };
      repos.chats.update = async () => ({});
    });

    /** The turn's writes to the store; the open-document rows are not what is tested here. */
    const bufferedToStore = async (work: () => Promise<void>) =>
      (await buffered(work)).filter(w => w.method.startsWith('docMount'));

    it.each(makers)('%s: the other file is kept and the refusal told', async (_tool, make) => {
      const writes = await bufferedToStore(async () => { await make(); });
      await writeDatabaseDocument(STORE, NEW, THEIRS);
      const theirs = await stored(NEW);

      await apply(writes);

      expect(await stored(NEW)).toEqual(theirs);
      expect(refusal.mock.calls).toEqual([[taken]]);
    });

    it.each(makers)('%s: text added to it is not put into the other file, and one note tells of both', async (_tool, make) => {
      const writes = await bufferedToStore(async () => {
        await make();
        await pause();
        await insert('My first line.\n');
      });
      await writeDatabaseDocument(STORE, NEW, THEIRS);
      const theirs = await stored(NEW);

      await apply(writes);

      expect(await stored(NEW)).toEqual(theirs);
      expect(refusal.mock.calls).toEqual([[taken]]);
    });

    it.each(makers)('%s: it is saved where the path stayed free, with what was added to it', async (_tool, make) => {
      await apply(await bufferedToStore(async () => { await make(); }));
      expect((await stored(NEW)).content).toBe('');

      await deleteDatabaseDocument(STORE, NEW);
      await apply(await bufferedToStore(async () => {
        await make();
        await pause();
        await insert('My first line.\n');
      }));
      expect((await stored(NEW)).content).toBe('My first line.\n');
      expect(refusal).not.toHaveBeenCalled();
    });

    it('doc_write_file replaces a file the turn itself moved to the path', async () => {
      await apply(await bufferedToStore(async () => {
        await moveDatabaseDocument(STORE, PLAN, NEW);
        await toolWrite('', NEW);
      }));
      expect(paths()).toEqual([NEW]);
      expect((await stored(NEW)).content).toBe('');
      expect(refusal).not.toHaveBeenCalled();
    });

    it('doc_open_document is refused in the tool call where the turn itself moved a file to the path', async () => {
      await apply(await bufferedToStore(async () => {
        await moveDatabaseDocument(STORE, PLAN, NEW);
        expect(await handleOpenDocument({ path: NEW, create: true }, chat)).toEqual({
          success: false, error: expect.stringContaining('already moved a file to'),
        });
      }));
      expect(paths()).toEqual([NEW]);
      expect((await stored(NEW)).content).toBe(TEXT);
      expect(refusal).not.toHaveBeenCalled();
    });

    it('doc_open_document without create says the turn moved a file to the path, not that it is missing', async () => {
      // The real core reader, whose ENOENT for the still-empty path is the case under test.
      await apply(await bufferedToStore(async () => {
        await moveDatabaseDocument(STORE, PLAN, NEW);
        const res = await handleOpenDocument({ path: NEW }, chat);
        expect(res).toEqual({ success: false, error: expect.stringContaining('You have moved a file to') });
        expect(res.error).toContain('once this turn is over');
        expect(res.error).not.toContain('create: true');
      }));
      expect(paths()).toEqual([NEW]);
      expect((await stored(NEW)).content).toBe(TEXT);
      expect(refusal).not.toHaveBeenCalled();
    });

    it('doc_open_document without create still offers to create where the turn moved nothing to the path', async () => {
      await bufferedToStore(async () => {
        expect(await handleOpenDocument({ path: NEW }, chat)).toEqual({
          success: false, error: expect.stringContaining('call again with `create: true`'),
        });
      });
    });

    it('doc_open_document opens what the turn wrote over a file it had moved to the path', async () => {
      await apply(await bufferedToStore(async () => {
        await moveDatabaseDocument(STORE, PLAN, NEW);
        await toolWrite('A second harbor.\n', NEW);
        expect(await handleOpenDocument({ path: NEW, create: true }, chat)).toMatchObject({
          success: true, result: { isNew: false },
        });
      }));
      expect((await stored(NEW)).content).toBe('A second harbor.\n');
      expect(refusal).not.toHaveBeenCalled();
    });

    it('doc_open_document is still refused by the parent where the same batch put a file at the path unseen', async () => {
      const moved = await bufferedToStore(async () => { await moveDatabaseDocument(STORE, PLAN, NEW); });
      const opened = await bufferedToStore(async () => { await open({ path: NEW, create: true }); });
      await apply([...moved, ...opened]);
      expect(paths()).toEqual([NEW]);
      expect((await stored(NEW)).content).toBe(TEXT);
      expect(refusal.mock.calls).toEqual([[taken]]);
    });

    it('doc_open_document with no path tells of its refusal too', async () => {
      let made = '';
      jest.mocked(resolveDocEditPath).mockImplementation((async (_scope: string, relativePath: string) => ({
        absolutePath: '', scope: 'general', mountPointId: STORE, mountPointName: 'Notes',
        mountType: 'database', basePath: '', relativePath,
      })) as never);
      const writes = await bufferedToStore(async () => { made = await open({}); });
      await writeDatabaseDocument(STORE, made, THEIRS);

      await apply(writes);

      expect((await stored(made)).content).toBe(THEIRS);
      expect(refusal.mock.calls).toEqual([[{ ...taken, displayTitle: made, filePath: made }]]);
    });
  });
});

describe('a new file where one was, in a folder-backed store (#1090)', () => {
  const OLD = 'Drafts/Old.md';
  let dir: string;
  const at = (relativePath: string) => ({
    absolutePath: path.join(dir, relativePath), scope: 'document_store', mountPointId: STORE, mountPointName: 'Notes',
    mountType: 'filesystem', basePath: dir, relativePath,
  }) as never;
  const onDisk = (relativePath: string) => fs.readFile(path.join(dir, relativePath), 'utf-8');
  const write = async () => {
    jest.mocked(resolveDocEditPath).mockResolvedValue(at(PLAN));
    return handleWriteFile({ path: PLAN, content: 'A new plan.\n' }, { chatId: 'chat-1', userId: 'user-1' } as never);
  };

  // The store's index has a row for PLAN (the outer beforeEach); the files are here.
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-folder-create-'));
    await fs.mkdir(path.join(dir, 'Drafts'));
    repos.docMountPoints.findById = async (id: string) => ({
      id, name: 'Notes', mountType: 'filesystem', basePath: dir, enabled: true, conversionStatus: 'idle',
      includePatterns: [], excludePatterns: [],
    });
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('is written after the same turn renamed the old one, whose link has yet to move', async () => {
    await fs.writeFile(path.join(dir, PLAN), TEXT);
    let row: unknown;
    let res: unknown;
    await buffered(async () => {
      expect(await renameDocument(at(PLAN), at(OLD))).toEqual({ ok: true });
      row = await getRepositories().docMountFileLinks.findByMountPointAndPath(STORE, PLAN);
      res = await write();
    });
    expect(row).toMatchObject({ relativePath: PLAN });
    expect(res).toMatchObject({ success: true });
    expect(await onDisk(PLAN)).toBe('A new plan.\n');
    expect(await onDisk(OLD)).toBe(TEXT);
  });

  it('is written when the old one was deleted outside Quilltap and the index is behind', async () => {
    expect(await write()).toMatchObject({ success: true });
    expect(await onDisk(PLAN)).toBe('A new plan.\n');
  });
});

describe('a copy whose destination is taken while it is under way (#1101)', () => {
  const ARCHIVE = randomUUID();
  const COPY = 'Notes/Harbor.md';
  const THEIRS = 'The other text.\n';
  const announced = jest.mocked(postLibrarianCopyAnnouncement);
  const refused = { success: false, error: expect.stringMatching(/^Destination already exists: Notes\/Harbor\.md\./) };
  let dir: string;

  /** The real doc_copy_file, from PLAN to COPY in the other store. */
  const copy = async (destination: 'database' | 'filesystem') => {
    const inStore = (mountPointId: string, relativePath: string, mountType: string) => ({
      absolutePath: mountType === 'database' ? '' : path.join(dir, relativePath),
      scope: 'document_store', mountPointId, mountPointName: mountPointId === STORE ? 'Notes' : 'Archive',
      mountType, basePath: mountType === 'database' ? '' : dir, relativePath,
    });
    jest.mocked(resolveDocEditPath).mockImplementation((async (_scope: string, relativePath: string) =>
      relativePath === PLAN ? inStore(STORE, PLAN, 'database') : inStore(ARCHIVE, relativePath, destination)) as never);
    return handleCopyFile(
      { source_mount_point: 'Notes', source_path: PLAN, dest_mount_point: 'Archive', dest_path: COPY },
      { chatId: 'chat-1', userId: 'user-1' } as never,
    );
  };
  const copied = async () => (await readDatabaseDocument(ARCHIVE, COPY)).content;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-copy-taken-'));
    const { findById } = repos.docMountPoints;
    repos.docMountPoints.findById = async (id: string) => ({
      ...(await findById(id)),
      ...(id === ARCHIVE && { name: 'Archive', basePath: dir }),
    });
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  /** Somebody else's file lands as the source is read: after the handler's check, before its write. */
  const takenDuringRead = (take: () => Promise<unknown>) => {
    const { readDocument: read } = jest.requireActual<typeof import('@/lib/documents/core')>('@/lib/documents/core');
    jest.mocked(readDocument).mockImplementationOnce(async resolved => {
      await take();
      return read(resolved);
    });
  };

  it('is refused in a folder-backed store, with the other file intact', async () => {
    const file = path.join(dir, COPY);
    takenDuringRead(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, THEIRS);
    });

    expect(await copy('filesystem')).toEqual(refused);
    expect(await fs.readFile(file, 'utf-8')).toBe(THEIRS);
    expect(announced).not.toHaveBeenCalled();
  });

  it('is refused in a database-backed store in this process, with the other file intact', async () => {
    takenDuringRead(() => writeDatabaseDocument(ARCHIVE, COPY, THEIRS));

    expect(await copy('database')).toEqual(refused);
    expect(await copied()).toBe(THEIRS);
    expect(announced).not.toHaveBeenCalled();
  });

  it('is not written over the other file when the job child buffered it, and the refusal is told', async () => {
    const writes = await buffered(async () => {
      expect(await copy('database')).toMatchObject({ success: true });
    });
    await writeDatabaseDocument(ARCHIVE, COPY, THEIRS);

    await apply(writes);

    expect(await copied()).toBe(THEIRS);
    expect(refusal.mock.calls).toEqual([[{
      chatId: 'chat-1', displayTitle: 'Harbor.md', filePath: COPY, mountPoint: ARCHIVE, reason: 'taken', hiddenFromCharacters: false,
    }]]);
  });

  const takenNote = {
    chatId: 'chat-1', displayTitle: 'Harbor.md', filePath: COPY, mountPoint: ARCHIVE, reason: 'taken', hiddenFromCharacters: false,
  };
  const OWN = 'Notes/Own.md';

  it('is refused in the tool call where the turn itself wrote or moved a file to the path', async () => {
    await writeDatabaseDocument(ARCHIVE, OWN, THEIRS);
    await apply(await buffered(async () => {
      await moveDatabaseDocument(ARCHIVE, OWN, COPY);
      expect(await copy('database')).toEqual(refused);
    }));
    expect(await copied()).toBe(THEIRS);

    await deleteDatabaseDocument(ARCHIVE, COPY);
    await apply(await buffered(async () => {
      await writeDatabaseDocument(ARCHIVE, COPY, 'Written this turn.\n', undefined, { createOnly: true });
      expect(await copy('database')).toEqual(refused);
    }));
    expect(await copied()).toBe('Written this turn.\n');
    expect(announced).not.toHaveBeenCalled();
    expect(refusal).not.toHaveBeenCalled();
  });

  it('is made where the turn moved a file on past the path, or deleted the one it moved', async () => {
    await writeDatabaseDocument(ARCHIVE, OWN, THEIRS);
    await apply(await buffered(async () => {
      await moveDatabaseDocument(ARCHIVE, OWN, COPY);
      await deleteDatabaseDocument(ARCHIVE, OWN);
      expect(await copy('database')).toMatchObject({ success: true });
    }));
    expect(await copied()).toBe(TEXT);

    await deleteDatabaseDocument(ARCHIVE, COPY);
    await writeDatabaseDocument(ARCHIVE, OWN, THEIRS);
    await apply(await buffered(async () => {
      await moveDatabaseDocument(ARCHIVE, OWN, COPY);
      await moveDatabaseDocument(ARCHIVE, OWN, 'Notes/Further.md');
      expect(await copy('database')).toMatchObject({ success: true });
    }));
    expect(await copied()).toBe(TEXT);
    expect((await readDatabaseDocument(ARCHIVE, 'Notes/Further.md')).content).toBe(THEIRS);
    expect(refusal).not.toHaveBeenCalled();
  });

  it('is refused by the parent where the same batch put a file at the path unseen', async () => {
    await writeDatabaseDocument(ARCHIVE, OWN, THEIRS);
    const moved = await buffered(() => moveDatabaseDocument(ARCHIVE, OWN, COPY));
    const copies = await buffered(async () => {
      expect(await copy('database')).toMatchObject({ success: true });
    });

    await apply([...moved, ...copies]);

    expect(await copied()).toBe(THEIRS);
    expect(refusal.mock.calls).toEqual([[takenNote]]);
  });

  it('replaces a copy the same turn made and then deleted', async () => {
    await apply(await buffered(async () => {
      expect(await copy('database')).toMatchObject({ success: true });
      await deleteDatabaseDocument(ARCHIVE, COPY);
      await edit(PLAN, () => 'A later plan.\n');
      expect(await copy('database')).toMatchObject({ success: true });
    }));
    expect(await copied()).toBe('A later plan.\n');
    expect(refusal).not.toHaveBeenCalled();
  });

  it('is told of when the source was empty, the copy having been announced', async () => {
    await writeDatabaseDocument(STORE, PLAN, '');
    const writes = await buffered(async () => {
      expect(await copy('database')).toMatchObject({ success: true });
    });
    expect(announced).toHaveBeenCalledTimes(1);
    await writeDatabaseDocument(ARCHIVE, COPY, THEIRS);

    await apply(writes);

    expect(await copied()).toBe(THEIRS);
    expect(refusal.mock.calls).toEqual([[takenNote]]);
  });

  it('is made and announced where the path stays free, at once or buffered', async () => {
    expect(await copy('filesystem')).toMatchObject({ success: true, result: { dest_path: COPY, mtime: expect.any(Number) } });
    expect(await fs.readFile(path.join(dir, COPY), 'utf-8')).toBe(TEXT);

    await apply(await buffered(async () => {
      expect(await copy('database')).toMatchObject({ success: true });
    }));
    expect(await copied()).toBe(TEXT);
    expect(announced).toHaveBeenCalledTimes(2);
    expect(refusal).not.toHaveBeenCalled();
  });
});

describe('a document the turn made and then deleted or moved (#1108)', () => {
  const NEW = 'Drafts/Harbor.md';
  const MOVED = 'Notes/Harbor.md';
  const FURTHER = 'Notes/Further.md';
  const THEIRS = 'The other text.\n';
  const NEW_TEXT = 'The harbor at night.\n';
  const create = (relativePath = NEW, text = NEW_TEXT) => toolWrite(text, relativePath);
  const move = (from: string, to: string) => moveDatabaseDocument(STORE, from, to);
  const remove = async (relativePath: string) => expect(await deleteDatabaseDocument(STORE, relativePath)).toBe(true);
  const folders = () => db.prepare('SELECT path FROM doc_mount_folders ORDER BY path').all().map((r: { path: string }) => r.path);
  /** Paths of the links whose folder row is missing. */
  const adrift = () => db.prepare(
    'SELECT relativePath FROM doc_mount_file_links WHERE folderId IS NOT NULL AND folderId NOT IN (SELECT id FROM doc_mount_folders)',
  ).all();
  /** Paths that have search chunks, by the link that owns them. */
  const indexed = () => db.prepare(
    'SELECT DISTINCT l.relativePath FROM doc_mount_chunks c JOIN doc_mount_file_links l ON l.id = c.linkId ORDER BY l.relativePath',
  ).all().map((r: { relativePath: string }) => r.relativePath);
  const everything = async () => Object.fromEntries(
    await Promise.all(paths().map(async (p: string) => [p, (await stored(p)).content])),
  );

  it('is gone when it was deleted, with its content', async () => {
    const rows = contentRows();
    await apply(await buffered(async () => {
      await create();
      await remove(NEW);
    }));
    expect(paths()).toEqual([PLAN]);
    expect(contentRows()).toBe(rows);
    expect(indexed()).not.toContain(NEW);
    expect(refusal).not.toHaveBeenCalled();
  });

  it('is only at its new path when it was moved, and is indexed there', async () => {
    await apply(await buffered(async () => {
      await create();
      await move(NEW, MOVED);
    }));
    expect(await everything()).toEqual({ [PLAN]: TEXT, [MOVED]: NEW_TEXT });
    expect(indexed()).toContain(MOVED);
    expect(adrift()).toEqual([]);
    expect(refusal).not.toHaveBeenCalled();
  });

  it('is filed in the folder somebody else made at its new path meanwhile', async () => {
    const writes = await buffered(async () => {
      await create();
      await move(NEW, MOVED);
    });
    await writeDatabaseDocument(STORE, 'Notes/Other.md', THEIRS);
    await apply(writes);
    expect(paths()).toContain(MOVED);
    expect(adrift()).toEqual([]);
  });

  it('is indexed at both paths when another was written where it had been', async () => {
    await apply(await buffered(async () => {
      await create();
      await move(NEW, MOVED);
      await create(NEW, 'A second harbor.\n');
    }));
    expect(await everything()).toEqual({ [PLAN]: TEXT, [MOVED]: NEW_TEXT, [NEW]: 'A second harbor.\n' });
    expect(indexed()).toEqual(expect.arrayContaining([MOVED, NEW]));
  });

  it('indexes a document that was there before, edited and then moved, at its new path', async () => {
    await apply(await buffered(async () => {
      await edit(PLAN, t => t.replace('the pier', 'the lighthouse'));
      await move(PLAN, MOVED);
    }));
    expect(paths()).toEqual([MOVED]);
    expect(indexed()).toEqual([MOVED]);
  });

  // The turn goes on seeing a moved file at the path it wrote, so its second
  // step names that path where this process names the new one.
  it.each([
    ['moved and then deleted', (from: string) => remove(from)],
    ['moved twice', (from: string) => move(from, FURTHER)],
    ['renamed in letter case only after a move', (from: string) => move(from, 'Notes/HARBOR.md')],
  ])('ends as it does in this process when it was %s', async (_what, then) => {
    await create();
    await move(NEW, MOVED);
    await then(MOVED);
    const here = await everything();
    for (const p of paths().filter((p: string) => p !== PLAN)) await remove(p);
    expect(paths()).toEqual([PLAN]);

    await apply(await buffered(async () => {
      await create();
      await move(NEW, MOVED);
      await then(NEW);
    }));
    expect(await everything()).toEqual(here);
    expect(refusal).not.toHaveBeenCalled();
  });

  it('is gone when it replaced a document the turn had deleted, and was deleted in turn', async () => {
    await apply(await buffered(async () => {
      await remove(PLAN);
      await toolWrite('A second plan.\n');
      await remove(PLAN);
    }));
    expect(paths()).toEqual([]);
    expect(contentRows()).toBe(0);
  });

  it('leaves neither itself nor its folder when both were deleted', async () => {
    await deleteDatabaseDocument(STORE, PLAN);
    expect(folders()).toEqual(['Drafts']);
    await apply(await buffered(async () => {
      await create();
      await remove(NEW);
      expect(await deleteDatabaseFolder(STORE, 'Drafts')).toEqual({ deleted: true });
    }));
    expect(paths()).toEqual([]);
    expect(folders()).toEqual([]);
    expect(adrift()).toEqual([]);
  });

  it.each([
    ['deleted', () => remove(NEW)],
    ['moved', () => move(NEW, MOVED)],
  ])('does not have somebody else\'s file %s in its place', async (_what, then) => {
    const writes = await buffered(async () => {
      await create();
      await then();
    });
    await writeDatabaseDocument(STORE, NEW, THEIRS);
    const theirs = await stored(NEW);

    await apply(writes);

    expect(paths()).toEqual([NEW, PLAN]);
    expect(await stored(NEW)).toEqual(theirs);
    expect(refusal.mock.calls).toEqual([[expect.objectContaining({ filePath: NEW, reason: 'taken' })]]);
  });

  it('does not take somebody else\'s file for a blank one it filled in and deleted', async () => {
    const writes = await buffered(async () => {
      await writeDatabaseDocument(STORE, NEW, '', undefined, { createOnly: true });
      await pause();
      await edit(NEW, () => 'A first line.\n');
      await remove(NEW);
    });
    await writeDatabaseDocument(STORE, NEW, THEIRS);
    await apply(writes);
    expect((await stored(NEW)).content).toContain(THEIRS);
  });

  it('stays where it was made when its destination was taken, with the rest of the turn saved', async () => {
    const work = async () => {
      await create();
      await move(NEW, MOVED);
      await edit(PLAN, t => t.replace('the pier', 'the lighthouse'));
    };
    const writes = await buffered(work);
    await writeDatabaseDocument(STORE, MOVED, THEIRS);

    await apply(writes);

    expect(await everything()).toEqual({
      [NEW]: NEW_TEXT, [MOVED]: THEIRS, [PLAN]: TEXT.replace('the pier', 'the lighthouse'),
    });
    expect(refusal.mock.calls).toEqual([[{
      chatId: 'chat-1', displayTitle: 'Harbor.md', filePath: MOVED, mountPoint: STORE,
      reason: 'unmoved', stillAt: NEW, hiddenFromCharacters: false,
    }]]);
  });

  it('is told of apart from a new document refused at the same destination', async () => {
    const writes = await buffered(async () => {
      await create();
      await move(NEW, MOVED);
      await create(MOVED, 'A second harbor.\n');
    });
    await writeDatabaseDocument(STORE, MOVED, THEIRS);

    await apply(writes);

    expect(await everything()).toEqual({ [PLAN]: TEXT, [NEW]: NEW_TEXT, [MOVED]: THEIRS });
    expect(refusal.mock.calls).toEqual([
      [expect.objectContaining({ filePath: MOVED, reason: 'unmoved', stillAt: NEW })],
      [expect.objectContaining({ filePath: MOVED, reason: 'taken' })],
    ]);
  });

  it('is told of apart from another document whose move to the same destination was refused', async () => {
    const other = 'Drafts/Quay.md';
    const writes = await buffered(async () => {
      await create();
      await create(other, 'The quay.\n');
      await move(NEW, MOVED);
      await move(other, MOVED);
    });
    await writeDatabaseDocument(STORE, MOVED, THEIRS);

    await apply(writes);

    expect(await everything()).toEqual({ [PLAN]: TEXT, [NEW]: NEW_TEXT, [other]: 'The quay.\n', [MOVED]: THEIRS });
    expect(refusal.mock.calls).toEqual([
      [expect.objectContaining({ filePath: MOVED, reason: 'unmoved', stillAt: NEW })],
      [expect.objectContaining({ filePath: MOVED, reason: 'unmoved', stillAt: other })],
    ]);
  });

  it('is replaced by one written at the same path after it was deleted', async () => {
    await apply(await buffered(async () => {
      await create();
      await remove(NEW);
      await create(NEW, 'A later harbor.\n');
    }));
    expect((await stored(NEW)).content).toBe('A later harbor.\n');
    expect(indexed()).toContain(NEW);
    expect(refusal).not.toHaveBeenCalled();
  });

  describe('at the path of an older document the turn had moved away', () => {
    const FILED = 'Archive/Plan.md';
    const SECOND = 'A second plan.\n';
    const linkAt = (p: string) => db.prepare('SELECT id FROM doc_mount_file_links WHERE relativePath = ?').get(p)?.id;
    const replaceMoved = async () => {
      await move(PLAN, FILED);
      await toolWrite(SECOND);
    };

    it('is the one deleted, and the older document stays where it was moved', async () => {
      const older = linkAt(PLAN);
      await apply(await buffered(async () => {
        await replaceMoved();
        await remove(PLAN);
        // Nothing is left at the path for the rest of the turn.
        expect(await deleteDatabaseDocument(STORE, PLAN)).toBe(false);
        const { docMountFileLinks, docMountDocuments } = getRepositories();
        expect(await docMountFileLinks.findByMountPointId(STORE)).toEqual([]);
        expect(await docMountDocuments.findManyByMountPointsInFolder([STORE], 'Drafts')).toEqual([]);
      }));
      expect(await everything()).toEqual({ [FILED]: TEXT });
      expect(linkAt(FILED)).toBe(older);
      expect(refusal).not.toHaveBeenCalled();
    });

    it('is the one moved, and the older document stays where it was moved', async () => {
      const older = linkAt(PLAN);
      await apply(await buffered(async () => {
        await replaceMoved();
        await move(PLAN, MOVED);
      }));
      expect(await everything()).toEqual({ [FILED]: TEXT, [MOVED]: SECOND });
      expect(linkAt(FILED)).toBe(older);
      expect(indexed()).toContain(MOVED);
      expect(refusal).not.toHaveBeenCalled();
    });

    it('is the one deleted after a further edit of it', async () => {
      await apply(await buffered(async () => {
        await replaceMoved();
        await pause();
        await edit(PLAN, t => `${t}A line more.\n`);
        expect((await stored()).content).toBe(`${SECOND}A line more.\n`);
        await remove(PLAN);
      }));
      expect(await everything()).toEqual({ [FILED]: TEXT });
    });

    it.each([
      ['deleted', () => remove(NEW), {}],
      ['moved', () => move(NEW, FURTHER), { [FURTHER]: SECOND }],
    ])('is the one %s where the turn had made the older document too', async (_what, then, left) => {
      await apply(await buffered(async () => {
        await create();
        await move(NEW, MOVED);
        await create(NEW, SECOND);
        await then();
      }));
      expect(await everything()).toEqual({ [PLAN]: TEXT, [MOVED]: NEW_TEXT, ...left });
    });

    it('may be made again once it was deleted', async () => {
      await apply(await buffered(async () => {
        await replaceMoved();
        await remove(PLAN);
        await toolWrite('A third plan.\n');
      }));
      expect(await everything()).toEqual({ [FILED]: TEXT, [PLAN]: 'A third plan.\n' });
      expect(refusal).not.toHaveBeenCalled();
    });

    it('is listed under its own link, in its folder and in its store', async () => {
      const older = linkAt(PLAN);
      await buffered(async () => {
        await replaceMoved();
        const { docMountFileLinks, docMountDocuments } = getRepositories();
        const own = (await docMountFileLinks.findByMountPointAndPath(STORE, PLAN))!.id;
        expect(own).not.toBe(older);
        expect((await docMountFileLinks.findByMountPointId(STORE)).map(l => [l.id, l.relativePath])).toEqual([[own, PLAN]]);
        expect((await docMountDocuments.findManyByMountPointsInFolder([STORE], 'Drafts')).map(d => [d.linkId, d.content]))
          .toEqual([[own, SECOND]]);
      });
    });

    it('is not taken for one where the turn only edited the text it still saw there', async () => {
      await apply(await buffered(async () => {
        await move(PLAN, FILED);
        await edit(PLAN, t => t.replace('the pier', 'the lighthouse'));
        await move(PLAN, MOVED);
      }));
      expect(await everything()).toEqual({ [MOVED]: TEXT });
      expect(refusal.mock.calls).toEqual([[expect.objectContaining({ filePath: PLAN, reason: 'gone' })]]);
    });

    it('is not taken for one where the document was only renamed in letter case', async () => {
      await apply(await buffered(async () => {
        await move(PLAN, 'Drafts/PLAN.md');
        await toolWrite(SECOND);
        await remove(PLAN);
      }));
      expect(paths()).toEqual([]);
    });
  });
});
