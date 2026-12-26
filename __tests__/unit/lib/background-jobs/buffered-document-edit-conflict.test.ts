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
  moveDatabaseDocument,
  readDatabaseBlobForDocument,
  readDatabaseDocument,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { resolveDocEditPath } from '@/lib/doc-edit';
import { readDocument, renameDocument } from '@/lib/documents/core';
import { handleWriteFile } from '@/lib/tools/handlers/doc-edit/text-handlers';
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

/** The real doc_write_file, with no `expected_mtime`. */
async function toolWrite(content: string, relativePath = PLAN) {
  jest.mocked(resolveDocEditPath).mockResolvedValue({
    absolutePath: '', scope: 'document_store', mountPointId: STORE, mountPointName: 'Notes',
    mountType: 'database', basePath: '', relativePath,
  } as never);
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

  it('says nothing of a blank document, which had nothing to lose', async () => {
    const writes = await buffered(async () => {
      await writeDatabaseDocument(STORE, NEW, '', undefined, { createOnly: true });
    });
    await writeDatabaseDocument(STORE, NEW, THEIRS);
    await apply(writes);
    expect((await stored(NEW)).content).toBe(THEIRS);
    expect(refusal).not.toHaveBeenCalled();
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
