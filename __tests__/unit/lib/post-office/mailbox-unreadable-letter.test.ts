/**
 * A letter whose front matter cannot be read has lost its "announced" mark, and
 * marking it means rewriting a block nobody can read. It is not announced, on
 * this turn or any other, its text is left as it is, and it can still be read.
 */
import { collectUnalertedMail, deliverLetter, listMailbox, markAlerted, markMailAlertsDelivered } from '@/lib/post-office/mailbox';
import { editDatabaseDocument, listDatabaseFiles, readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { executeListMailTool } from '@/lib/tools/handlers/list-mail-handler';
import { executeReadMailTool } from '@/lib/tools/handlers/read-mail-handler';
import { useFakeRepositories } from '@/__tests__/helpers/fake-repositories';

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn());
jest.mock('@/lib/mount-index/database-store', () => ({
  ...jest.requireActual('@/lib/mount-index/database-store'),
  writeDatabaseDocument: jest.fn(),
  editDatabaseDocument: jest.fn(),
  readDatabaseDocument: jest.fn(),
  listDatabaseFiles: jest.fn(),
}));
jest.mock('@/lib/mount-index/folder-paths', () => ({ ensureFolderPath: jest.fn(async () => null) }));
jest.mock('@/lib/mount-index/character-vault', () => ({
  ...jest.requireActual('@/lib/mount-index/character-vault'),
  ensureCharacterVault: jest.fn(async () => ({ mountPointId: 'vault-1' })),
}));

const LETTER = 'Mail/1000-from-tobias.md';
const files = new Map<string, string>();

const BROKEN: Array<[string, string]> = [
  ['cannot be parsed', '---\nfrom: Tobias: the elder\nalerted: false\n---\n\nThe boat leaves at six.'],
  ['never ends', '---\nfrom: Tobias\nalerted: false\n\nThe boat leaves at six.'],
];

beforeEach(() => {
  files.clear();
  useFakeRepositories({
    characters: { findByIdRaw: async () => ({ id: 'char-1', name: 'Odile', archivedAt: null }) as never },
    docMountFileLinks: { findByMountPointAndPath: async (_vault: string, path: string) => (files.has(path) ? { id: path } : null) as never },
    docMountFolders: { findByMountPointAndPath: async () => null },
  });
  jest.mocked(editDatabaseDocument).mockReset().mockImplementation(async (vault, path, change) => {
    const text = files.get(path)!;
    const next = change({ text, mtime: 1 });
    if (next === null || next === text) return { outcome: 'unchanged', mtime: 1 };
    await writeDatabaseDocument(vault, path, next);
    return { outcome: 'written', mtime: 2 };
  });
  jest.mocked(writeDatabaseDocument).mockReset().mockImplementation(async (_vault, path, content) => {
    files.set(path, content);
    return { mtime: 1 };
  });
  jest.mocked(readDatabaseDocument).mockImplementation(async (_vault, path) => {
    const content = files.get(path)!;
    return { content, mtime: 1, size: content.length };
  });
  jest.mocked(listDatabaseFiles).mockImplementation(async () =>
    [...files.keys()].map((relativePath) => ({ relativePath, kind: 'file' })) as never);
});

/** What a turn does with the post: it collects, announces, and marks what it announced. */
async function takeTurn(): Promise<string[]> {
  const paths = (await collectUnalertedMail('vault-1')).map((letter) => letter.path);
  await markMailAlertsDelivered({ vaultId: 'vault-1', paths }, { chatId: 'chat-1', via: 'finalizer' });
  return paths;
}

describe.each(BROKEN)('a letter whose block %s', (_what, text) => {
  beforeEach(() => files.set(LETTER, text));

  it('is not announced, and is the same after a turn', async () => {
    expect(await takeTurn()).toEqual([]);
    expect(await takeTurn()).toEqual([]);
    expect(files.get(LETTER)).toBe(text);
  });

  it('holds up no other letter', async () => {
    const { path } = await deliverLetter({
      recipientVaultId: 'vault-1', fromName: 'Marguerite', fromCharacterId: 'char-2',
      sentAt: '2026-06-14T00:00:00.000Z', body: 'Come to tea.', inReplyTo: null,
    });
    expect(await takeTurn()).toEqual([path]);
    expect(await takeTurn()).toEqual([]);
  });

  it('is left alone by a mark, stays in the mailbox, and can be read', async () => {
    await markAlerted('vault-1', LETTER);
    expect(await listMailbox('vault-1')).toHaveLength(1);

    const read = await executeReadMailTool({ letter: '1000-from-tobias.md' }, { userId: 'user-1', chatId: 'chat-1', characterId: 'char-1' });
    expect(read).toMatchObject({ success: true, text: expect.stringContaining('The boat leaves at six.') });
    expect(files.get(LETTER)).toBe(text);
    expect(writeDatabaseDocument).not.toHaveBeenCalled();
  });

  it('is listed as one whose header cannot be read, before and after it is read', async () => {
    const context = { userId: 'user-1', chatId: 'chat-1', characterId: 'char-1' };
    for (const _time of ['before', 'after']) {
      const { listing } = await executeListMailTool({}, context);
      expect(listing).toContain('(its header cannot be read)');
      expect(listing).not.toMatch(/newly arrived|already announced/);
      await executeReadMailTool({ letter: '1000-from-tobias.md' }, context);
    }
  });

  it('is not counted as marked', async () => {
    expect(await markAlerted('vault-1', LETTER)).toBe(false);
  });
});

it('a letter that can be read is listed by its mark, and is counted as marked', async () => {
  const context = { userId: 'user-1', chatId: 'chat-1', characterId: 'char-1' };
  const { path } = await deliverLetter({
    recipientVaultId: 'vault-1', fromName: 'Marguerite', fromCharacterId: 'char-2',
    sentAt: '2026-06-14T00:00:00.000Z', body: 'Come to tea.', inReplyTo: null,
  });
  expect((await executeListMailTool({}, context)).listing).toContain('(newly arrived)');
  expect(await markAlerted('vault-1', path)).toBe(true);
  expect((await executeListMailTool({}, context)).listing).toContain('(already announced)');
});
