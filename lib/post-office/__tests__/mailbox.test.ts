/**
 * Tests for the Post Office mailbox storage layer.
 *
 * The pure helpers (slugify / compose / parse / reply preface) are tested
 * directly. The I/O helpers (deliver / collect / markAlerted) run against an
 * in-memory fake of the mount-index database-store, so we exercise the real
 * frontmatter round-trip without a database. `ensureFolderPath` is a no-op.
 *
 * What becomes of a letter that somebody else changes while it is being marked, in
 * the server and in the job child, is in
 * `__tests__/integration/lib/post-office/letters-while-others-write.integration.test.ts`.
 */

// ── Subject ─────────────────────────────────────────────────────────────────
import {
  slugifySenderName,
  composeLetterContent,
  parseLetter,
  buildReplyPreface,
  deliverLetter,
  collectUnalertedMail,
  listMailbox,
  markAlerted,
  markMailAlertsDelivered,
  resolveMailPath,
  letterFileName,
  discardLetter,
  type MailFrontmatter,
} from '../mailbox';

// ── Mocks ─────────────────────────────────────────────────────────────────────
import {
  writeDatabaseDocument,
  editDatabaseDocument,
  readDatabaseDocument,
  listDatabaseFiles,
  deleteDatabaseDocumentIfExists,
} from '@/lib/mount-index/database-store';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { useFakeRepositories } from '@/__tests__/helpers/fake-repositories';

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn());
jest.mock('@/lib/mount-index/database-store', () => {
  const actual = jest.requireActual('@/lib/mount-index/database-store');
  return {
    ...actual,
    writeDatabaseDocument: jest.fn(),
    editDatabaseDocument: jest.fn(),
    readDatabaseDocument: jest.fn(),
    listDatabaseFiles: jest.fn(),
    deleteDatabaseDocumentIfExists: jest.fn(),
  };
});
jest.mock('@/lib/mount-index/folder-paths', () => ({
  ensureFolderPath: jest.fn().mockResolvedValue(null),
}));

const { DatabaseStoreError } = jest.requireActual('@/lib/mount-index/database-store');

/** vaultId → (relativePath → content) */
let store: Map<string, Map<string, string>>;

function vault(id: string): Map<string, string> {
  let v = store.get(id);
  if (!v) {
    v = new Map();
    store.set(id, v);
  }
  return v;
}

beforeEach(() => {
  jest.clearAllMocks();
  store = new Map();
  useFakeRepositories({
    docMountFileLinks: {
      findByMountPointAndPath: async (vaultId: string, path: string) => (vault(vaultId).has(path) ? { id: path } : null) as never,
    },
    docMountFolders: { findByMountPointAndPath: async () => null },
  });
  jest.mocked(editDatabaseDocument).mockImplementation(async (vaultId, path, change) => {
    const text = vault(vaultId).get(path);
    if (text === undefined) return { outcome: 'absent' };
    const next = change({ text, mtime: 1 });
    if (next === null || next === text) return { outcome: 'unchanged', mtime: 1 };
    vault(vaultId).set(path, next);
    return { outcome: 'written', mtime: 2 };
  });

  jest.mocked(writeDatabaseDocument).mockImplementation(async (vaultId, relativePath, content) => {
    vault(vaultId).set(relativePath, content);
    return { mtime: 1 };
  });

  jest.mocked(readDatabaseDocument).mockImplementation(async (vaultId, relativePath) => {
    const content = vault(vaultId).get(relativePath);
    if (content === undefined) {
      throw new DatabaseStoreError(`not found: ${relativePath}`, 'NOT_FOUND');
    }
    return { content, mtime: 1, size: content.length };
  });

  jest.mocked(listDatabaseFiles).mockImplementation(async (vaultId, options) => {
    const folder = (options?.folder ?? '').replace(/^\/+/, '').replace(/\/+$/, '');
    const prefix = folder ? `${folder}/` : '';
    const out: Array<{ relativePath: string; kind: 'file' }> = [];
    for (const relativePath of vault(vaultId).keys()) {
      if (!prefix || relativePath.startsWith(prefix)) {
        out.push({ relativePath, kind: 'file' });
      }
    }
    return out as never;
  });
});

describe('slugifySenderName', () => {
  it('lowercases and collapses non-alphanumerics to single hyphens', () => {
    expect(slugifySenderName('Aria Stark')).toBe('aria-stark');
    expect(slugifySenderName("  O'Brien!! ")).toBe('o-brien');
    expect(slugifySenderName('Madame   de  la Rue')).toBe('madame-de-la-rue');
  });
  it('falls back to "someone" when nothing survives', () => {
    expect(slugifySenderName('!!!')).toBe('someone');
    expect(slugifySenderName('')).toBe('someone');
  });
});

