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
// The main database, for the open documents (`chat_documents`): real SQL in memory.
let mockMainDb: any;
const mockSchemas = new Map<string, any>();
jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  return {
    ...jest.requireActual('@/lib/database/manager'),
    ensureCollection: jest.fn(async (name: string, schema: unknown) => {
      mockSchemas.set(name, schema);
      for (const sql of generateDDL(name, schema)) mockMainDb.exec(sql);
    }),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => {
        const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
        return new SQLiteCollection(mockMainDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
      },
    })),
  };
});
// No store here is Quilltap General. The main database has no settings table.
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getGeneralMountPointId: jest.fn(async () => null),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn(), isLLMLogsDegraded: () => false }));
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
  postLibrarianMoveAnnouncement: jest.fn(async () => null),
  postLibrarianDeleteAnnouncement: jest.fn(async () => null),
  postLibrarianChangesLostAnnouncement: jest.fn(async () => null),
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
  createDatabaseFolder,
  deleteDatabaseDocument,
  deleteDatabaseFolder,
  moveDatabaseDocument,
  moveDatabaseFile,
  moveDatabaseFolder,
  readDatabaseBlobForDocument,
  readDatabaseDocument,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { assertRoomInStore } from '@/lib/mount-index/folder-paths';
import { resolveDocEditPath } from '@/lib/doc-edit';
import { ensureDocument, readDocument, renameDocument, sweepChatDocumentsAfterMove } from '@/lib/documents/core';
import { handleInsertText, handleWriteFile } from '@/lib/tools/handlers/doc-edit/text-handlers';
import { handleDocFocus, handleOpenDocument } from '@/lib/tools/handlers/doc-edit/document-ui-handlers';
import { handleCopyFile, handleDeleteFile, handleMoveFile, handleMoveFolder } from '@/lib/tools/handlers/doc-edit/file-management-handlers';
import {
  postLibrarianChangesLostAnnouncement,
  postLibrarianCopyAnnouncement,
  postLibrarianDeleteAnnouncement,
  postLibrarianEditRefusedAnnouncement,
} from '@/lib/services/librarian-notifications/writer';
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher';
import { provideParentCaller } from '@/lib/process/parent-call';
import { sha256OfString } from '@/lib/utils/sha256';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { ChatDocumentsRepository } from '@/lib/database/repositories/chat-documents.repository';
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

/** What the job child asks of the parent, done there at once. */
async function inParent(method: string, ...args: unknown[]): Promise<unknown> {
  delete process.env.QUILLTAP_JOB_CHILD;
  useContainer(repos);
  try {
    const answer = await dispatchHostRpcUnsafe({ type: 'host-rpc', requestId: 'r', method: method as never, args });
    if (!answer.ok) throw new Error(answer.error?.message);
    return answer.result;
  } finally {
    process.env.QUILLTAP_JOB_CHILD = '1';
    useContainer(getChildRepositoriesProxy());
  }
}

const apply = (writes: ChildWritePayload[], chatId: string | undefined = 'chat-1') =>
  applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN', chatId);

