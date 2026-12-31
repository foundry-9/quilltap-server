import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { collapseStaleChatAssets } from '@/lib/background-jobs/maintenance/collapse-stale-chat-assets';
import { getRepositories } from '@/lib/repositories/factory';
import { resolveStoredFileImage } from '@/lib/files/stored-file-ref';
import { findStoredFilesBySubject } from '@/lib/files/stored-file-records';
import { readPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { deleteFile } from '@/lib/mount-index/file-ops';

jest.mock('@/lib/logger', () => ({
  logger: {
    child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/files/stored-file-ref', () => ({ resolveStoredFileImage: jest.fn() }));
jest.mock('@/lib/files/stored-file-records', () => ({ findStoredFilesBySubject: jest.fn() }));
jest.mock('@/lib/photos/photo-link-summary', () => ({ readPhotoLinkSummaryBySha256: jest.fn() }));
jest.mock('@/lib/mount-index/file-ops', () => ({ deleteFile: jest.fn() }));

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockResolveAvatar = resolveStoredFileImage as jest.MockedFunction<typeof resolveStoredFileImage>;
const mockLinkSummary = readPhotoLinkSummaryBySha256 as jest.MockedFunction<typeof readPhotoLinkSummaryBySha256>;
const mockFiled = findStoredFilesBySubject as jest.MockedFunction<typeof findStoredFilesBySubject>;
const mockStoreDelete = deleteFile as jest.MockedFunction<typeof deleteFile>;

const NOW = new Date('2024-06-01T00:00:00.000Z').getTime();
const DAY = 24 * 60 * 60 * 1000;
const isoDaysAgo = (d: number) => new Date(NOW - d * DAY).toISOString();

/**
 * A picture filed for the stale chat: its link (id `id`, content `sha256`)
 * and its link meta (source/category). Only the fields the sweep reads; no
 * `files` row stands behind it (refactor 4.17 Phase 11).
 */
interface Picture {
  id: string;
  sha256: string;
  source?: string;
  category?: string;
  relativePath?: string;
}

function genFile(id: string, sha256: string): Picture {
  return { id, sha256, source: 'GENERATED', category: 'IMAGE' };
}

function record(p: Picture) {
  return {
    linkId: p.id,
    link: {
      id: p.id,
      mountPointId: 'mp-lantern',
      relativePath: p.relativePath ?? `generated/${p.id}.webp`,
      sha256: p.sha256,
      fileSizeBytes: 100,
    },
    meta: { linkId: p.id, source: p.source ?? 'GENERATED', category: p.category ?? 'IMAGE', tags: [] },
  };
}

/** What each chat has filed for it. */
let filed: Record<string, Picture[]>;
/** Link id to the character using it. */
let pictureUsers: Record<string, string>;
let characters: { findPictureUsers: jest.Mock };
let chats: { findAll: jest.Mock; getLastPlayedMessageAt: jest.Mock };

/**
 * The link ids the sweep deleted (refactor 4.17 Phase 8 part 2: every
 * candidate goes by its link, through its store's delete door), read back
 * from the store deletes' paths.
 */
function deletedLinkIds(): string[] {
  const pictures = Object.values(filed).flat();
  return mockStoreDelete.mock.calls.map(([input]) => {
    const match = pictures.find((p) => (p.relativePath ?? `generated/${p.id}.webp`) === input.relativePath);
    return match?.id ?? input.relativePath;
  });
}

const staleChat = {
  id: 'chat-stale',
  lastMessageAt: isoDaysAgo(40),
  updatedAt: isoDaysAgo(40),
  storyBackgroundImageId: 'bg-current',
  characterAvatars: { 'char-1': { imageId: 'av-current' } },
};

const activeChat = {
  id: 'chat-active',
  lastMessageAt: isoDaysAgo(1),
  updatedAt: isoDaysAgo(1),
  storyBackgroundImageId: 'bg-active',
  characterAvatars: {},
};

// Staleness is keyed off the last *played* (participant/user) message, not the
// chat's lastMessageAt/updatedAt (which Staff announcements also bump). Reset in
// beforeEach because individual tests mutate it.
let lastPlayedByChat: Record<string, string | null>;

beforeEach(() => {
  jest.clearAllMocks();

  lastPlayedByChat = {
    'chat-stale': isoDaysAgo(40),
    'chat-active': isoDaysAgo(1),
  };

  filed = {
    'chat-stale': [
      genFile('bg-current', 'sha-current'),
      genFile('bg-old1', 'sha-old1'),
      genFile('bg-old2', 'sha-old2'),
      genFile('av-current', 'sha-avc'),
      genFile('av-old', 'sha-avold'),
      genFile('album-saved', 'sha-album'), // kept to a vault album — must survive
      genFile('char-default', 'sha-cd'), // promoted to a character default — must survive
      genFile('bg-dup', 'sha-current'), // dedup copy of the current bg — must survive
      // not GENERATED → never a candidate
      { id: 'plain-upload', sha256: 'sha-up', source: 'UPLOADED', category: 'IMAGE' },
    ],
  };
  mockFiled.mockImplementation(async (chatId: string) => (filed[chatId] ?? []).map(record) as any);
  mockStoreDelete.mockImplementation(async (input) => ({ deleted: true, mountPointId: input.mountPointId, path: input.relativePath }));

  pictureUsers = { 'char-default': 'char-x' };
  characters = {
    findPictureUsers: jest.fn(async (ids: readonly string[]) => ids.filter((id) => pictureUsers[id])
      .map((linkId) => ({ linkId, characterId: pictureUsers[linkId], name: 'Ottoline', usage: 'default' }))),
  };

  chats = {
    findAll: jest.fn(async () => [staleChat, activeChat]),
    getLastPlayedMessageAt: jest.fn(async (id: string) =>
      id in lastPlayedByChat ? lastPlayedByChat[id] : null,
    ),
  };

  const docMountPoints = { findById: jest.fn(async (id: string) => ({ id, mountType: 'database', basePath: '' })) };
  mockGetRepositories.mockReturnValue({ characters, chats, docMountPoints } as any);

  // Keep-set ids resolve to their content hashes.
  const shaById: Record<string, string> = { 'bg-current': 'sha-current', 'av-current': 'sha-avc' };
  mockResolveAvatar.mockImplementation(async (id) =>
    id && shaById[id] ? ({ id, linkId: id, via: 'link', sha256: shaById[id] } as any) : null,
  );

  // Only the album-saved bytes surface a keep-worthy link.
  mockLinkSummary.mockImplementation(async (sha) =>
    sha === 'sha-album'
      ? ({ count: 1, linkers: [{ isPhotoAlbum: true, mountStoreType: 'character' }] } as any)
      : { count: 0, linkers: [] },
  );

});

describe('collapseStaleChatAssets', () => {
  it('collapses a stale chat to only its current background + avatar', async () => {
    const summary = await collapseStaleChatAssets(NOW);

    // Three superseded generated assets reaped; everything else preserved.
    expect(mockStoreDelete).toHaveBeenCalledTimes(3);
    const deletedIds = deletedLinkIds().sort();
    expect(deletedIds).toEqual(['av-old', 'bg-old1', 'bg-old2']);

    expect(summary.chatsScanned).toBe(2);
    expect(summary.staleChats).toBe(1);
    expect(summary.chatsCollapsed).toBe(1);
    expect(summary.filesDeleted).toBe(3);
  });

  it('never touches the current background or avatar (in the keep-set)', async () => {
    await collapseStaleChatAssets(NOW);
    const deletedIds = deletedLinkIds();
    expect(deletedIds).not.toContain('bg-current');
    expect(deletedIds).not.toContain('av-current');
  });

  it('preserves a dedup copy that shares the current asset sha256', async () => {
    await collapseStaleChatAssets(NOW);
    const deletedIds = deletedLinkIds();
    expect(deletedIds).not.toContain('bg-dup');
  });

  it('never deletes an image saved to an album / vault', async () => {
    await collapseStaleChatAssets(NOW);
    const deletedIds = deletedLinkIds();
    expect(deletedIds).not.toContain('album-saved');
  });

  it('never deletes an image promoted to a character default/override', async () => {
    await collapseStaleChatAssets(NOW);
    const deletedIds = deletedLinkIds();
    expect(deletedIds).not.toContain('char-default');
  });

  it('never touches an active (non-stale) chat', async () => {
    await collapseStaleChatAssets(NOW);
    expect(mockFiled).toHaveBeenCalledWith('chat-stale', expect.anything());
    expect(mockFiled).not.toHaveBeenCalledWith('chat-active', expect.anything());
  });

  it('aborts a chat collapse (deletes nothing) when a keep-id fails to resolve', async () => {
    // A transient resolve failure must not leave the current asset unprotected:
    // skip the whole chat rather than risk deleting it.
    mockResolveAvatar.mockRejectedValue(new Error('transient repo error'));

    const summary = await collapseStaleChatAssets(NOW);

    expect(mockStoreDelete).not.toHaveBeenCalled();
    expect(summary.staleChats).toBe(1);
    expect(summary.chatsCollapsed).toBe(0);
    expect(summary.filesDeleted).toBe(0);
  });

  it('treats a chat as stale by last PLAYED message, ignoring a recent Staff announcement', async () => {
    // The chat's lastMessageAt/updatedAt look recent (a feature whisper bumped
    // them), but no participant/user has spoken in 40 days. It must still be
    // stale and get collapsed.
    const freshlyWhisperedChat = {
      ...staleChat,
      lastMessageAt: isoDaysAgo(1),
      updatedAt: isoDaysAgo(1),
    };
    chats.findAll.mockResolvedValue([freshlyWhisperedChat, activeChat]);
    // getLastPlayedMessageAt still reports the real 40-day-old activity.

    const summary = await collapseStaleChatAssets(NOW);

    expect(summary.staleChats).toBe(1);
    expect(summary.chatsCollapsed).toBe(1);
    expect(mockStoreDelete).toHaveBeenCalled();
  });

  it('is NOT stale when a participant/user spoke recently, even if long-lived', async () => {
    lastPlayedByChat['chat-stale'] = isoDaysAgo(2);
    const summary = await collapseStaleChatAssets(NOW);
    expect(summary.staleChats).toBe(0);
    expect(mockStoreDelete).not.toHaveBeenCalled();
  });

  it('falls back to updatedAt when the chat has no played messages at all', async () => {
    // No participant/user message ever (null) → use updatedAt (40 days) → stale.
    lastPlayedByChat['chat-stale'] = null;
    const summary = await collapseStaleChatAssets(NOW);
    expect(summary.staleChats).toBe(1);
    expect(summary.chatsCollapsed).toBe(1);
  });

  describe('judging the link a delete would take', () => {
    it('keeps an image whose link is a character default', async () => {
      filed = { 'chat-stale': [genFile('link-default', 'sha-vault')] };
      pictureUsers = { 'link-default': 'char-y' };

      await collapseStaleChatAssets(NOW);

      expect(mockStoreDelete).not.toHaveBeenCalled();
    });

    it('keeps an image whose own link is in photos/, even when no character points at it', async () => {
      filed = { 'chat-stale': [{ ...genFile('link-photo', 'sha-photo'), relativePath: 'photos/kept.webp' }] };
      await collapseStaleChatAssets(NOW);
      expect(mockStoreDelete).not.toHaveBeenCalled();
    });

    it('keeps an image filed where the photos folder of its store leads, and no other there', async () => {
      const shelf = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'linked-album-')));
      try {
        await fs.mkdir(path.join(shelf, 'maps'));
        await fs.symlink('maps', path.join(shelf, 'photos'));
        jest.mocked(mockGetRepositories().docMountPoints.findById).mockImplementation(
          async (id: string) => ({ id, mountType: 'filesystem', basePath: shelf, enabled: true }) as any);
        filed = { 'chat-stale': [
          { ...genFile('link-kept', 'sha-kept'), relativePath: 'maps/kept.webp' },
          { ...genFile('link-old', 'sha-old'), relativePath: 'generated/old.webp' },
        ] };
        await collapseStaleChatAssets(NOW);
        expect(deletedLinkIds()).toEqual(['link-old']);

        // Frozen and never scanned, the folder is not asked, and nothing goes on a guess.
        mockStoreDelete.mockClear();
        jest.mocked(mockGetRepositories().docMountPoints.findById).mockImplementation(
          async (id: string) => ({ id, mountType: 'filesystem', basePath: shelf, enabled: false, lastScannedAt: null }) as any);
        await collapseStaleChatAssets(NOW);
        expect(deletedLinkIds()).toEqual([]);
      } finally {
        await fs.rm(shelf, { recursive: true, force: true });
      }
    });

    it('still reaps a superseded avatar whose only link is its history copy', async () => {
      filed = { 'chat-stale': [{ ...genFile('vault-av', 'sha-vault'), relativePath: 'images/history/avatar_old_0.webp' }] };
      await collapseStaleChatAssets(NOW);
      expect(deletedLinkIds()).toEqual(['vault-av']);
      expect(mockStoreDelete).toHaveBeenCalledWith({ mountPointId: 'mp-lantern', relativePath: 'images/history/avatar_old_0.webp', linkId: 'vault-av' });
    });

    it('keeps the picture when the album lookup fails', async () => {
      filed = { 'chat-stale': [genFile('vault-av', 'sha-vault')] };
      mockLinkSummary.mockRejectedValue(new Error('mount index not initialized'));

      const summary = await collapseStaleChatAssets(NOW);

      expect(mockStoreDelete).not.toHaveBeenCalled();
      expect(summary.chatsCollapsed).toBe(0);
    });
  });

  it('is idempotent — a chat with only its current assets is a no-op', async () => {
    filed = { 'chat-stale': [genFile('bg-current', 'sha-current'), genFile('av-current', 'sha-avc')] };
    const summary = await collapseStaleChatAssets(NOW);
    expect(mockStoreDelete).not.toHaveBeenCalled();
    expect(summary.chatsCollapsed).toBe(0);
  });

  describe('pictures read from the chat\'s filed links (refactor 4.17 Phase 8)', () => {
    it('a retired row id a character still names does not protect the link (Phase 11)', async () => {
      filed = { 'chat-stale': [genFile('link-old', 'sha-old')] };
      pictureUsers = { 'row-old': 'char-y' };

      await collapseStaleChatAssets(NOW);

      expect(mockStoreDelete).toHaveBeenCalledWith({ mountPointId: 'mp-lantern', relativePath: 'generated/link-old.webp', linkId: 'link-old' });
    });

    it('deletes a link through its store\'s delete door', async () => {
      filed = {
        'chat-stale': [{ ...genFile('link-bare', 'sha-bare'), relativePath: 'generated/bare.webp' }],
      };

      const summary = await collapseStaleChatAssets(NOW);

      expect(mockStoreDelete).toHaveBeenCalledWith({ mountPointId: 'mp-lantern', relativePath: 'generated/bare.webp', linkId: 'link-bare' });
      expect(summary.filesDeleted).toBe(1);
      expect(summary.bytesReleasedEstimate).toBe(100);
    });

    it('keeps a link when its store refuses the delete', async () => {
      filed = { 'chat-stale': [genFile('link-bare', 'sha-bare')] };
      mockStoreDelete.mockRejectedValue(new Error('store is read-only'));

      const summary = await collapseStaleChatAssets(NOW);

      expect(summary.filesDeleted).toBe(0);
      expect(summary.chatsCollapsed).toBe(0);
    });

    it('keeps a picture whose link meta is not GENERATED/IMAGE, and one with no meta', async () => {
      filed = { 'chat-stale': [{ ...genFile('link-doc', 'sha-doc'), category: 'DOCUMENT' }] };
      mockFiled.mockImplementation(async (chatId: string) => [
        ...(filed[chatId] ?? []).map(record),
        { ...record(genFile('link-nometa', 'sha-nometa')), meta: null },
      ] as any);

      await collapseStaleChatAssets(NOW);

      expect(mockStoreDelete).not.toHaveBeenCalled();
    });
  });
});
