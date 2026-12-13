import { collapseStaleChatAssets } from '@/lib/background-jobs/maintenance/collapse-stale-chat-assets';
import { getRepositories } from '@/lib/repositories/factory';
import { findFileRowForId, resolveStoredFileImage } from '@/lib/files/stored-file-ref';
import { findStoredFilesBySubject } from '@/lib/files/stored-file-records';
import { getPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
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
jest.mock('@/lib/files/stored-file-ref', () => ({ resolveStoredFileImage: jest.fn(), findFileRowForId: jest.fn() }));
jest.mock('@/lib/files/stored-file-records', () => ({ findStoredFilesBySubject: jest.fn() }));
jest.mock('@/lib/photos/photo-link-summary', () => ({ getPhotoLinkSummaryBySha256: jest.fn() }));
jest.mock('@/lib/mount-index/file-ops', () => ({ deleteFile: jest.fn() }));

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockResolveAvatar = resolveStoredFileImage as jest.MockedFunction<typeof resolveStoredFileImage>;
const mockLinkSummary = getPhotoLinkSummaryBySha256 as jest.MockedFunction<typeof getPhotoLinkSummaryBySha256>;
const mockFindRow = findFileRowForId as jest.MockedFunction<typeof findFileRowForId>;
const mockFiled = findStoredFilesBySubject as jest.MockedFunction<typeof findStoredFilesBySubject>;
const mockStoreDelete = deleteFile as jest.MockedFunction<typeof deleteFile>;

const NOW = new Date('2024-06-01T00:00:00.000Z').getTime();
const DAY = 24 * 60 * 60 * 1000;
const isoDaysAgo = (d: number) => new Date(NOW - d * DAY).toISOString();

/**
 * A picture filed for the stale chat: its link (id `id`, content `sha256`)
 * and its link meta (source/category), plus the `files` row behind it, which
 * here shares the link's id. Only the fields the sweep reads.
 */
interface Picture {
  id: string;
  sha256: string;
  source?: string;
  category?: string;
  relativePath?: string;
  /** The row behind the link; `null` for a link no row describes. */
  row?: { id: string; sha256: string; storageKey?: string; mountLinkId?: string | null } | null;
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
let characters: { findByDefaultImageId: jest.Mock; findByAvatarOverrideImageId: jest.Mock };
let chats: { findAll: jest.Mock; getLastPlayedMessageAt: jest.Mock };
let docMountBlobs: { findById: jest.Mock };
let docMountFileLinks: { findByFileId: jest.Mock };
/** The `files` row delete: a candidate's row from before 4.18 goes after its link. */
const mockRowDelete = jest.fn(async () => true);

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
  // The row behind each link (by its id, or its alias); `row: null` has none.
  mockFindRow.mockImplementation(async (id: string) => {
    const picture = Object.values(filed).flat().find((p) => p.id === id);
    if (!picture || picture.row === null) return null;
    return (picture.row ?? { id: picture.id, sha256: picture.sha256 }) as any;
  });
  mockStoreDelete.mockImplementation(async (input) => ({ deleted: true, mountPointId: input.mountPointId, path: input.relativePath }));

  characters = {
    findByDefaultImageId: jest.fn(async (id: string) => (id === 'char-default' ? [{ id: 'char-x' }] : [])),
    findByAvatarOverrideImageId: jest.fn(async () => []),
  };

  chats = {
    findAll: jest.fn(async () => [staleChat, activeChat]),
    getLastPlayedMessageAt: jest.fn(async (id: string) =>
      id in lastPlayedByChat ? lastPlayedByChat[id] : null,
    ),
  };

  // No file in the base fixture has a mount-blob key, so these see no links.
  docMountBlobs = { findById: jest.fn(async () => null) };
  docMountFileLinks = { findByFileId: jest.fn(async () => []) };

  mockGetRepositories.mockReturnValue({ characters, chats, docMountBlobs, docMountFileLinks, files: { delete: mockRowDelete } } as any);

  // Keep-set ids resolve to their content hashes (legacy files.id shape here).
  const shaById: Record<string, string> = { 'bg-current': 'sha-current', 'av-current': 'sha-avc' };
  mockResolveAvatar.mockImplementation(async (id) =>
    id && shaById[id] ? ({ id, via: 'legacy-row', sha256: shaById[id] } as any) : null,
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
    // Each by its link, where it is; the row behind it goes after.
    expect(mockRowDelete.mock.calls.map((c) => (c as unknown[])[0]).sort()).toEqual(['av-old', 'bg-old1', 'bg-old2']);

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

  describe('judging the vault links a delete would take', () => {
    // A generated avatar whose bytes live in a character vault. Its files.sha256
    // disagrees with the vault's hash, so the sha-based album check sees nothing
    // — the shape that let Friday's Laura lose her default avatar.
    const vaultAvatar: Picture = {
      ...genFile('vault-av', 'sha-vault'),
      relativePath: 'images/history/avatar_Laura_0.webp',
      row: { id: 'vault-av', sha256: 'sha-stale-row', storageKey: 'mount-blob:vault-mp:blob-1' },
    };

    function withVaultLinks(links: Array<{ id: string; relativePath: string }>) {
      filed = { 'chat-stale': [vaultAvatar] };
      docMountBlobs.findById.mockImplementation(async (id: string) =>
        id === 'blob-1' ? { id: 'blob-1', fileId: 'mount-file-1' } : null,
      );
      docMountFileLinks.findByFileId.mockImplementation(async (id: string) =>
        id === 'mount-file-1' ? links : [],
      );
    }

    it('keeps an image whose vault link is a character default (link id, not files.id)', async () => {
      withVaultLinks([
        { id: 'link-history', relativePath: 'images/history/avatar_Laura_1.webp' },
        { id: 'link-photo', relativePath: 'photos/avatar_Laura_1.webp' },
      ]);
      characters.findByDefaultImageId.mockImplementation(async (id: string) =>
        id === 'link-photo' ? [{ id: 'laura' }] : [],
      );

      await collapseStaleChatAssets(NOW);

      expect(mockStoreDelete).not.toHaveBeenCalled();
    });

    it('keeps an image with a photos/ link even when no character points at it', async () => {
      withVaultLinks([{ id: 'link-photo', relativePath: 'photos/kept.webp' }]);
      await collapseStaleChatAssets(NOW);
      expect(mockStoreDelete).not.toHaveBeenCalled();
    });

    it('keeps an image whose vault link id is the chat\'s current avatar', async () => {
      withVaultLinks([{ id: 'av-current', relativePath: 'images/history/current.webp' }]);
      await collapseStaleChatAssets(NOW);
      expect(mockStoreDelete).not.toHaveBeenCalled();
    });

    it('still reaps a superseded avatar whose only link is its history copy', async () => {
      withVaultLinks([{ id: 'link-history', relativePath: 'images/history/old.webp' }]);
      await collapseStaleChatAssets(NOW);
      expect(deletedLinkIds()).toEqual(['vault-av']);
      expect(mockStoreDelete).toHaveBeenCalledWith({ mountPointId: 'mp-lantern', relativePath: 'images/history/avatar_Laura_0.webp' });
      expect(mockRowDelete).toHaveBeenCalledWith('vault-av');
    });

    it('skips the chat (deletes nothing) when the blob lookup fails', async () => {
      withVaultLinks([]);
      docMountBlobs.findById.mockRejectedValue(new Error('mount index not initialized'));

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
    it('deletes an alias-only row\'s link where it is, then the row', async () => {
      filed = {
        'chat-stale': [{ ...genFile('link-old', 'sha-old'), row: { id: 'row-old', sha256: 'sha-old', mountLinkId: null } }],
      };

      await collapseStaleChatAssets(NOW);

      expect(mockFindRow).toHaveBeenCalledWith('link-old', expect.anything());
      expect(mockStoreDelete).toHaveBeenCalledTimes(1);
      expect(mockStoreDelete).toHaveBeenCalledWith({ mountPointId: 'mp-lantern', relativePath: 'generated/link-old.webp' });
      expect(mockRowDelete).toHaveBeenCalledTimes(1);
      expect(mockRowDelete).toHaveBeenCalledWith('row-old');
    });

    it('deletes a moved link in the store it is in now, not the one its row\'s key names', async () => {
      filed = {
        'chat-stale': [{
          ...genFile('link-moved', 'sha-moved'),
          relativePath: 'generated/link-moved.webp',
          row: { id: 'row-moved', sha256: 'sha-moved', storageKey: 'mount-blob:mp-old-store:blob-9', mountLinkId: 'link-moved' },
        }],
      };

      await collapseStaleChatAssets(NOW);

      // The record's link is in mp-lantern now; the row's key still names mp-old-store.
      expect(mockStoreDelete).toHaveBeenCalledWith({ mountPointId: 'mp-lantern', relativePath: 'generated/link-moved.webp' });
      expect(mockRowDelete).toHaveBeenCalledWith('row-moved');
    });

    it('keeps an alias-only row a character still names by its row id', async () => {
      filed = {
        'chat-stale': [{ ...genFile('link-old', 'sha-old'), row: { id: 'row-old', sha256: 'sha-old', mountLinkId: null } }],
      };
      characters.findByAvatarOverrideImageId.mockImplementation(async (id: string) =>
        id === 'row-old' ? [{ id: 'char-y' }] : [],
      );

      await collapseStaleChatAssets(NOW);

      expect(mockStoreDelete).not.toHaveBeenCalled();
    });

    it('deletes a link with no row through its store\'s delete door', async () => {
      filed = {
        'chat-stale': [{ ...genFile('link-bare', 'sha-bare'), relativePath: 'generated/bare.webp', row: null }],
      };

      const summary = await collapseStaleChatAssets(NOW);

      expect(mockStoreDelete).toHaveBeenCalledWith({ mountPointId: 'mp-lantern', relativePath: 'generated/bare.webp' });
      expect(mockRowDelete).not.toHaveBeenCalled();
      expect(summary.filesDeleted).toBe(1);
      expect(summary.bytesReleasedEstimate).toBe(100);
    });

    it('keeps a link with no row when its store refuses the delete', async () => {
      filed = { 'chat-stale': [{ ...genFile('link-bare', 'sha-bare'), row: null }] };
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