beforeEach(async () => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  provideParentCaller(inParent);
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
    characters: { findHoldersOfStores: async () => [] },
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

describe('an uploaded text file the turn deletes, or moves and replaces', () => {
  const NOTE = 'Drafts/n.txt';
  const LONG = Array.from({ length: 60 }, (_, n) => `Line ${n} of the uploaded log.`).join('\n');
  const upload = async () => {
    await repos.docMountFileLinks.linkBlobContent({
      mountPointId: STORE, relativePath: NOTE, fileName: 'n.txt', folderId: null,
      originalFileName: 'n.txt', originalMimeType: 'text/plain', storedMimeType: 'text/plain',
      sha256: sha256OfString(LONG), data: Buffer.from(LONG),
    });
    await pause();
  };
  const readable = async () => (await readDatabaseBlobForDocument(STORE, NOTE)) !== null;

  it('is gone for the turn, and a short new document there is saved though the user deleted the upload too', async () => {
    await upload();
    const writes = await buffered(async () => {
      expect(await readable()).toBe(true);
      await deleteDatabaseDocument(STORE, NOTE);
      expect(await readable()).toBe(false);
      await toolWrite('New.\n', NOTE);
      expect(await readable()).toBe(false);
    });
    await deleteDatabaseDocument(STORE, NOTE);
    await apply(writes);
    expect((await stored(NOTE)).content).toBe('New.\n');
    expect(refusal).not.toHaveBeenCalled();
  });

  it('does not come back when the document that replaced it goes', async () => {
    await upload();
    await buffered(async () => {
      await moveDatabaseFile({ mountPointId: STORE, relativePath: NOTE }, { mountPointId: STORE, relativePath: 'Archive/n.txt' });
      // A move alone changes nothing the turn reads.
      expect(await readable()).toBe(true);
      await writeDatabaseDocument(STORE, NOTE, 'New.\n');
      await deleteDatabaseDocument(STORE, NOTE);
      expect(await readable()).toBe(false);
    });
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
      repos.chatDocuments = { findByChatId: async () => [], openDocument: async () => ({ id: 'cd-1' }) };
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
    // As the indexer records a file on disk; any other row is an upload kept in the database.
    db.prepare("UPDATE doc_mount_files SET source = 'filesystem'").run();
    repos.docMountPoints.findById = async (id: string) => ({
      id, name: 'Notes', mountType: 'filesystem', basePath: dir, enabled: true, conversionStatus: 'idle',
      includePatterns: [], excludePatterns: [],
    });
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('is written after the same turn renamed the old one, whose link moved with it (#1116)', async () => {
    await fs.writeFile(path.join(dir, PLAN), TEXT);
    let row: unknown;
    let res: unknown;
    await buffered(async () => {
      expect(await renameDocument(at(PLAN), at(OLD))).toEqual({ ok: true });
      row = await getRepositories().docMountFileLinks.findByMountPointAndPath(STORE, OLD);
      res = await write();
    });
    expect(row).toMatchObject({ relativePath: OLD });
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
  const copy = async (destination: 'database' | 'filesystem', to = COPY) => {
    const inStore = (mountPointId: string, relativePath: string, mountType: string) => ({
      absolutePath: mountType === 'database' ? '' : path.join(dir, relativePath),
      scope: 'document_store', mountPointId, mountPointName: mountPointId === STORE ? 'Notes' : 'Archive',
      mountType, basePath: mountType === 'database' ? '' : dir, relativePath,
    });
    jest.mocked(resolveDocEditPath).mockImplementation((async (_scope: string, relativePath: string) =>
      relativePath === PLAN ? inStore(STORE, PLAN, 'database') : inStore(ARCHIVE, relativePath, destination)) as never);
    return handleCopyFile(
      { source_mount_point: 'Notes', source_path: PLAN, dest_mount_point: 'Archive', dest_path: to },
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

  it('is made of a document the same turn wrote, closed as that text asks', async () => {
    const readOnly = `---\ncharacter_write: false\n---\n${TEXT}`;
    for (const start of ['new', 'edited']) {
      if (start === 'new') await deleteDatabaseDocument(STORE, PLAN);
      else await writeDatabaseDocument(STORE, PLAN, TEXT);
      const to = `Notes/${start}.txt`;
      await apply(await buffered(async () => {
        await writeDatabaseDocument(STORE, PLAN, readOnly);
        expect(await copy('database', to)).toMatchObject({ success: true });
      }));
      expect((await readDatabaseDocument(ARCHIVE, to)).content).toBe(readOnly);
      expect(await repos.docMountFileLinks.findByMountPointAndPath(ARCHIVE, to)).toMatchObject({ allowCharacterRead: true, allowCharacterWrite: false });
    }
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
    expect(refusal).not.toHaveBeenCalled();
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

  describe('left where it was made, its destination having been taken (#1117)', () => {
    const SECOND = 'A second harbor, longer than the first.\n';
    const unmoved = [expect.objectContaining({ filePath: MOVED, reason: 'unmoved', stillAt: NEW })];
    const kept = [expect.objectContaining({ filePath: NEW, reason: 'kept' })];
    const turn = async (then: () => Promise<unknown>) => {
      const writes = await buffered(async () => {
        await create();
        await move(NEW, MOVED);
        await then();
      });
      await writeDatabaseDocument(STORE, MOVED, THEIRS);
      await apply(writes);
    };

    it.each<[string, () => Promise<unknown>]>([
      ['alone', async () => undefined],
      ['and then edited', async () => { await pause(); await edit(NEW, t => `${t}A line more.\n`); }],
      ['and then replaced', async () => { await pause(); await create(NEW, `${SECOND}Written again.\n`); }],
      ['and then deleted', () => remove(NEW)],
      ['and then moved', () => move(NEW, FURTHER)],
      ['and then deleted and made again', async () => { await remove(NEW); await create(NEW, SECOND); }],
    ])('is not lost to another written at its path, %s, and both refusals are told', async (_what, then) => {
      await turn(async () => {
        await create(NEW, SECOND);
        await then();
      });
      expect(await everything()).toEqual({ [PLAN]: TEXT, [NEW]: NEW_TEXT, [MOVED]: THEIRS });
      expect(refusal.mock.calls).toEqual([unmoved, kept]);
    });

    it('takes an edit made after the move', async () => {
      await turn(() => edit(NEW, t => `${t}The tide is out.\n`));
      expect((await stored(NEW)).content).toBe(`${NEW_TEXT}The tide is out.\n`);
      expect(refusal.mock.calls).toEqual([unmoved]);
    });

    it('takes an edit made between the move and a new document at its path', async () => {
      await turn(async () => {
        await edit(NEW, t => `${t}The tide is out.\n`);
        await pause();
        await create(NEW, SECOND);
      });
      expect((await stored(NEW)).content).toBe(`${NEW_TEXT}The tide is out.\n`);
      expect(refusal.mock.calls).toEqual([unmoved, kept]);
    });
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

describe('a move of a document that was there before the turn (#1114)', () => {
  const FROM = 'Drafts/Harbor.md';
  const TO = 'Archive/Harbor.md';
  const OTHER = 'Drafts/Quay.md';
  const HARBOR = 'The harbor at night.\n';
  const QUAY = 'The quay.\n';
  const THEIRS = 'The other text.\n';
  const NEW = 'Notes/Tides.md';
  const EDITED = TEXT.replace('the pier', 'the lighthouse');
  const chat = { chatId: 'chat-1', userId: 'user-1' } as never;
  const move = (from: string, to: string) => moveDatabaseDocument(STORE, from, to);
  const editPlan = () => edit(PLAN, t => t.replace('the pier', 'the lighthouse'));
  const everything = async () => Object.fromEntries(
    await Promise.all(paths().map(async (p: string) => [p, (await stored(p)).content])),
  );
  const unmoved = (over: object = {}) => [{
    chatId: 'chat-1', displayTitle: 'Harbor.md', filePath: TO, mountPoint: STORE,
    reason: 'unmoved', stillAt: FROM, hiddenFromCharacters: false, ...over,
  }];
  /** Have each path resolve to itself in the database store. */
  const resolveAsAsked = () => jest.mocked(resolveDocEditPath).mockImplementation((async (_scope: string, relativePath: string) => ({
    absolutePath: '', scope: 'document_store', mountPointId: STORE, mountPointName: 'Notes',
    mountType: 'database', basePath: '', relativePath,
  })) as never);
  /** The real doc_move_file. */
  const toolMove = (from: string, to: string) => {
    resolveAsAsked();
    return handleMoveFile({ path: from, new_path: to } as never, chat);
  };
  const lost = jest.mocked(postLibrarianChangesLostAnnouncement);
  afterEach(() => mockMainDb.close());

  beforeEach(async () => {
    await writeDatabaseDocument(STORE, FROM, HARBOR);
    await writeDatabaseDocument(STORE, OTHER, QUAY);
    mockMainDb = new Database(':memory:');
    jest.mocked(getRawDatabase).mockReturnValue(mockMainDb);
    repos.chatDocuments = new ChatDocumentsRepository();
    repos.docMountPoints.findAll = async () => [];
    repos.chats.update = async () => ({});
    await repos.chatDocuments.findAll();
    mockMainDb.exec(`CREATE UNIQUE INDEX idx_chat_documents_identity
      ON chat_documents (chatId, filePath, scope, COALESCE(mountPoint, ''))`);
    await pause();
  });

  it('is left out when its destination was taken, with the rest of the turn saved', async () => {
    const writes = await buffered(async () => {
      await editPlan();
      await toolWrite('High at noon.\n', NEW);
      await move(FROM, TO);
    });
    await writeDatabaseDocument(STORE, TO, THEIRS);
    const theirs = await stored(TO);

    await apply(writes);

    expect(await everything()).toEqual({
      [PLAN]: EDITED, [NEW]: 'High at noon.\n', [FROM]: HARBOR, [OTHER]: QUAY, [TO]: THEIRS,
    });
    expect(await stored(TO)).toEqual(theirs);
    expect(refusal.mock.calls).toEqual([unmoved()]);
    expect(lost).not.toHaveBeenCalled();
  });

  it('is refused in the tool call where the turn has moved another file to the path', async () => {
    await apply(await buffered(async () => {
      expect(await toolMove(FROM, TO)).toMatchObject({ success: true });
      expect(await toolMove(OTHER, TO)).toEqual({
        success: false, error: expect.stringMatching(/^Destination already exists: Archive\/Harbor\.md\./),
      });
      // The same file may be sent there again, and a missing one is still missing.
      expect(await toolMove(FROM, TO)).toMatchObject({ success: true });
      await expect(toolMove('Drafts/None.md', TO)).rejects.toMatchObject({
        code: 'NOT_FOUND', message: 'File not found: Drafts/None.md',
      });
      await editPlan();
    }));
    expect(await everything()).toEqual({ [PLAN]: EDITED, [TO]: HARBOR, [OTHER]: QUAY });
    expect(refusal).not.toHaveBeenCalled();
  });

  it('is left out by the parent where the same batch moved another file to the path', async () => {
    await apply(await buffered(async () => {
      await move(FROM, TO);
      await move(OTHER, TO);
      await editPlan();
    }));
    expect(await everything()).toEqual({ [PLAN]: EDITED, [TO]: HARBOR, [OTHER]: QUAY });
    expect(refusal.mock.calls).toEqual([unmoved({ stillAt: OTHER })]);
  });

  it('is made when only its letter case changes, twice over', async () => {
    await apply(await buffered(async () => {
      expect(await toolMove(FROM, 'Drafts/HARBOR.md')).toMatchObject({ success: true });
      expect(await toolMove(FROM, 'Drafts/harbor.md')).toMatchObject({ success: true });
    }));
    expect(await everything()).toEqual({ [PLAN]: TEXT, 'Drafts/harbor.md': HARBOR, [OTHER]: QUAY });
    expect(refusal).not.toHaveBeenCalled();
  });

  it.each([
    ['its own front matter', FROM, `---\ncharacter_read: false\n---\n${HARBOR}`],
    ['the folder it is in', 'Disguises/Mask.md', HARBOR],
  ])('is not named when it is hidden from characters by %s', async (_what, from, text) => {
    await writeDatabaseDocument(STORE, from, text);
    await pause();
    const writes = await buffered(() => move(from, TO));
    await writeDatabaseDocument(STORE, TO, THEIRS);
    await apply(writes);
    expect(refusal.mock.calls).toEqual([unmoved({ stillAt: from, hiddenFromCharacters: true })]);
  });

  it('is told of when it is a picture, which has no text to read', async () => {
    const data = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]);
    const link = await repos.docMountFileLinks.linkBlobContent({
      mountPointId: STORE, relativePath: 'Drafts/chart.bin', fileName: 'chart.bin', folderId: null, originalFileName: 'chart.bin',
      originalMimeType: 'application/octet-stream', storedMimeType: 'application/octet-stream', sha256: sha256OfString('chart'), data,
    });
    const writes = await buffered(async () => {
      await getRepositories().docMountFileLinks.moveLink(link.link.id, {
        mountPointId: STORE, relativePath: TO, fileName: 'Harbor.md', folderId: null,
      });
      await editPlan();
    });
    await writeDatabaseDocument(STORE, TO, THEIRS);
    await apply(writes);
    expect(paths()).toContain('Drafts/chart.bin');
    expect((await stored()).content).toBe(EDITED);
    expect(refusal.mock.calls).toEqual([unmoved({ stillAt: 'Drafts/chart.bin' })]);
  });

  describe('left out, and something was done at its old path since', () => {
    const turn = async (work: () => Promise<void>) => {
      const writes = await buffered(async () => {
        await move(FROM, TO);
        await work();
      });
      await writeDatabaseDocument(STORE, TO, THEIRS);
      await apply(writes);
    };
    const kept = [expect.objectContaining({ filePath: FROM, reason: 'kept' })];

    it('is not replaced by a new document, nor by what is added to that', async () => {
      await turn(async () => {
        await toolWrite('A second harbor.\n', FROM);
        await pause();
        await edit(FROM, t => `${t}A line more.\n`);
        await pause();
        await toolWrite('A third harbor.\n', FROM);
      });
      expect(await everything()).toEqual({ [PLAN]: TEXT, [FROM]: HARBOR, [OTHER]: QUAY, [TO]: THEIRS });
      expect(refusal.mock.calls).toEqual([unmoved(), kept]);
    });

    it.each([
      ['deleted', () => deleteDatabaseDocument(STORE, FROM)],
      ['moved', () => move(FROM, 'Notes/Harbor.md')],
    ])('is not the one %s in place of the new document', async (_what, then) => {
      await turn(async () => {
        await toolWrite('A second harbor.\n', FROM);
        await then();
      });
      expect(await everything()).toEqual({ [PLAN]: TEXT, [FROM]: HARBOR, [OTHER]: QUAY, [TO]: THEIRS });
    });

    it('is not replaced or deleted either when the turn had made it', async () => {
      const MADE = 'Drafts/Made.md';
      const writes = await buffered(async () => {
        await toolWrite('Made this turn.\n', MADE);
        await move(MADE, TO);
        await toolWrite('A second one.\n', MADE);
        await deleteDatabaseDocument(STORE, MADE);
      });
      await writeDatabaseDocument(STORE, TO, THEIRS);
      await apply(writes);
      expect((await stored(MADE)).content).toBe('Made this turn.\n');
    });

    it('has the new document told of even when an edit of its own was refused at that path before', async () => {
      const writes = await buffered(async () => {
        await edit(FROM, t => t.replace('night', 'noon'));
        await move(FROM, TO);
        await pause();
        await toolWrite('A second harbor.\n', FROM);
        await pause();
        await edit(FROM, t => `${t}A line more.\n`);
      });
      await edit(FROM, t => t.replace('night', 'dusk'));
      await writeDatabaseDocument(STORE, TO, THEIRS);
      await apply(writes);
      expect((await stored(FROM)).content).toBe(HARBOR.replace('night', 'dusk'));
      expect(refusal.mock.calls).toEqual([
        [expect.objectContaining({ filePath: FROM, reason: 'changed' })], unmoved(), kept,
      ]);
    });

    it('takes an edit of its own text', async () => {
      await turn(() => edit(FROM, t => `${t}The tide is out.\n`));
      expect((await stored(FROM)).content).toBe(`${HARBOR}The tide is out.\n`);
      expect(refusal.mock.calls).toEqual([unmoved()]);
    });

    it('may be moved elsewhere, with a new document where it was, and nothing is told', async () => {
      await turn(async () => {
        await move(FROM, 'Notes/Harbor.md');
        await toolWrite('A second harbor.\n', FROM);
      });
      expect(await everything()).toEqual({
        [PLAN]: TEXT, 'Notes/Harbor.md': HARBOR, [FROM]: 'A second harbor.\n', [OTHER]: QUAY, [TO]: THEIRS,
      });
      expect(refusal).not.toHaveBeenCalled();
    });

    it('may be deleted, and nothing is told', async () => {
      await turn(async () => { await deleteDatabaseDocument(STORE, FROM); });
      expect(await everything()).toEqual({ [PLAN]: TEXT, [OTHER]: QUAY, [TO]: THEIRS });
      expect(refusal).not.toHaveBeenCalled();
    });
  });

  describe('deleted by somebody else during the turn (#1120)', () => {
    const lostNote = (over: object = {}) => [{
      chatId: 'chat-1', displayTitle: 'Harbor.md', filePath: FROM, mountPoint: STORE,
      reason: 'lost', movedTo: TO, hiddenFromCharacters: false, ...over,
    }];
    const folders = () => db.prepare('SELECT path FROM doc_mount_folders ORDER BY path').all().map((r: { path: string }) => r.path);
    const remove = async (relativePath = FROM) => expect(await deleteDatabaseDocument(STORE, relativePath)).toBe(true);
    /** The turn's work, then somebody else's, then the replay. */
    const turn = async (work: () => Promise<unknown>, meanwhile: () => Promise<unknown> = remove) => {
      const writes = await buffered(async () => { await work(); });
      await meanwhile();
      await apply(writes);
    };

    it('is at neither path, and the chat is told, with the rest of the turn saved', async () => {
      await turn(async () => {
        expect(await toolMove(FROM, TO)).toMatchObject({ success: true });
        await editPlan();
      });
      expect(await everything()).toEqual({ [PLAN]: EDITED, [OTHER]: QUAY });
      expect(refusal.mock.calls).toEqual([lostNote()]);
      expect(lost).not.toHaveBeenCalled();
    });

    it('leaves alone a new document made at its old path meanwhile', async () => {
      await turn(() => move(FROM, TO), async () => {
        await remove();
        await writeDatabaseDocument(STORE, FROM, THEIRS);
      });
      expect(await everything()).toEqual({ [PLAN]: TEXT, [FROM]: THEIRS, [OTHER]: QUAY });
      expect(refusal.mock.calls).toEqual([lostNote()]);
    });

    const night = () => edit(FROM, t => t.replace('night', 'noon'));
    it.each<[string, () => Promise<unknown>]>([
      ['before the move', async () => { await night(); await move(FROM, TO); }],
      ['after the move', async () => { await move(FROM, TO); await night(); }],
      ['before the first of two moves', async () => { await night(); await move(FROM, NEW); await move(FROM, TO); }],
    ])('is told of once when the turn edited it %s', async (_what, work) => {
      await turn(work);
      expect(await everything()).toEqual({ [PLAN]: TEXT, [OTHER]: QUAY });
      expect(refusal.mock.calls).toEqual([lostNote({ editLost: true })]);
    });

    it('is told of once, by its last destination, when it was moved twice', async () => {
      await turn(async () => { await move(FROM, NEW); await move(FROM, TO); });
      expect(refusal.mock.calls).toEqual([lostNote()]);
    });

    describe('and the turn wrote a new document at its old path (#1136)', () => {
      const SECOND = 'A second harbor.\n';
      const ELSEWHERE = 'Notes/Haven.md';
      const replace = async () => { await toolMove(FROM, TO); await toolWrite(SECOND, FROM); };

      it('has the new one saved, and is the only one told of', async () => {
        await turn(replace);
        expect(await everything()).toEqual({ [PLAN]: TEXT, [FROM]: SECOND, [OTHER]: QUAY });
        expect(refusal.mock.calls).toEqual([lostNote()]);
      });

      it('has the new one saved with a further rewrite of it', async () => {
        await turn(async () => { await replace(); await pause(); await toolWrite('A third harbor.\n', FROM); });
        expect((await stored(FROM)).content).toBe('A third harbor.\n');
        expect(refusal.mock.calls).toEqual([lostNote()]);
      });

      it.each<[string, () => Promise<unknown>, Record<string, string>]>([
        ['deleted', () => remove(FROM), {}],
        ['moved', () => move(FROM, ELSEWHERE), { [ELSEWHERE]: SECOND }],
      ])('has the new one %s where the turn did that to it later', async (_what, then, left) => {
        await turn(async () => { await replace(); await then(); });
        expect(await everything()).toEqual({ [PLAN]: TEXT, [OTHER]: QUAY, ...left });
        expect(refusal.mock.calls).toEqual([lostNote()]);
      });

      it('has the new one saved where somebody else moved the original instead', async () => {
        await turn(replace, () => move(FROM, ELSEWHERE));
        expect(await everything()).toEqual({ [PLAN]: TEXT, [FROM]: SECOND, [OTHER]: QUAY, [TO]: HARBOR });
        expect(refusal).not.toHaveBeenCalled();
      });

      it('has the new one saved where somebody else moved the original and took its destination', async () => {
        await turn(replace, async () => {
          await move(FROM, ELSEWHERE);
          await writeDatabaseDocument(STORE, TO, THEIRS);
        });
        expect(await everything()).toEqual({
          [PLAN]: TEXT, [FROM]: SECOND, [OTHER]: QUAY, [TO]: THEIRS, [ELSEWHERE]: HARBOR,
        });
        expect(refusal.mock.calls).toEqual([unmoved({ stillAt: ELSEWHERE })]);
      });

      it('has the new one refused where somebody else made another file there', async () => {
        await turn(replace, async () => {
          await remove();
          await writeDatabaseDocument(STORE, FROM, THEIRS);
        });
        expect(await everything()).toEqual({ [PLAN]: TEXT, [FROM]: THEIRS, [OTHER]: QUAY });
        expect(refusal.mock.calls).toEqual([lostNote(), [expect.objectContaining({ filePath: FROM, reason: 'changed' })]]);
      });

      it('has the new one saved where the turn had deleted the original', async () => {
        await turn(async () => { await remove(); await toolWrite(SECOND, FROM); });
        expect(await everything()).toEqual({ [PLAN]: TEXT, [FROM]: SECOND, [OTHER]: QUAY });
        expect(refusal).not.toHaveBeenCalled();
      });

      it('is not brought back by a rewrite of it made before the move', async () => {
        await turn(async () => { await toolWrite('Rewritten.\n', FROM); await move(FROM, TO); });
        expect(await everything()).toEqual({ [PLAN]: TEXT, [OTHER]: QUAY });
        expect(refusal.mock.calls).toEqual([lostNote({ editLost: true })]);
      });

      it('is not brought back by a rewrite of it after a rename in letter case', async () => {
        await turn(async () => { await move(FROM, 'Drafts/HARBOR.md'); await toolWrite('Rewritten.\n', FROM); });
        expect(await everything()).toEqual({ [PLAN]: TEXT, [OTHER]: QUAY });
        expect(refusal.mock.calls).toEqual([
          lostNote({ movedTo: 'Drafts/HARBOR.md' }), [expect.objectContaining({ filePath: FROM, reason: 'gone' })],
        ]);
      });

      it('is not brought back by a rewrite of it after it was moved away and back in letter case', async () => {
        await turn(async () => {
          expect(await toolMove(FROM, TO)).toMatchObject({ success: true });
          expect(await toolMove(FROM, 'Drafts/HARBOR.md')).toMatchObject({ success: true });
          await toolWrite('Rewritten.\n', FROM);
        });
        expect(await everything()).toEqual({ [PLAN]: TEXT, [OTHER]: QUAY });
        expect(refusal.mock.calls).toEqual([
          lostNote({ movedTo: 'Drafts/HARBOR.md' }), [expect.objectContaining({ filePath: FROM, reason: 'gone' })],
        ]);
      });

      it('has the new one saved when it was moved away, back in letter case, and away again', async () => {
        await turn(async () => {
          await toolMove(FROM, NEW);
          await toolMove(FROM, 'Drafts/HARBOR.md');
          await replace();
        });
        expect(await everything()).toEqual({ [PLAN]: TEXT, [FROM]: SECOND, [OTHER]: QUAY });
        expect(refusal.mock.calls).toEqual([lostNote()]);
      });
    });

    it.each<[string, boolean, () => Promise<unknown>]>([
      ['not edited', false, async () => { await move(FROM, TO); }],
      ['edited before the move', true, async () => { await night(); await move(FROM, TO); }],
      ['edited after the move', true, async () => { await move(FROM, TO); await night(); }],
    ])('is not said to have lost an edit made to the new document at its old path, when it was %s', async (_what, edited, work) => {
      await turn(async () => {
        await work();
        await toolWrite('A second harbor.\n', FROM);
        await edit(FROM, t => `${t}\nWith a line more.\n`);
      });
      expect((await stored(FROM)).content).toBe('A second harbor.\n\nWith a line more.\n');
      expect(refusal.mock.calls).toEqual([lostNote(edited ? { editLost: true } : {})]);
    });

    describe('with another file at its new path', () => {
      it.each<[string, string, () => Promise<unknown>, () => Promise<unknown>]>([
        ['the turn wrote there', 'A new harbor.\n', async () => { await toolMove(FROM, TO); await toolWrite('A new harbor.\n', TO); }, remove],
        ['the turn moved there', QUAY, async () => { await move(FROM, TO); await move(OTHER, TO); }, remove],
        ['somebody else put there', THEIRS, () => move(FROM, TO), async () => { await remove(); await writeDatabaseDocument(STORE, TO, THEIRS); }],
      ])('is told of without calling that path empty: one %s', async (_what, text, work, meanwhile) => {
        await turn(work, meanwhile);
        expect((await stored(TO)).content).toBe(text);
        expect(refusal.mock.calls).toEqual([lostNote({ newPathFilled: true })]);
      });

      it('does not mention one that is hidden from characters', async () => {
        await turn(() => move(FROM, TO), async () => {
          await remove();
          await writeDatabaseDocument(STORE, TO, `---\ncharacter_read: false\n---\n${THEIRS}`);
        });
        expect(refusal.mock.calls).toEqual([lostNote()]);
      });
    });

    it('is told of apart from an edit refused because another document is at its old path', async () => {
      await turn(async () => { await toolWrite('Rewritten.\n', FROM); await move(FROM, TO); }, async () => {
        await remove();
        await writeDatabaseDocument(STORE, FROM, THEIRS);
      });
      expect((await stored(FROM)).content).toBe(THEIRS);
      expect(refusal.mock.calls).toEqual([[expect.objectContaining({ filePath: FROM, reason: 'changed' })], lostNote()]);
    });

    it('is not told of when the turn deleted it too, after the move or before', async () => {
      await turn(async () => { await move(FROM, TO); await remove(); });
      const deletes = await buffered(() => remove(OTHER));
      const moves = await buffered(() => move(OTHER, TO));
      await remove(OTHER);
      await apply([...deletes, ...moves]);
      expect(await everything()).toEqual({ [PLAN]: TEXT });
      expect(refusal).not.toHaveBeenCalled();
    });

    it.each([
      ['its own front matter', FROM, TO, `---\ncharacter_read: false\n---\n${HARBOR}`],
      ['the folder it was in', 'Disguises/Mask.md', TO, HARBOR],
      ['the folder it was going to', FROM, 'Disguises/Harbor.md', HARBOR],
    ])('is not named when it is hidden from characters by %s', async (_what, from, to, text) => {
      await writeDatabaseDocument(STORE, from, text);
      await pause();
      await turn(() => move(from, to), () => remove(from));
      expect(refusal.mock.calls).toEqual([[expect.objectContaining({ reason: 'lost', hiddenFromCharacters: true })]]);
    });

    it('is not named when the turn itself had closed it to characters', async () => {
      await turn(async () => { await edit(FROM, t => `---\ncharacter_read: false\n---\n${t}`); await move(FROM, TO); });
      expect(refusal.mock.calls).toEqual([[expect.objectContaining({ reason: 'lost', hiddenFromCharacters: true })]]);
    });

    it('is gone, with nothing to tell, when the turn only deleted it', async () => {
      await turn(async () => { await remove(); await editPlan(); });
      expect(await everything()).toEqual({ [PLAN]: EDITED, [OTHER]: QUAY });
      expect(refusal).not.toHaveBeenCalled();
      expect(lost).not.toHaveBeenCalled();
    });

    it('keeps its entry in Document Mode at the old path', async () => {
      await repos.chatDocuments.openDocument(randomUUID(), {
        filePath: FROM, scope: 'document_store', mountPoint: STORE, displayTitle: 'Harbor.md',
      });
      const rows = () => mockMainDb.prepare('SELECT * FROM chat_documents').all();
      const before = rows();
      await turn(() => toolMove(FROM, TO));
      expect(rows()).toEqual(before);
      expect(before).toHaveLength(1);
      expect(refusal).toHaveBeenCalledTimes(1);
    });

    it('is passed over without a note in a folder-backed store', async () => {
      const writes = await buffered(() => move(FROM, TO));
      await remove();
      const { findById } = repos.docMountPoints;
      repos.docMountPoints.findById = async (id: string) => ({ ...(await findById(id)), mountType: 'filesystem' });
      await apply(writes);
      expect(refusal).not.toHaveBeenCalled();
    });

    it('is not told of when it was moved with its folder', async () => {
      await turn(() => moveDatabaseFolder(STORE, 'Drafts', 'Archive'));
      expect(paths()).toEqual(['Archive/Plan.md', 'Archive/Quay.md']);
      expect(refusal).not.toHaveBeenCalled();
    });

    it('does not take the other files out of a folder that was not moved', async () => {
      await turn(() => moveDatabaseFolder(STORE, 'Drafts', 'Archive'), async () => {
        await remove();
        await writeDatabaseDocument(STORE, 'Archive/Other.md', THEIRS);
      });
      expect(await everything()).toEqual({ [PLAN]: TEXT, [OTHER]: QUAY, 'Archive/Other.md': THEIRS });
      expect(refusal.mock.calls).toEqual([[expect.objectContaining({ reason: 'unmoved', isFolder: true })]]);
    });

    describe('and the folder made for it', () => {
      const DEEP = 'Archive/Old/Harbor.md';

      it('is not left behind empty, nor the folder around that', async () => {
        await turn(() => move(FROM, DEEP));
        expect(folders()).toEqual(['Drafts']);
      });

      it('stays when the turn put another file in it', async () => {
        await turn(async () => { await move(FROM, DEEP); await move(OTHER, 'Archive/Quay.md'); });
        expect(folders()).toEqual(['Archive', 'Drafts']);
        expect(paths()).toEqual(['Archive/Quay.md', PLAN]);
      });

      it('stays when it was there before, or somebody else made it meanwhile', async () => {
        await createDatabaseFolder(STORE, 'Archive');
        await turn(() => move(FROM, DEEP), async () => {
          await remove();
          await createDatabaseFolder(STORE, 'Archive/Old');
        });
        expect(folders()).toEqual(['Archive', 'Archive/Old', 'Drafts']);
      });

      it.each<[string, () => Promise<unknown>]>([
        ['before the move', async () => { await createDatabaseFolder(STORE, 'Archive'); await move(FROM, DEEP); }],
        ['after the move', async () => { await move(FROM, DEEP); await createDatabaseFolder(STORE, 'archive'); }],
      ])('stays when the turn had also made it for itself %s', async (_when, work) => {
        await turn(work);
        expect(folders()).toEqual(['Archive', 'Drafts']);
      });

      it('goes when two lost moves were to it', async () => {
        await turn(async () => { await move(FROM, DEEP); await move(OTHER, 'Archive/Old/Quay.md'); }, async () => {
          await remove();
          await remove(OTHER);
        });
        expect(folders()).toEqual(['Drafts']);
      });
    });
  });

  it('is passed over without a note in a folder-backed store, where the file has moved on disk', async () => {
    const writes = await buffered(async () => {
      await move(FROM, TO);
      await editPlan();
    });
    // The store's watcher has indexed the file at its new path.
    await writeDatabaseDocument(STORE, TO, HARBOR);
    const { findById } = repos.docMountPoints;
    repos.docMountPoints.findById = async (id: string) => ({ ...(await findById(id)), mountType: 'filesystem' });
    await apply(writes);
    expect((await stored()).content).toBe(EDITED);
    expect(refusal).not.toHaveBeenCalled();
    expect(lost).not.toHaveBeenCalled();
  });

  describe('open in Document Mode (#1115)', () => {
    const CHAT = randomUUID();
    const ELSEWHERE = randomUUID();
    const ctx = { chatId: CHAT, userId: 'user-1' } as never;
    /** A document open in a chat before the turn; its row's id. */
    const opened = async (filePath: string, chatId = CHAT): Promise<string> => (await repos.chatDocuments.openDocument(chatId, {
      filePath, scope: 'document_store', mountPoint: STORE, displayTitle: path.posix.basename(filePath),
    })).id;
    const rows = (): any[] => mockMainDb.prepare('SELECT * FROM chat_documents ORDER BY filePath, chatId').all();
    const entries = () => Object.fromEntries(rows().map(r => [r.id, r.filePath]));
    const openIn = async (chatId = CHAT) => (await getRepositories().chatDocuments.findOpenForChat(chatId))
      .map(r => r.filePath).sort();
    const toolOpen = async (relativePath: string, create = false) => {
      resolveAsAsked();
      expect(await handleOpenDocument({ path: relativePath, ...(create ? { create: true } : {}) } as never, ctx))
        .toMatchObject({ success: true });
    };
    const moved = async (from: string, to: string) => expect(await toolMove(from, to)).toMatchObject({ success: true });

    describe('on a file the turn deletes (#1151)', () => {
      const told = jest.mocked(postLibrarianDeleteAnnouncement);
      const ACTOR = randomUUID();
      const toolDelete = async (relativePath: string) => {
        resolveAsAsked();
        expect(await handleDeleteFile({ path: relativePath } as never, { ...(ctx as object), characterId: ACTOR } as never))
          .toMatchObject({ success: true });
      };
      const active = () => Object.fromEntries(rows().map(r => [r.id, !!r.isActive]));
      beforeEach(() => {
        repos.characters = { ...repos.characters, findById: async (id: string) => (id === ACTOR ? { id, name: 'Odalys' } : null) };
      });

      it('is closed in every chat once the delete is made, and the other chats are told who made it', async () => {
        const [mine, theirs, other] = [await opened(FROM), await opened(FROM, ELSEWHERE), await opened(OTHER, ELSEWHERE)];
        const writes = await buffered(() => toolDelete(FROM));
        expect(active()).toEqual({ [mine]: true, [theirs]: true, [other]: true });
        told.mockClear();
        await apply(writes, CHAT);
        expect(active()).toEqual({ [mine]: false, [theirs]: false, [other]: true });
        expect(told.mock.calls.map(([note]) => note)).toEqual([expect.objectContaining({
          chatId: ELSEWHERE, filePath: FROM, origin: { kind: 'by-character', characterName: 'Odalys' }, hiddenFromCharacters: false,
        })]);
      });

      it('is closed at its new path when the turn moved the file first, and without a word when a record goes', async () => {
        const [moved_, record] = [await opened(FROM, ELSEWHERE), await opened(OTHER, ELSEWHERE)];
        const writes = await buffered(async () => {
          await moved(FROM, TO);
          await toolDelete(FROM);
          await deleteDatabaseDocument(STORE, OTHER);
        });
        told.mockClear();
        await apply(writes, CHAT);
        expect(active()).toEqual({ [moved_]: false, [record]: false });
        expect(told.mock.calls.filter(([note]) => !note.hiddenFromCharacters).map(([note]) => note.filePath)).toEqual([TO]);
      });

      it('stays open when the turn wrote the path again, or when the delete was not saved', async () => {
        const mine = await opened(FROM);
        await apply(await buffered(async () => {
          await toolDelete(FROM);
          await toolWrite('A second harbor.\n', FROM);
        }), CHAT);
        expect(active()).toEqual({ [mine]: true });

        const writes = await buffered(() => toolDelete(FROM));
        const remove = jest.spyOn(repos.docMountFileLinks, 'deleteWithGC').mockRejectedValueOnce(new Error('disk full'));
        await apply(writes, CHAT);
        remove.mockRestore();
        expect(active()).toEqual({ [mine]: true });
      });

      it('stays open, and the file stays, when the delete was of what a move had copied and the file was saved since (S8.P2)', async () => {
        const mine = await opened(FROM);
        const removeWhatWasRead = async () => {
          const { id: linkId, fileId } = await getRepositories().docMountFileLinks.findByMountPointAndPath(STORE, FROM) as { id: string; fileId: string };
          expect(await deleteDatabaseDocument(STORE, FROM, undefined, { onlyIf: { linkId, fileId, descriptionUpdatedAt: null } })).toBe(true);
        };
        const writes = await buffered(async () => {
          await editPlan();
          await removeWhatWasRead();
        });
        await writeDatabaseDocument(STORE, FROM, THEIRS);
        await apply(writes, CHAT);
        expect((await stored(FROM)).content).toBe(THEIRS);
        expect((await stored()).content).toBe(EDITED);
        expect(active()).toEqual({ [mine]: true });

        // Renamed by somebody before the delete is applied: it stays there too.
        const late = await buffered(removeWhatWasRead);
        await moveDatabaseDocument(STORE, FROM, 'kept.md');
        await apply(late, CHAT);
        expect((await stored('kept.md')).content).toBe(THEIRS);
        await moveDatabaseDocument(STORE, 'kept.md', FROM);

        await apply(await buffered(removeWhatWasRead), CHAT);
        expect(paths()).not.toContain(FROM);
        expect(active()).toEqual({ [mine]: false });
      });
    });

    it('stays on the file it was opened on, and leaves the other file\'s own entries', async () => {
      await opened(FROM);
      await opened(TO);
      await opened(TO, ELSEWHERE);
      const before = rows();
      const writes = await buffered(async () => {
        await editPlan();
        await moved(FROM, TO);
      });
      await writeDatabaseDocument(STORE, TO, THEIRS);

      await apply(writes);

      expect(rows()).toEqual(before);
      expect(refusal.mock.calls).toEqual([unmoved()]);
      expect((await stored()).content).toBe(EDITED);
    });

    it('stays where the document is when the turn deleted it, wrote it again and moved that', async () => {
      await opened(FROM);
      const before = rows();
      const writes = await buffered(async () => {
        await deleteDatabaseDocument(STORE, FROM);
        await toolWrite('A second harbor.\n', FROM);
        await moved(FROM, TO);
      });
      await writeDatabaseDocument(STORE, TO, THEIRS);

      await apply(writes);

      expect(rows()).toEqual(before);
      expect((await stored(FROM)).content).toBe('A second harbor.\n');
      expect(refusal.mock.calls).toEqual([unmoved()]);
    });

    it('follows a move that is made, in every chat', async () => {
      const mine = await opened(FROM);
      const theirs = await opened(FROM, ELSEWHERE);
      await apply(await buffered(() => moved(FROM, TO)));
      expect(entries()).toEqual({ [mine]: TO, [theirs]: TO });
    });

    it('follows a move of a document opened in the same turn, and of a new one', async () => {
      await apply(await buffered(async () => {
        await toolOpen(OTHER);
        await toolOpen('Drafts/New.md', true);
        await moved(OTHER, TO);
        await moved('Drafts/New.md', NEW);
      }));
      expect(await openIn()).toEqual([TO, NEW]);
      expect(rows()).toHaveLength(2);
    });

    it('stays at the old path when it was opened in the same turn and the move was left out', async () => {
      const writes = await buffered(async () => {
        await toolOpen(FROM);
        await moved(FROM, TO);
      });
      await writeDatabaseDocument(STORE, TO, THEIRS);
      await apply(writes);
      expect(await openIn()).toEqual([FROM]);
    });

    it('is found at its new path for the rest of the turn, and can be closed there', async () => {
      await opened(FROM);
      await apply(await buffered(async () => {
        await toolOpen(OTHER);
        await moved(FROM, TO);
        await moved(OTHER, NEW);
        expect(await openIn()).toEqual([TO, NEW]);
        expect(await handleDocFocus({ path: TO, line: 1 } as never, ctx)).toMatchObject({ success: true });
        // The file is still seen at its old path, and may be sent on from there.
        await moved(FROM, 'Notes/Haven.md');
        expect(await openIn()).toEqual(['Notes/Haven.md', NEW]);
        for (const row of await getRepositories().chatDocuments.findOpenForChat(CHAT)) {
          await getRepositories().chatDocuments.closeDocumentById(CHAT, row.id);
        }
        expect(await openIn()).toEqual([]);
      }));
      expect(await openIn()).toEqual([]);
      expect(rows().map(r => r.filePath)).toEqual(['Notes/Haven.md']);
    });

    it('is told apart from a new document written and opened at its old path', async () => {
      const mine = await opened(FROM);
      await apply(await buffered(async () => {
        await moved(FROM, TO);
        await toolWrite('A second harbor.\n', FROM);
        await toolOpen(FROM);
        expect(await openIn()).toEqual([TO, FROM]);
        await moved(FROM, NEW);
        expect(await openIn()).toEqual([TO, NEW]);
      }));
      expect(await openIn()).toEqual([TO, NEW]);
      expect(entries()[mine]).toBe(TO);
      expect(await everything()).toMatchObject({ [TO]: HARBOR, [NEW]: 'A second harbor.\n' });
    });

    it('is closed for good when it was opened, moved, written and opened again at its new path', async () => {
      const close = async () => {
        const [row] = await getRepositories().chatDocuments.findOpenForChat(CHAT);
        await getRepositories().chatDocuments.closeDocumentById(CHAT, row.id);
        expect(await openIn()).toEqual([]);
      };
      const work = async () => {
        await toolOpen(FROM);
        await moved(FROM, TO);
        await toolWrite('The harbor by day.\n', TO);
        await toolOpen(TO);
        expect(await openIn()).toEqual([TO]);
        await close();
      };
      await apply(await buffered(work));
      expect(rows()).toEqual([]);
      expect((await stored(TO)).content).toBe('The harbor by day.\n');

      // The same with an entry that was there before the turn.
      await writeDatabaseDocument(STORE, 'Drafts/Haven.md', HARBOR);
      await opened('Drafts/Haven.md');
      await pause();
      await apply(await buffered(async () => {
        await moved('Drafts/Haven.md', NEW);
        await toolWrite('The haven by day.\n', NEW);
        await toolOpen(NEW);
        await close();
      }));
      expect(await openIn()).toEqual([]);
      expect(rows().map(r => r.filePath)).toEqual([NEW]);
    });

    it.each([
      ['that was open already', true],
      ['that was not open', false],
    ])('is open where the file went when the turn opens a file %s by its old path after moving it', async (_what, before) => {
      const mine = before ? await opened(FROM) : null;
      await apply(await buffered(async () => {
        await moved(FROM, TO);
        await toolOpen(FROM);
      }));
      expect(rows().map(r => [r.filePath, r.isActive])).toEqual([[TO, 1]]);
      if (mine) expect(rows()[0].id).toBe(mine);
    });

    it('is open where the file went by its old path too, after a new document was opened elsewhere or there', async () => {
      const LAST = 'Archive/Quay.md';
      await apply(await buffered(async () => {
        await moved(OTHER, LAST);
        await moved(FROM, TO);
        await toolWrite('A second harbor.\n', FROM);
        await toolOpen(FROM);
        await toolOpen(OTHER);
        await moved(FROM, NEW);
        await toolOpen(FROM);
      }));
      expect(await openIn()).toEqual([LAST, NEW]);
      expect(rows()).toHaveLength(2);
    });

    it('stays at the old path when it was opened there after a move that was left out', async () => {
      const writes = await buffered(async () => {
        await moved(FROM, TO);
        await toolOpen(FROM);
      });
      await writeDatabaseDocument(STORE, TO, THEIRS);
      await apply(writes);
      expect(rows().map(r => r.filePath)).toEqual([FROM]);
    });

    it.each([
      ['is made', false],
      ['is left out', true],
    ])('stays closed, where the user closed it, when the move %s', async (_what, taken) => {
      const mine = await opened(FROM);
      const theirs = await opened(FROM, ELSEWHERE);
      await repos.chatDocuments.closeDocumentById(CHAT, mine);
      const writes = await buffered(() => moved(FROM, TO));
      // Closed while the turn ran.
      await repos.chatDocuments.closeDocumentById(ELSEWHERE, theirs);
      if (taken) await writeDatabaseDocument(STORE, TO, THEIRS);
      await apply(writes);
      expect(entries()).toEqual({ [mine]: taken ? FROM : TO, [theirs]: taken ? FROM : TO });
      expect(rows().map(r => r.isActive)).toEqual([0, 0]);
    });

    describe('when somebody else had moved the file first (#1136)', () => {
      const AWAY = 'Notes/Haven.md';
      const openRows = () => rows().filter(r => r.isActive).map(r => r.filePath);

      it.each<[string, () => Promise<void>]>([
        ['after moving it', async () => { await moved(FROM, TO); await toolOpen(FROM); }],
        ['before moving it', async () => { await toolOpen(FROM); await moved(FROM, TO); }],
        ['between two moves', async () => { await moved(FROM, NEW); await toolOpen(FROM); await moved(FROM, TO); }],
        ['twice', async () => { await toolOpen(FROM); await moved(FROM, TO); await toolOpen(FROM); }],
      ])('is open where the turn moved it, when the turn opened it by its old path %s', async (_what, work) => {
        const writes = await buffered(work);
        await move(FROM, AWAY);
        await apply(writes);
        expect(rows().map(r => [r.filePath, r.displayTitle, r.isActive])).toEqual([[TO, 'Harbor.md', 1]]);
      });

      it('is open where somebody else put it, when the turn\'s move was left out', async () => {
        const writes = await buffered(async () => { await moved(FROM, TO); await toolOpen(FROM); });
        await move(FROM, AWAY);
        await writeDatabaseDocument(STORE, TO, THEIRS);
        await apply(writes);
        expect(openRows()).toEqual([AWAY]);
      });

      it('keeps the one entry the chat had', async () => {
        const mine = await opened(FROM);
        const writes = await buffered(async () => { await moved(FROM, TO); await toolOpen(FROM); });
        await move(FROM, AWAY);
        await repos.chatDocuments.update(mine, { filePath: AWAY });
        await apply(writes);
        expect(entries()).toEqual({ [mine]: TO });
      });

      it.each<[string, (id: string) => Promise<unknown>]>([
        ['by its entry', id => getRepositories().chatDocuments.closeDocumentById(CHAT, id)],
        ['with all that was open', () => getRepositories().chatDocuments.closeDocument(CHAT)],
      ])('stays closed when the turn closed it again %s', async (_what, close) => {
        const mine = await opened(FROM);
        const writes = await buffered(async () => {
          await moved(FROM, TO);
          await toolOpen(FROM);
          await close(mine);
        });
        await move(FROM, AWAY);
        await repos.chatDocuments.update(mine, { filePath: AWAY });
        await apply(writes);
        expect(openRows()).toEqual([]);
      });

      it('leaves alone the entries of another file that is at the old path now', async () => {
        const writes = await buffered(async () => { await moved(FROM, TO); await toolOpen(FROM); });
        await move(FROM, AWAY);
        await writeDatabaseDocument(STORE, FROM, THEIRS);
        const theirs = await opened(FROM, ELSEWHERE);
        await apply(writes);
        expect(entries()[theirs]).toBe(FROM);
        expect(await openIn()).toEqual([TO]);

        // The same where it is this chat that has the other file open.
        await repos.chatDocuments.closeDocument(CHAT);
        await writeDatabaseDocument(STORE, OTHER, QUAY);
        await pause();
        const again = await buffered(async () => { await moved(OTHER, NEW); await toolOpen(OTHER); });
        await move(OTHER, 'Notes/Pier.md');
        await writeDatabaseDocument(STORE, OTHER, THEIRS);
        const mine = await opened(OTHER);
        await apply(again);
        expect(entries()[mine]).toBe(OTHER);
      });

      it('is told apart from a new document the turn wrote and opened at the old path', async () => {
        const writes = await buffered(async () => {
          await toolOpen(FROM);
          await moved(FROM, TO);
          await toolWrite('A second harbor.\n', FROM);
          await toolOpen(FROM);
        });
        await move(FROM, AWAY);
        await apply(writes);
        expect((await stored(FROM)).content).toBe('A second harbor.\n');
        expect((await openIn())).toEqual([TO, FROM]);
      });
    });

    it('stays closed when the turn opens a new document where it was', async () => {
      const mine = await opened(FROM);
      await repos.chatDocuments.closeDocumentById(CHAT, mine);
      await apply(await buffered(async () => {
        await moved(FROM, TO);
        await toolWrite('A second harbor.\n', FROM);
        await toolOpen(FROM);
      }));
      expect(entries()[mine]).toBe(TO);
      expect(await openIn()).toEqual([FROM]);
    });

    it('is recorded with the chat, not after the files, when the turn opens a document and moves one', async () => {
      const work = async () => {
        await toolOpen(OTHER);
        await moved(FROM, TO);
        await toolOpen(PLAN);
        await toolOpen('Notes/Fresh.md', true);
      };
      const opens = [OTHER, PLAN, 'Notes/Fresh.md'].sort();
      const writes = await buffered(work);
      const { moveLink } = DocMountFileLinksRepository.prototype;
      let already: string[] = [];
      jest.spyOn(repos.docMountFileLinks, 'moveLink').mockImplementation(async function (this: any, ...args: unknown[]) {
        already = rows().map(r => r.filePath).sort();
        return (moveLink as any).apply(this, args);
      });
      await apply(writes);
      expect(already).toEqual(opens);
      expect(await openIn()).toEqual(opens);
    });

    it('fails the turn, with no file moved, when an open cannot be recorded', async () => {
      const writes = await buffered(async () => {
        await moved(FROM, TO);
        await toolOpen(OTHER);
      });
      jest.spyOn(repos.chatDocuments, 'openDocument').mockRejectedValueOnce(new Error('disk full'));
      await expect(apply(writes)).rejects.toThrow('disk full');
      expect(paths()).toContain(FROM);
      expect(paths()).not.toContain(TO);
    });

    it('does not keep the turn from being saved when the moved files cannot be looked up', async () => {
      await opened(FROM);
      const writes = await buffered(async () => {
        await toolOpen(OTHER);
        await moved(FROM, TO);
        await toolOpen(PLAN);
      });
      jest.spyOn(repos.docMountFileLinks, 'findByIdWithContent').mockRejectedValueOnce(new Error('disk full'));
      await apply(writes);
      expect(await openIn()).toEqual([TO, OTHER, PLAN].sort());
    });

    it('goes to where an earlier move of the turn put the file, when only the later one is left out', async () => {
      const FIRST = 'Notes/Haven.md';
      const mine = await opened(FROM);
      const theirs = await opened(TO);
      const elsewhere = await opened(FROM, ELSEWHERE);
      const writes = await buffered(async () => {
        await moved(FROM, FIRST);
        await moved(FROM, TO);
      });
      await writeDatabaseDocument(STORE, TO, THEIRS);

      await apply(writes);

      expect(await everything()).toEqual({ [PLAN]: TEXT, [FIRST]: HARBOR, [OTHER]: QUAY, [TO]: THEIRS });
      expect(entries()).toEqual({ [mine]: FIRST, [theirs]: TO, [elsewhere]: FIRST });
      expect(rows().find(r => r.id === mine).displayTitle).toBe('Haven.md');
      expect(refusal.mock.calls).toEqual([unmoved({ stillAt: FIRST })]);
    });

    it('follows the later move when only the earlier one is left out', async () => {
      const LAST = 'Notes/Haven.md';
      await opened(FROM);
      const writes = await buffered(async () => {
        await moved(FROM, TO);
        await moved(FROM, LAST);
      });
      await writeDatabaseDocument(STORE, TO, THEIRS);
      await apply(writes);
      expect(await openIn()).toEqual([LAST]);
      expect(refusal).not.toHaveBeenCalled();
    });

    it('stays when nothing of the turn could be saved, with what else the turn opened', async () => {
      await opened(FROM);
      const writes = await buffered(async () => {
        await moved(FROM, TO);
        await toolOpen(OTHER);
      });
      jest.spyOn(repos.docMountFileLinks, 'moveLink').mockRejectedValueOnce(new Error('disk full'));
      await apply(writes);
      expect(await openIn()).toEqual([FROM, OTHER]);
    });

    it.each([
      ['stays with its folder when that was not moved', true, [FROM]],
      ['follows its folder when that was moved', false, [TO]],
    ])('%s', async (_what, taken, expected) => {
      await opened(FROM);
      const writes = await buffered(async () => {
        resolveAsAsked();
        expect(await handleMoveFolder({ path: 'Drafts', new_path: 'Archive' } as never, ctx)).toMatchObject({ success: true });
        expect(await openIn()).toEqual([TO]);
      });
      if (taken) await writeDatabaseDocument(STORE, 'Archive/Other.md', THEIRS);
      await apply(writes);
      expect(await openIn()).toEqual(expected);
    });

    it('follows a file of a folder-backed store at once, one opened in the same turn too', async () => {
      const { findById } = repos.docMountPoints;
      repos.docMountPoints.findById = async (id: string) => ({ ...(await findById(id)), mountType: 'filesystem' });
      const stored = await opened(FROM);
      const sweep = (from: string, to: string) => sweepChatDocumentsAfterMove({
        scope: 'document_store', mountPoint: STORE, mountPointId: STORE, oldFilePath: from, newFilePath: to,
      });
      await apply(await buffered(async () => {
        await getRepositories().chatDocuments.openDocument(CHAT, {
          filePath: OTHER, scope: 'document_store', mountPoint: STORE, displayTitle: 'Quay.md',
        });
        await sweep(FROM, TO);
        await sweep(TO, 'Notes/Haven.md');
        await sweep(OTHER, NEW);
      }));
      expect(await openIn()).toEqual(['Notes/Haven.md', NEW]);
      expect(entries()[stored]).toBe('Notes/Haven.md');
    });
  });

  it('has the chat told, once, when the store refuses the whole turn', async () => {
    const writes = await buffered(async () => {
      await editPlan();
      await move(FROM, TO);
    });
    jest.spyOn(repos.docMountFileLinks, 'moveLink').mockRejectedValue(new Error('disk full'));
    await apply(writes);
    expect(await everything()).toEqual({ [PLAN]: TEXT, [FROM]: HARBOR, [OTHER]: QUAY });
    expect(lost.mock.calls).toEqual([[{ chatId: 'chat-1' }]]);

    await applyWritesUnsafe('job-sweep', writes, 'AUTONOMOUS_ROOM_TURN');
    expect(lost).toHaveBeenCalledTimes(1);
  });

  describe('with its folder', () => {
    const folderNote = [expect.objectContaining({ filePath: 'Archive', reason: 'unmoved', stillAt: 'Drafts', isFolder: true })];

    it('stays, with all that is in the folder, when another folder is at the new name', async () => {
      await writeDatabaseDocument(STORE, 'Drafts/Old/Deep.md', 'Deep.\n');
      const before = await everything();
      const writes = await buffered(async () => {
        await moveDatabaseFolder(STORE, 'Drafts', 'Archive');
        await toolWrite('High at noon.\n', NEW);
      });
      await writeDatabaseDocument(STORE, 'Archive/Other.md', THEIRS);

      await apply(writes);

      expect(await everything()).toEqual({ ...before, 'Archive/Other.md': THEIRS, [NEW]: 'High at noon.\n' });
      expect(db.prepare('SELECT path FROM doc_mount_folders ORDER BY path').all().map((r: { path: string }) => r.path))
        .toEqual(['Archive', 'Drafts', 'Drafts/Old', 'Notes']);
      expect(refusal.mock.calls).toEqual([folderNote]);
    });

    it('stays when the turn itself had made a folder there', async () => {
      const before = await everything();
      await apply(await buffered(async () => {
        await toolWrite(THEIRS, 'Archive/Other.md');
        await moveDatabaseFolder(STORE, 'Drafts', 'Archive');
      }));
      expect(await everything()).toEqual({ ...before, 'Archive/Other.md': THEIRS });
      expect(refusal.mock.calls).toEqual([folderNote]);
    });

    it('stays, with all that is in it, when a file of it cannot be moved', async () => {
      const before = await everything();
      const writes = await buffered(() => moveDatabaseFolder(STORE, 'Drafts', 'Old/Archive'));
      expect(paths()).toEqual([FROM, PLAN, OTHER]);
      db.exec(`CREATE TRIGGER refuse_move BEFORE UPDATE OF relativePath ON doc_mount_file_links
        WHEN (SELECT COUNT(*) FROM doc_mount_file_links WHERE relativePath LIKE 'Old/%') = 2
        BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`);
      await apply(writes);
      expect(await everything()).toEqual(before);
      expect(db.prepare('SELECT path FROM doc_mount_folders').all()).toEqual([{ path: 'Drafts' }]);
      expect(lost).toHaveBeenCalledTimes(1);
      db.exec('DROP TRIGGER refuse_move');
      await apply(writes);
      expect(paths()).toEqual(['Old/Archive/Harbor.md', 'Old/Archive/Plan.md', 'Old/Archive/Quay.md']);
    });

    it('is at its new path for the rest of the turn, and so is each file and folder in it', async () => {
      await writeDatabaseDocument(STORE, 'Drafts/Old/Deep.md', 'Deep.\n');
      await buffered(async () => {
        await moveDatabaseFolder(STORE, 'Drafts', 'Archive');
        for (const at of [FROM, 'Drafts/Old/Deep.md']) await expect(assertRoomInStore(STORE, at, 'folder')).resolves.toBeUndefined();
        for (const at of ['Drafts', 'Drafts/Old']) await expect(assertRoomInStore(STORE, at, 'file')).resolves.toBeUndefined();
        for (const at of ['Archive/Harbor.md', 'Archive/Old/Deep.md']) {
          await expect(assertRoomInStore(STORE, at, 'folder')).rejects.toMatchObject({ noRoom: 'file-there' });
        }
        for (const at of ['Archive', 'Archive/Old']) await expect(assertRoomInStore(STORE, at, 'file')).rejects.toMatchObject({ noRoom: 'folder-there' });
      });
    });

    it('moves where the new name is free, or only changes its letter case', async () => {
      await apply(await buffered(() => moveDatabaseFolder(STORE, 'Drafts', 'DRAFTS')));
      await apply(await buffered(() => moveDatabaseFolder(STORE, 'DRAFTS', 'Archive')));
      expect(paths()).toEqual(['Archive/Harbor.md', 'Archive/Plan.md', 'Archive/Quay.md']);
      expect(refusal).not.toHaveBeenCalled();
    });
  });
});