describe('composeLetterContent + parseLetter round-trip', () => {
  it('preserves frontmatter fields and extracts the body (no leading blank line)', () => {
    const fm: MailFrontmatter = {
      from: 'Ariadne',
      fromCharacterId: 'c-1',
      sentAt: '2026-06-14T18:22:05.123Z',
      alerted: false,
      inReplyTo: null,
    };
    const content = composeLetterContent(fm, 'Hello,\n\nHow do you do?');
    const parsed = parseLetter(content);
    expect(parsed.frontmatter).toEqual(fm);
    expect(parsed.body).toBe('Hello,\n\nHow do you do?');
  });

  it('reads alerted:true and inReplyTo back', () => {
    const fm: MailFrontmatter = {
      from: 'Bertie',
      fromCharacterId: 'c-2',
      sentAt: '2026-06-13T10:00:00.000Z',
      alerted: true,
      inReplyTo: 'Mail/111-from-ariadne.md',
    };
    const parsed = parseLetter(composeLetterContent(fm, 'body'));
    expect(parsed.frontmatter.alerted).toBe(true);
    expect(parsed.frontmatter.inReplyTo).toBe('Mail/111-from-ariadne.md');
  });
});

describe('buildReplyPreface', () => {
  it('quotes the original body line-by-line and never includes frontmatter', () => {
    const preface = buildReplyPreface('First line\n\nSecond line', '2026-06-01T12:00:00.000Z');
    expect(preface).toContain('In reply to your letter of');
    expect(preface).toContain('> First line');
    expect(preface).toContain('> Second line');
    expect(preface).not.toContain('---');
    expect(preface).not.toContain('from:');
  });
});

describe('deliverLetter', () => {
  it('writes a stamped letter into the recipient Mail/ folder with alerted:false', async () => {
    const { path } = await deliverLetter({
      recipientVaultId: 'rv',
      fromName: 'Ariadne',
      fromCharacterId: 'c-1',
      sentAt: '2026-06-14T18:22:05.123Z',
      body: 'A letter.',
      inReplyTo: null,
    });

    expect(path).toMatch(/^Mail\/\d+-from-ariadne\.md$/);
    expect(ensureFolderPath).toHaveBeenCalledWith('rv', 'Mail');

    const written = vault('rv').get(path)!;
    const parsed = parseLetter(written);
    expect(parsed.frontmatter.from).toBe('Ariadne');
    expect(parsed.frontmatter.fromCharacterId).toBe('c-1');
    expect(parsed.frontmatter.alerted).toBe(false);
    expect(parsed.body).toBe('A letter.');
  });

  it('avoids clobbering on a same-millisecond collision by suffixing', async () => {
    const common = {
      recipientVaultId: 'rv',
      fromName: 'Ariadne',
      fromCharacterId: 'c-1',
      sentAt: '2026-06-14T18:22:05.123Z',
      inReplyTo: null,
    };
    const first = await deliverLetter({ ...common, body: 'one' });
    const second = await deliverLetter({ ...common, body: 'two' });
    expect(second.path).not.toBe(first.path);
    expect(vault('rv').size).toBe(2);
  });
});

describe('collectUnalertedMail + markAlerted', () => {
  async function deliver(sentAt: string, from = 'Ariadne') {
    return deliverLetter({
      recipientVaultId: 'rv',
      fromName: from,
      fromCharacterId: 'c-1',
      sentAt,
      body: `body ${sentAt}`,
      inReplyTo: null,
    });
  }

  it('returns [] for an empty/absent mailbox', async () => {
    expect(await collectUnalertedMail('rv')).toEqual([]);
  });

  it('returns unalerted letters newest-first', async () => {
    await deliver('2026-06-10T00:00:00.000Z');
    await deliver('2026-06-12T00:00:00.000Z');
    await deliver('2026-06-11T00:00:00.000Z');
    const got = await collectUnalertedMail('rv');
    expect(got.map((l) => l.sentAt)).toEqual([
      '2026-06-12T00:00:00.000Z',
      '2026-06-11T00:00:00.000Z',
      '2026-06-10T00:00:00.000Z',
    ]);
  });

  it('announces once: after markAlerted the letter is no longer unalerted', async () => {
    const { path } = await deliver('2026-06-14T00:00:00.000Z');

    // Turn 1: the letter is unalerted.
    const turn1 = await collectUnalertedMail('rv');
    expect(turn1).toHaveLength(1);

    await markAlerted('rv', path);

    expect(vault('rv').get(path)).toContain('alerted: true');

    // Turn 2: no double-announce.
    const turn2 = await collectUnalertedMail('rv');
    expect(turn2).toHaveLength(0);

    // But the letter is still in the mailbox listing.
    expect(await listMailbox('rv')).toHaveLength(1);
  });

  it('markAlerted is a no-op (no throw) when the letter was already deleted', async () => {
    await expect(markAlerted('rv', 'Mail/gone.md')).resolves.toBe(false);
  });
});

