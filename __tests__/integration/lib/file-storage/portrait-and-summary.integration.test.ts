/**
 * A character's portrait and a chat's summary in a vault are stored before the
 * ones they replace are removed (S8.P5). Both writers deleted first, so a write
 * that failed left the character with neither.
 *
 * On a real store. A failure is a trigger, so the statement fails inside the
 * writer's own transaction, as a full disk would make it.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/file-storage/conversation-summary-vault-bridge');
// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { strictRepositoryFailuresActive } from '@/lib/database/repositories/strict-failures';
import { writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge';
import {
  disambiguatedSummaryFileName,
  removeConversationSummariesFromVaults,
  writeConversationSummaryToVaults,
} from '@/lib/file-storage/conversation-summary-vault-bridge';
import { readStoredFileBytes } from '@/lib/files/stored-file-ref';
import { logger } from '@/lib/logger';
import { readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import { syncConversationSummaryTitles } from '@/lib/startup/sync-conversation-summary-titles';

let instance: RealInstance;
let characterId: string;
let vault: string;
const repos = () => getRepositories();
const links = () => repos().docMountFileLinks;
const db = () => getRawMountIndexDatabase()!;

/** Run `act` while every insert into `table`, or every delete from it, fails. */
async function whileFailing<T>(what: 'INSERT' | 'DELETE', table: string, act: () => Promise<T>): Promise<T> {
  db().exec(`CREATE TEMP TRIGGER disk_full BEFORE ${what} ON ${table} BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
  try {
    return await act();
  } finally {
    db().exec('DROP TRIGGER disk_full');
  }
}
const whileInsertsFail = <T>(table: string, act: () => Promise<T>) => whileFailing('INSERT', table, act);

/** What a repository read does when it fails: nothing to an ordinary caller, an error to a strict one. */
const failedRead = async () => {
  if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
  return null;
};

const pathsUnder = async (folder: string) =>
  (await links().findByMountPointId(vault)).map((l) => l.relativePath).filter((p) => p.startsWith(`${folder}/`)).sort();

beforeAll(async () => { instance = await startRealInstance('portrait-and-summary'); }, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(async () => {
  characterId = (await repos().characters.create({ name: 'Ottoline' } as never)).id;
  vault = (await repos().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!;
});
afterEach(() => { jest.restoreAllMocks(); });

describe('the main portrait', () => {
  const PORTRAIT = 'images/avatar.webp';
  const png = (red: number) =>
    sharp({ create: { width: 8, height: 8, channels: 3, background: { r: red, g: 40, b: 90 } } }).png().toBuffer();
  const setPortrait = async (red: number, more: object = {}) => writeCharacterAvatarToVault({
    characterId, kind: 'main', filename: 'ottoline.png', content: await png(red), contentType: 'image/png', ...more,
  });
  const shaOf = async (linkId: string) => {
    const link = await links().findByIdWithContent(linkId);
    return link && (await readStoredFileBytes(link)) ? link.sha256 : null;
  };

  it('is still there when the new one cannot be stored', async () => {
    const first = await setPortrait(10);
    await expect(whileInsertsFail('doc_mount_blobs', () => setPortrait(200))).rejects.toThrow('database or disk is full');

    expect(await shaOf(first.linkId)).toBe(first.sha256);
    expect(await pathsUnder('images')).toEqual([PORTRAIT]);
  }, 240_000);

  it('is still there when the record of the new one cannot be stored', async () => {
    const meta = { category: 'AVATAR' as const, source: 'UPLOADED' as const, tags: [] };
    const first = await setPortrait(11, { meta });
    await expect(whileInsertsFail('doc_mount_link_meta', () => setPortrait(201, { meta }))).rejects.toThrow('database or disk is full');

    expect(await shaOf(first.linkId)).toBe(first.sha256);
    expect((await links().findByMountPointAndPath(vault, PORTRAIT))?.id).toBe(first.linkId);
  }, 240_000);

  it('stays closed to characters when the one it replaces was', async () => {
    const first = await setPortrait(12);
    db().prepare('UPDATE doc_mount_file_links SET allowCharacterRead = 0, allowEmbed = 0 WHERE id = ?').run(first.linkId);
    const second = await setPortrait(202);

    expect(await links().findByIdWithContent(second.linkId)).toMatchObject({ allowCharacterRead: false, allowEmbed: false, allowCharacterWrite: true });
  }, 240_000);

  it('gets a new id, its own record and no caption, and the old one goes with its bytes', async () => {
    const subject = randomUUID();
    const first = await setPortrait(13, { description: 'In the blue hat.' });
    const second = await setPortrait(203, { meta: { category: 'AVATAR', source: 'UPLOADED', tags: [] }, subjects: [subject] });

    expect(second.linkId).not.toBe(first.linkId);
    expect(second.sha256).not.toBe(first.sha256);
    expect(await shaOf(second.linkId)).toBe(second.sha256);
    expect((await links().findByIdWithContent(second.linkId))?.description).toBe('');
    expect((await repos().docMountLinkMeta.findByLinkIds([second.linkId])).get(second.linkId)?.category).toBe('AVATAR');
    expect((await repos().docMountLinkMeta.findSubjectsByLinkIds([second.linkId])).get(second.linkId)).toEqual([subject]);
    expect(await links().findByIdWithContent(first.linkId)).toBeNull();
    expect(db().prepare('SELECT 1 FROM doc_mount_blobs WHERE id = ?').get(first.blobId)).toBeUndefined();
    expect(await pathsUnder('images')).toEqual([PORTRAIT]);
  }, 240_000);

  it('is stored whole when it is the same picture again', async () => {
    const first = await setPortrait(14);
    const again = await setPortrait(14);

    expect(again.linkId).not.toBe(first.linkId);
    expect(await shaOf(again.linkId)).toBe(first.sha256);
    expect(db().prepare('SELECT 1 FROM doc_mount_blobs WHERE id = ?').get(again.blobId)).toBeDefined();
  }, 240_000);

  it('leaves the old picture to a hard link of it', async () => {
    const first = await setPortrait(15);
    const kept = await links().addLinkAt(first.linkId, { mountPointId: vault, relativePath: 'photos/kept.webp', fileName: 'kept.webp', folderId: null }) as string;
    await setPortrait(204);

    expect(await shaOf(kept)).toBe(first.sha256);
  }, 240_000);
});

describe('the summary of a conversation', () => {
  const FOLDER = 'Conversation Summaries';
  const summarize = (chatId: string, chatTitle: string, summary: string) => writeConversationSummaryToVaults({
    chatId, chatTitle, summary, summaryGeneration: 1, participantCharacterIds: [characterId], messageCount: 2,
    firstMessageAt: null, lastMessageAt: null, updatedAt: '2026-12-28T12:00:00.000Z',
  });
  const read = (name: string) => readDatabaseDocumentIfExists(vault, `${FOLDER}/${name}`);
  const summaries = async () => (await pathsUnder(FOLDER)).map((p) => p.slice(FOLDER.length + 1));

  it.each([
    ['the same title', 'The Regatta'],
    ['a new title', 'The Lost Oar'],
  ])('is still there when the next one cannot be stored, under %s', async (_what, nextTitle) => {
    const chat = randomUUID();
    await summarize(chat, 'The Regatta', 'They rowed.');
    await whileInsertsFail('doc_mount_documents', () => summarize(chat, nextTitle, 'They rowed, and lost an oar.'));

    expect(await summaries()).toEqual(['The Regatta.md']);
    expect(await read('The Regatta.md')).toContain('They rowed.');
  }, 240_000);

  it('keeps its plain name when the title has not changed, in whatever letter case', async () => {
    const chat = randomUUID();
    await summarize(chat, 'The Regatta', 'They rowed.');
    await summarize(chat, 'The Regatta', 'They won.');
    expect(await summaries()).toEqual(['The Regatta.md']);
    await summarize(chat, 'The REGATTA', 'They won a cup.');

    expect(await summaries()).toHaveLength(1);
    expect((await summaries())[0].toLowerCase()).toBe('the regatta.md');
    expect(await read('The Regatta.md')).toContain('They won a cup.');
  }, 240_000);

  it('takes the name of a new title, and the file under the old one goes', async () => {
    const chat = randomUUID();
    await summarize(chat, 'The Regatta', 'They rowed.');
    await summarize(chat, 'The Lost Oar', 'They drifted.');

    expect(await summaries()).toEqual(['The Lost Oar.md']);
  }, 240_000);

  it('leaves alone the summary of another conversation with the same title', async () => {
    const [one, two] = [randomUUID(), randomUUID()];
    await summarize(one, 'The Regatta', 'They rowed.');
    await summarize(two, 'The Regatta', 'They sailed.');
    await summarize(two, 'The Regatta', 'They sailed home.');

    expect(await summaries()).toEqual([disambiguatedSummaryFileName(two, 'The Regatta'), 'The Regatta.md']);
    expect(await read('The Regatta.md')).toContain('They rowed.');
  }, 240_000);

  it('does not take the name of another conversation that is summarized at the same moment', async () => {
    const [one, two] = [randomUUID(), randomUUID()];
    await Promise.all([summarize(one, 'The Regatta', 'They rowed.'), summarize(two, 'The Regatta', 'They sailed.')]);

    expect(await summaries()).toHaveLength(2);
  }, 240_000);

  it('leaves one file when one conversation is summarized twice at the same moment', async () => {
    const chat = randomUUID();
    await Promise.all([summarize(chat, 'The Regatta', 'They rowed.'), summarize(chat, 'The Lost Oar', 'They drifted.')]);

    expect(await summaries()).toEqual(['The Lost Oar.md']);
  }, 240_000);

  it('writes over nobody\'s file when both its names are taken', async () => {
    const chat = randomUUID();
    const second = disambiguatedSummaryFileName(chat, 'The Regatta');
    await writeDatabaseDocument(vault, `${FOLDER}/The Regatta.md`, 'My notes.');
    await writeDatabaseDocument(vault, `${FOLDER}/${second}`, 'More notes.');
    await summarize(chat, 'The Regatta', 'They rowed.');

    expect(await read('The Regatta.md')).toBe('My notes.');
    expect(await read(second)).toBe('More notes.');
  }, 240_000);

  it('is written over where it is when both names of the new title are taken', async () => {
    const chat = randomUUID();
    await summarize(chat, 'The Lost Oar', 'They drifted.');
    await writeDatabaseDocument(vault, `${FOLDER}/The Regatta.md`, 'My notes.');
    await writeDatabaseDocument(vault, `${FOLDER}/${disambiguatedSummaryFileName(chat, 'The Regatta')}`, 'More notes.');
    await summarize(chat, 'The Regatta', 'They rowed.');

    expect(await summaries()).toHaveLength(3);
    expect(await read('The Lost Oar.md')).toContain('They rowed.');
  }, 240_000);

  it('gets no second file when the vault cannot be listed', async () => {
    const chat = randomUUID();
    await summarize(chat, 'The Regatta', 'They rowed.');
    // As the repository fails: empty to an ordinary caller, an error to a strict one.
    const broken = jest.spyOn(links(), 'findByMountPointId').mockImplementation(async () => {
      if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
      return [];
    });
    await summarize(chat, 'The Regatta', 'They won.');
    broken.mockRestore();

    expect(await summaries()).toEqual(['The Regatta.md']);
    expect(await read('The Regatta.md')).toContain('They rowed.');
  }, 240_000);

  it('does not remove a file that stopped being its own while the new one was stored', async () => {
    const chat = randomUUID();
    await summarize(chat, 'The Regatta', 'They rowed.');
    const write = links().linkDocumentContent.bind(links()) as (input: never) => Promise<never>;
    jest.spyOn(links(), 'linkDocumentContent').mockImplementationOnce((async (input: never) => {
      const written = await write(input);
      await writeDatabaseDocument(vault, `${FOLDER}/The Regatta.md`, 'My notes.');
      return written;
    }) as never);
    await summarize(chat, 'The Lost Oar', 'They drifted.');

    expect(await read('The Regatta.md')).toBe('My notes.');
    expect(await read('The Lost Oar.md')).toContain('They drifted.');
  }, 240_000);

  it('is stored, and says so, when only the old file cannot be removed', async () => {
    const chat = randomUUID();
    await summarize(chat, 'The Regatta', 'They rowed.');
    jest.mocked(logger.warn).mockClear();
    await whileFailing('DELETE', 'doc_mount_file_links', () => summarize(chat, 'The Lost Oar', 'They drifted.'));

    expect(await read('The Lost Oar.md')).toContain('They drifted.');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('earlier copy'), expect.objectContaining({ chatId: chat }));
    // The next summary clears it away.
    await summarize(chat, 'The Lost Oar', 'They were found.');
    expect(await summaries()).toEqual(['The Lost Oar.md']);
  }, 240_000);

  it.each([
    ['the same title', 'The Regatta'],
    ['a new title', 'The Lost Oar'],
  ])('gets no second file when its earlier copy cannot be read, under %s', async (_what, nextTitle) => {
    const chat = randomUUID();
    await summarize(chat, 'The Regatta', 'They rowed.');
    jest.mocked(logger.warn).mockClear();
    const broken = jest.spyOn(repos().docMountDocuments, 'findByMountPointAndPath').mockImplementation(failedRead);
    await summarize(chat, nextTitle, 'They won.');
    broken.mockRestore();

    expect(await summaries()).toEqual(['The Regatta.md']);
    expect(await read('The Regatta.md')).toContain('They rowed.');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to write'), expect.objectContaining({ chatId: chat }));
  }, 240_000);

  describe('when it is withdrawn', () => {
    const withdraw = (chatId: string) => removeConversationSummariesFromVaults({ chatId, participantCharacterIds: [characterId] });

    it('says so when the copy cannot be read', async () => {
      const chat = randomUUID();
      await summarize(chat, 'The Regatta', 'They rowed.');
      jest.mocked(logger.warn).mockClear();
      const broken = jest.spyOn(repos().docMountDocuments, 'findByMountPointAndPath').mockImplementation(failedRead);
      await withdraw(chat);
      broken.mockRestore();

      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to remove'), expect.objectContaining({ chatId: chat }));
      await withdraw(chat);
      expect(await summaries()).toEqual([]);
    }, 240_000);

    it('goes although another file in the folder cannot be read, and says so', async () => {
      const chat = randomUUID();
      await summarize(randomUUID(), 'A Quiet Tea', 'They sat.');
      await summarize(chat, 'The Regatta', 'They rowed.');
      jest.mocked(logger.warn).mockClear();
      const find = repos().docMountDocuments.findByMountPointAndPath.bind(repos().docMountDocuments);
      const broken = jest.spyOn(repos().docMountDocuments, 'findByMountPointAndPath').mockImplementation(
        async (mountPointId, path) => (path.endsWith('Tea.md') ? failedRead() : find(mountPointId, path)));
      await withdraw(chat);
      broken.mockRestore();

      expect(await summaries()).toEqual(['A Quiet Tea.md']);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to remove'), expect.objectContaining({
        chatId: chat, error: expect.stringMatching(/^1 file\(s\) .*disk I\/O error/),
      }));
    }, 240_000);

    it('says so when the vault cannot be looked up', async () => {
      const chat = randomUUID();
      await summarize(chat, 'The Regatta', 'They rowed.');
      jest.mocked(logger.warn).mockClear();
      const broken = jest.spyOn(repos().docMountPoints, 'findById').mockImplementation(failedRead);
      await withdraw(chat);
      broken.mockRestore();

      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to remove conversation summary'), expect.objectContaining({ characterId }));
    }, 240_000);

    it('says so when the copy cannot be deleted', async () => {
      const chat = randomUUID();
      await summarize(chat, 'The Regatta', 'They rowed.');
      jest.mocked(logger.warn).mockClear();
      await whileFailing('DELETE', 'doc_mount_file_links', () => withdraw(chat));

      expect(await summaries()).toEqual(['The Regatta.md']);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to remove'), expect.objectContaining({ chatId: chat }));
    }, 240_000);
  });

  describe('and the title sync at start-up', () => {
    /** The chat's title, as the sync reads it. The last one is given again. */
    const titled = (chatId: string, ...titles: string[]) => {
      const find = repos().chats.findById.bind(repos().chats);
      jest.spyOn(repos().chats, 'findById').mockImplementation((async (id: string) =>
        id === chatId ? { id, title: titles.length > 1 ? titles.shift() : titles[0] } : find(id)) as never);
    };
    /** Do `act` once, just after the sync has renamed the file. */
    const onceRenamed = (act: () => Promise<unknown>) => {
      const move = links().moveLink.bind(links()) as (...args: unknown[]) => Promise<never>;
      jest.spyOn(links(), 'moveLink').mockImplementationOnce((async (...args: unknown[]) => {
        const moved = await move(...args);
        await act();
        return moved;
      }) as never);
    };

    it('does not put the old text back over a summary stored meanwhile', async () => {
      const chat = randomUUID();
      await summarize(chat, 'The Regatta', 'They rowed.');
      titled(chat, 'The Lost Oar');
      let stored: Promise<void> | undefined;
      // Not waited for to the end: the summary may be waiting for the sync.
      onceRenamed(async () => {
        stored = summarize(chat, 'The Lost Oar', 'They drifted.');
        await Promise.race([stored, new Promise((resolve) => setTimeout(resolve, 1_000))]);
      });
      await syncConversationSummaryTitles();
      await stored;

      expect(await summaries()).toEqual(['The Lost Oar.md']);
      expect(await read('The Lost Oar.md')).toContain('They drifted.');
    }, 240_000);

    it('does not put the old text back over an edit made meanwhile', async () => {
      const chat = randomUUID();
      await summarize(chat, 'The Regatta', 'They rowed.');
      titled(chat, 'The Lost Oar');
      onceRenamed(() => writeDatabaseDocument(vault, `${FOLDER}/The Lost Oar.md`, 'My notes.'));
      await syncConversationSummaryTitles();

      expect(await read('The Lost Oar.md')).toBe('My notes.');
    }, 240_000);

    it('asks for the title again in each vault, since the chat may be renamed meanwhile', async () => {
      const chat = randomUUID();
      const other = (await repos().characters.create({ name: 'Peregrine' } as never)).id;
      await writeConversationSummaryToVaults({
        chatId: chat, chatTitle: 'The Found Oar', summary: 'They rowed.', summaryGeneration: 1, participantCharacterIds: [characterId, other],
        messageCount: 2, firstMessageAt: null, lastMessageAt: null, updatedAt: '2026-12-28T12:00:00.000Z',
      });
      titled(chat, 'The Lost Oar', 'The Found Oar');
      await syncConversationSummaryTitles();

      const otherVault = (await repos().characters.findByIdRaw(other))!.characterDocumentMountPointId!;
      const inOther = (await links().findByMountPointId(otherVault)).map((l) => l.relativePath).filter((p) => p.startsWith(`${FOLDER}/`));
      expect([...await summaries(), ...inOther.map((p) => p.slice(FOLDER.length + 1))].sort()).toEqual(['The Found Oar.md', 'The Lost Oar.md']);
    }, 240_000);
  });
});
