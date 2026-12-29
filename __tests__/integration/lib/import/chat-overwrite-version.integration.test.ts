/**
 * A chat made again under the id it had goes on from the transcript version it
 * had (refactor 5.1, S7.P11, L116), also when it was deleted before the restore
 * that brings it back, and nothing here says what it was (S7.P33, L356). An open Salon tab hands the server the
 * version it last saw and drops an answer with a lower one, so a chat that an
 * import or a restore replaced must never start its count again. A real
 * instance and the real transcript route.
 */

// A chat that is imported or restored is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// What another request does while the wipe waits on the disk, just before it empties the tables.
let whileTheWipeWaits: (() => Promise<unknown>) | null = null;
jest.mock('@/lib/characters/archive-bundles', () => {
  const actual = jest.requireActual('@/lib/characters/archive-bundles');
  return {
    ...actual,
    listArchiveBundles: async (...args: unknown[]) => {
      const bundles = await actual.listArchiveBundles(...args);
      const act = whileTheWipeWaits;
      whileTheWipeWaits = null;
      await act?.();
      return bundles;
    },
  };
});
// ES modules the transcript route's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({
  renderMarkdownHtml: async (content: string) => content,
  markdownFallbackHtml: (content: string) => content,
}));

import fs from 'fs';

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getServerSession } from '@/lib/auth/session';
import { createBackup } from '@/lib/backup/backup-service';
import { deleteAllUserData } from '@/lib/backup/restore/delete-service';
import { restore } from '@/lib/backup/restore/restore';
import { withJobsSuspended } from '@/lib/background-jobs/suspension';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { startupState } from '@/lib/startup/startup-state';
import { GET as messagesGet } from '@/server/routes/v1/messages/route';

let instance: RealInstance | undefined;
const chats = () => getRepositories().chats;

const say = (chatId: string, content: string) => chats().addMessage(chatId, {
  id: crypto.randomUUID(), type: 'message', role: 'USER', content, attachments: [], createdAt: new Date().toISOString(),
} as never);
const exportOf = async (id: string): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'chats', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as any);
const overwriteWith = (file: unknown) => executeImport(
  SINGLE_USER_ID, file as any, { conflictStrategy: 'overwrite', includeMemories: false, includeRelatedEntities: false } as any,
);
/** What the open tab asks after a hint, handing back the version it last saw. */
async function readAsTab(chatId: string, knownVersion: number): Promise<any> {
  const response = await messagesGet(
    new Request(`http://localhost:3000/api/v1/messages?chatId=${chatId}&action=transcript&knownVersion=${knownVersion}`),
  );
  expect(response.status).toBe(200);
  const body = await response.json() as any;
  return body.data ?? body;
}
const wordsOf = (answer: any) => answer.messages.map((message: any) => message.content);

/** A chat of two exported lines and `since` more, and the version a tab showing them all holds. */
async function openChat(title: string, since: number) {
  const { id } = await chats().create({ title } as never);
  await say(id, 'The first line.');
  await say(id, 'The second line.');
  const file = await exportOf(id);
  for (let n = 0; n < since; n++) await say(id, `Said since, ${n}.`);
  return { id, file, seen: await chats().getTranscriptVersion(id) };
}

beforeAll(async () => {
  instance = await startRealInstance('chat-overwrite-version');
  if (!(await getRepositories().users.findById(SINGLE_USER_ID))) {
    await getRepositories().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
}, 240_000);
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => { await instance?.stop(); });