describe('markMailAlertsDelivered', () => {
  it('marks every owed letter, so the next turn announces none of them', async () => {
    const first = await deliverLetter({
      recipientVaultId: 'rv', fromName: 'Ariadne', fromCharacterId: 'c-1',
      sentAt: '2026-06-14T00:00:00.000Z', body: 'one', inReplyTo: null,
    });
    const second = await deliverLetter({
      recipientVaultId: 'rv', fromName: 'Theseus', fromCharacterId: 'c-2',
      sentAt: '2026-06-15T00:00:00.000Z', body: 'two', inReplyTo: null,
    });

    await markMailAlertsDelivered({ vaultId: 'rv', paths: [first.path, second.path] }, { chatId: 'chat-1', via: 'finalizer' });

    expect(await collectUnalertedMail('rv')).toEqual([]);
  });

  it('does nothing when nothing is owed', async () => {
    await markMailAlertsDelivered(null, { chatId: 'chat-1', via: 'finalizer' });
    await markMailAlertsDelivered({ vaultId: 'rv', paths: [] }, { chatId: 'chat-1', via: 'finalizer' });

    expect(editDatabaseDocument).not.toHaveBeenCalled();
  });

  it('keeps going past a letter it cannot write, and never throws', async () => {
    const ok = await deliverLetter({
      recipientVaultId: 'rv', fromName: 'Ariadne', fromCharacterId: 'c-1',
      sentAt: '2026-06-14T00:00:00.000Z', body: 'one', inReplyTo: null,
    });
    jest.mocked(editDatabaseDocument).mockRejectedValueOnce(new Error('disk on fire'));

    await expect(
      markMailAlertsDelivered({ vaultId: 'rv', paths: ['Mail/broken.md', ok.path] }, { chatId: 'chat-1', via: 'finalizer' }),
    ).resolves.toBeUndefined();

    expect(await collectUnalertedMail('rv')).toEqual([]);
  });
});

describe('resolveMailPath / letterFileName', () => {
  it('puts the Mail/ folder on a bare file name', () => {
    expect(resolveMailPath('111-from-ariadne.md')).toBe('Mail/111-from-ariadne.md');
  });

  it('adds a missing .md extension', () => {
    expect(resolveMailPath('111-from-ariadne')).toBe('Mail/111-from-ariadne.md');
  });

  it('accepts the Mail/ path and the qtap://self/ URI forms', () => {
    expect(resolveMailPath('Mail/111-from-ariadne.md')).toBe('Mail/111-from-ariadne.md');
    expect(resolveMailPath('qtap://self/Mail/111-from-ariadne.md')).toBe('Mail/111-from-ariadne.md');
  });

  it('refuses anything that would leave the Mail/ folder', () => {
    expect(resolveMailPath('Notes/secret.md')).toBeNull();
    expect(resolveMailPath('../secret.md')).toBeNull();
    expect(resolveMailPath('Mail/../secret.md')).toBeNull();
    expect(resolveMailPath('..')).toBeNull();
    expect(resolveMailPath('   ')).toBeNull();
  });

  it('strips the Mail/ folder back off for display', () => {
    expect(letterFileName('Mail/111-from-ariadne.md')).toBe('111-from-ariadne.md');
  });
});

describe('discardLetter', () => {
  it('deletes through the database-store GC chokepoint', async () => {
    jest.mocked(deleteDatabaseDocumentIfExists).mockResolvedValue(true);
    await expect(discardLetter('rv', 'Mail/111-from-ariadne.md')).resolves.toBe(true);
    expect(deleteDatabaseDocumentIfExists).toHaveBeenCalledWith('rv', 'Mail/111-from-ariadne.md');
  });

  it('reports false when there was no such letter', async () => {
    jest.mocked(deleteDatabaseDocumentIfExists).mockResolvedValue(false);
    await expect(discardLetter('rv', 'Mail/gone.md')).resolves.toBe(false);
  });
});