describe('L116: a chat an import replaced while it was open in a tab', () => {
  // None since the export: the replay used to end on the very number the tab holds.
  it.each([0, 5])('has a higher version than before, and is read in full (%s lines since the export)', async (since) => {
    const { id, file, seen } = await openChat(`The Open Ledger ${since}`, since);
    file.data.chats[0].messages[1].content = 'The second line, as the file has it.';

    expect(await overwriteWith(file)).toMatchObject({ success: true, warnings: [], imported: { chats: 1, messages: 2 } });

    expect(await chats().getTranscriptVersion(id)).toBeGreaterThan(seen);
    const answer = await readAsTab(id, seen);
    expect(answer).toMatchObject({ unchanged: false });
    expect(answer.version).toBeGreaterThan(seen);
    expect(wordsOf(answer)).toEqual(['The first line.', 'The second line, as the file has it.']);

    // The next line is news to the tab too.
    await say(id, 'And so to bed.');
    const next = await readAsTab(id, answer.version);
    expect(next.unchanged).toBe(false);
    expect(next.version).toBeGreaterThan(answer.version);
  });

  it('has a higher version though the file holds no lines', async () => {
    const { id, file, seen } = await openChat('The Blank Ledger', 1);
    file.data.chats[0].messages = [];
    expect(await overwriteWith(file)).toMatchObject({ success: true, warnings: [] });
    expect(await chats().getTranscriptVersion(id)).toBeGreaterThan(seen);
  });

  it('is not replaced when its version cannot be read', async () => {
    const { id, file, seen } = await openChat('The Unread Ledger', 1);
    // As the repository's own read fails: it throws only in the strict scope, and answers 0 outside it.
    const failing = jest.spyOn(chats(), 'getTranscriptVersion').mockImplementation(async () => {
      if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
      return 0;
    });
    const result = await overwriteWith(file);
    expect(failing).toHaveBeenCalled();
    failing.mockRestore();
    expect(result.imported.chats).toBe(0);
    expect(result.warnings).toEqual([expect.stringContaining('The Unread Ledger')]);
    expect(getRawDatabase()!.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE chatId = ?').get(id)).toEqual({ n: 3 });
    expect(await chats().getTranscriptVersion(id)).toBe(seen);
  });
});

describe('L116: a chat a Replace restore brought back', () => {
  // `inTheGap`: lines posted after the restore has begun and before the wipe.
  // One used to bring the restored chat to the very number the tab holds, more to a lower one.
  it.each([0, 1, 3])('has a higher version than the one it replaced (%s lines posted as the wipe begins)', async (inTheGap) => {
    const { id } = await openChat(`The Restored Ledger ${inTheGap}`, 0);
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    try {
      for (let n = 0; n < 4; n++) await say(id, `Said since the backup, ${n}.`);
      let seen = await chats().getTranscriptVersion(id);
      whileTheWipeWaits = async () => {
        for (let n = 0; n < inTheGap; n++) await say(id, `Said as the wipe begins, ${n}.`);
        seen = await chats().getTranscriptVersion(id);
      };
      await restore(zipPath, { mode: 'replace' });
      expect(whileTheWipeWaits).toBeNull();
      const answer = await readAsTab(id, seen);
      expect(answer.unchanged).toBe(false);
      expect(answer.version).toBeGreaterThan(seen);
      expect(wordsOf(answer)).toEqual(['The first line.', 'The second line.']);
    } finally {
      whileTheWipeWaits = null;
      fs.rmSync(zipPath, { force: true });
    }
  }, 240_000);

  it('is restored all the same when the versions cannot be read, and still has a higher one', async () => {
    const { id } = await openChat('The Illegible Ledger', 0);
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    for (let n = 0; n < 4; n++) await say(id, `Said since the backup, ${n}.`);
    const seen = await chats().getTranscriptVersion(id);
    const real = getRawDatabase()!;
    const prepare = real.prepare.bind(real);
    let asked = 0;
    const failing = jest.spyOn(real, 'prepare').mockImplementation(((sql: string) => {
      if (/SELECT "id", "transcriptVersion"/.test(sql)) { asked++; throw new Error('disk I/O error'); }
      return prepare(sql);
    }) as never);
    try {
      await restore(zipPath, { mode: 'replace' });
      expect(asked).toBe(1);
      const answer = await readAsTab(id, seen);
      expect(wordsOf(answer)).toEqual(['The first line.', 'The second line.']);
      expect(answer.version).toBeGreaterThan(seen);
    } finally {
      failing.mockRestore();
      fs.rmSync(zipPath, { force: true });
    }
  }, 240_000);
});

describe('L356: a chat deleted first, and brought back by a Replace restore later', () => {
  it.each<[string, (id: string) => Promise<unknown>]>([
    ['the chat was deleted', (id) => chats().delete(id)],
    ['all data was deleted', () => withJobsSuspended('delete-data', () => deleteAllUserData())],
  ])('has a higher version than a tab still holds, each time: %s', async (_how, remove) => {
    const { id } = await openChat('The Resurrected Ledger', 0);
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    try {
      for (let time = 0; time < 2; time++) {
        for (let n = 0; n < 4; n++) await say(id, `Said since the backup, ${n}.`);
        const seen = await chats().getTranscriptVersion(id);
        await remove(id);
        expect(await chats().findById(id)).toBeNull();
        await restore(zipPath, { mode: 'replace' });
        const answer = await readAsTab(id, seen);
        expect(answer.version).toBeGreaterThan(seen);
        expect(wordsOf(answer)).toEqual(['The first line.', 'The second line.']);
      }
      // A tab that holds the very number the count would start again at is not told that nothing changed.
      expect((await readAsTab(id, 1)).unchanged).toBe(false);
    } finally {
      fs.rmSync(zipPath, { force: true });
    }
  }, 240_000);
});
