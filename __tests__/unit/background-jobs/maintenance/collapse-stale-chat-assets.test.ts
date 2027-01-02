import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { collapseStaleChatAssets } from '@/lib/background-jobs/maintenance/collapse-stale-chat-assets';
import { readStoredFileBytes, resolveStoredFileImage } from '@/lib/files/stored-file-ref';
import { findStoredFilesBySubject } from '@/lib/files/stored-file-records';
import { readPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { deleteFile } from '@/lib/mount-index/file-ops';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories';

const mockWarn = jest.fn();
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = ({ module }: { module?: string } = {}) => ({
    ...logger, warn: (...args: unknown[]) => { if (module === 'maintenance.collapse-stale-chat-assets') mockWarn(...args); },
  });
  return { logger };
});

jest.mock('@/lib/instance-settings', () => ({
  getDataRetentionSettings: jest.fn(async () => ({ staleChatDays: 30 })),
  getBuiltInStoreIdOrThrow: jest.fn(async () => 'mp-lantern'),
}));
jest.mock('@/lib/files/stored-file-ref', () => ({ resolveStoredFileImage: jest.fn(), readStoredFileBytes: jest.fn() }));
jest.mock('@/lib/files/stored-file-records', () => ({ ...jest.requireActual('@/lib/files/stored-file-records'), findStoredFilesBySubject: jest.fn() }));
jest.mock('@/lib/photos/photo-link-summary', () => ({ readPhotoLinkSummaryBySha256: jest.fn() }));
jest.mock('@/lib/mount-index/file-ops', () => ({ deleteFile: jest.fn() }));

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
  mountPointId?: string;
  generationKey?: string | null;
  generationModeration?: string | null;
  tags?: string[];
  createdAt?: string;
  refiledFromFolder?: string | null;
  originalFileName?: string | null;
  /** When the link was made; a move does not change it. */
  linkedAt?: string;
  /** When it was filed for the chat. */
  filedAt?: string;
}

/** A backdrop, where the Lantern stores one. */
function genFile(id: string, sha256: string): Picture {
  return { id, sha256, source: 'GENERATED', category: 'IMAGE' };
}

/** A portrait as the avatar job stores one: in the character's own vault, with the outfit's key. */
function portrait(id: string, sha256: string, more: Partial<Picture> = {}): Picture {
  return {
    ...genFile(id, sha256), mountPointId: 'vault-1', relativePath: `images/history/${id}.webp`,
    generationKey: 'green-coat', tags: ['char-1'], createdAt: isoDaysAgo(60), originalFileName: 'avatar_Hesper_1700000000000.webp', ...more,
  };
}

const pathOf = (p: Picture) => p.relativePath ?? `generated/${p.id}.webp`;
const linkOf = (p: Picture) => ({
  id: p.id, mountPointId: p.mountPointId ?? 'mp-lantern', relativePath: pathOf(p), fileId: `content-${p.sha256}`, sha256: p.sha256, fileSizeBytes: 100,
  fileName: path.posix.basename(pathOf(p)), createdAt: p.linkedAt ?? isoDaysAgo(90),
  originalFileName: p.originalFileName === undefined ? 'story_background_1700000000000.webp' : p.originalFileName,
});
const metaOf = (p: Picture) => ({
  linkId: p.id, source: p.source ?? 'GENERATED', category: p.category ?? 'IMAGE', tags: p.tags ?? [], createdAt: p.createdAt ?? isoDaysAgo(50),
  generationKey: p.generationKey ?? null, generationModeration: p.generationModeration ?? null, refiledFromFolder: p.refiledFromFolder ?? null,
});
const record = (p: Picture) => ({ linkId: p.id, link: linkOf(p), meta: metaOf(p) });

/** What each chat has filed for it. */
let filed: Record<string, Picture[]>;
/** Pictures that are there and are not filed for the chat. */
let elsewhere: Picture[];
/** Link id to the character using it. */
let pictureUsers: Record<string, string>;
/** The messages with attachments: which chat, and the id each names. */
let attachments: Array<{ chatId: string; fileId: string }>;
/** The same, of messages that are stored after the sweep's pass over them. */
let lateAttachments: Array<{ chatId: string; fileId: string }>;
/** The projects' own stores. */
let projects: Array<{ id: string; name: string | null; storeId: string | null }>;
/** The chats as they are when one is read again. */
let chatsNow: Record<string, unknown>;
/** The images the avatar timeline names. */
let drawn: string[];
/** What else a picture is filed for. */
let subjects: Record<string, string[]>;
let repos: FakeRepositories;

const pictures = () => [...Object.values(filed).flat(), ...elsewhere];

/**
 * The link ids the sweep deleted (refactor 4.17 Phase 8 part 2: every
 * candidate goes by its link, through its store's delete door), read back
 * from the store deletes' paths.
 */
function deletedLinkIds(): string[] {
  return mockStoreDelete.mock.calls.map(([input]) =>
    pictures().find((p) => pathOf(p) === input.relativePath)?.id ?? input.relativePath);
}
/** From the re-ask on, a picture is another one than the sweep judged. */
const whenReadAgain = (id: string, change: Partial<Picture> & { fileId?: string }) => {
  const read = repos.mocks.docMountFileLinks.findByIdsWithContent.getMockImplementation()!;
  repos.mocks.docMountFileLinks.findByIdsWithContent.mockImplementation(async (ids) => {
    for (const picture of pictures()) if (picture.id === id) Object.assign(picture, change);
    const links = await read(ids);
    return links.map((link) => (link.id === id && change.fileId ? { ...link, fileId: change.fileId } : link));
  });
};
const sweep = async () => {
  await collapseStaleChatAssets(NOW);
  return deletedLinkIds().sort();
};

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
      portrait('av-current', 'sha-avc', { createdAt: isoDaysAgo(45) }),
      portrait('av-old', 'sha-avold'),
      genFile('album-saved', 'sha-album'), // kept to a vault album — must survive
      genFile('char-default', 'sha-cd'), // promoted to a character default — must survive
      genFile('bg-dup', 'sha-current'), // dedup copy of the current bg — must survive
      // not GENERATED → never a candidate
      { id: 'plain-upload', sha256: 'sha-up', source: 'UPLOADED', category: 'IMAGE' },
    ],
  };
  elsewhere = [];
  pictureUsers = { 'char-default': 'char-x' };
  attachments = [];
  lateAttachments = [];
  projects = [];
  chatsNow = { 'chat-stale': staleChat, 'chat-active': activeChat };
  drawn = [];
  subjects = {};
  mockFiled.mockImplementation(async (chatId: string) => (filed[chatId] ?? []).map(record) as any);
  mockStoreDelete.mockImplementation(async (input) => ({ deleted: true, mountPointId: input.mountPointId, path: input.relativePath }));

  repos = useFakeRepositories({
    characters: {
      findPictureUsers: async (ids) => ids.filter((id) => pictureUsers[id])
        .map((linkId) => ({ linkId, characterId: pictureUsers[linkId], name: 'Ottoline', usage: 'default' as const })),
    },
    chats: {
      findAll: async () => [staleChat, activeChat] as never,
      getLastPlayedMessageAt: async (id) => lastPlayedByChat[id] ?? null,
      findById: async (id) => (chatsNow[id] ?? null) as never,
      findAttachmentUses: async (ids) => attachments.filter((use) => ids.includes(use.fileId)).map((use, n) => ({ ...use, messageId: `message-${n}` })),
      findAttachmentUsesInSlices: async (ids, after = null) => ({
        uses: (after ? lateAttachments : attachments).filter((use) => ids.includes(use.fileId)).map((use, n) => ({ ...use, messageId: `message-${n}` })),
        readTo: { rowid: 7, id: 'message-7' },
      }),
      findShownPictures: async () => [],
      findExistingIds: async (ids) => new Set(ids.filter((id) => id.startsWith('chat-'))),
    },
    projects: { findNamesAndStores: async () => projects },
    users: { findImages: async () => [] },
    avatarTimeline: { findImagesNamed: async (ids) => new Set(ids.filter((id) => drawn.includes(id))) },
    docMountPoints: {
      findById: async (id) => ({ id, storeType: id.startsWith('vault') ? 'character' : 'documents', mountType: 'database', basePath: '' }) as never,
    },
    docMountDocuments: { findManyByMountPointsAndPath: async (ids) => ids.map((mountPointId) => ({ mountPointId, content: '{}' })) as never },
    docMountFileLinks: {
      findByIdsWithContent: async (ids) => pictures().filter((p) => ids.includes(p.id)).map(linkOf) as never,
    },
    docMountLinkMeta: {
      findByGenerationKey: async (key) => pictures().filter((p) => p.generationKey === key).map(metaOf) as never,
      findFilingTimes: async (subject) => new Map((filed[subject] ?? []).map((p) => [p.id, p.filedAt ?? isoDaysAgo(50)])),
      findByLinkIdsOrThrow: async (ids) => new Map(pictures().filter((p) => ids.includes(p.id)).map((p) => [p.id, metaOf(p)])) as never,
      findByLinkIds: async (ids) => new Map(pictures().filter((p) => ids.includes(p.id)).map((p) => [p.id, metaOf(p)])) as never,
      findSubjectsByLinkIds: async (ids) => new Map(ids.map((id) => [id, ['chat-stale', ...(subjects[id] ?? [])]])),
    },
    docMountLinkAliases: {
      findLegacyFileIdsByLinkId: async (id) => [`row-${id}`],
      findLinkIdsByLegacyFileIds: async () => new Map(),
    },
  });

  // Keep-set ids resolve to their content hashes.
  const shaById: Record<string, string> = { 'bg-current': 'sha-current', 'av-current': 'sha-avc' };
  mockResolveAvatar.mockImplementation(async (id) =>
    id && shaById[id] ? ({ id, linkId: id, via: 'link', sha256: shaById[id] } as any) : null,
  );

  // What the real lookup answers: every link to the bytes, the picture's own
  // among them, so a portrait always has one in a character's vault.
  mockLinkSummary.mockImplementation(async (sha) => {
    const linkers = pictures().filter((p) => p.sha256 === sha).map((p) => ({
      linkId: p.id, mountPointId: p.mountPointId ?? 'mp-lantern', relativePath: pathOf(p),
      mountStoreType: p.mountPointId?.startsWith('vault') ? 'character' : 'documents', isPhotoAlbum: pathOf(p).startsWith('photos/'),
    }));
    if (sha === 'sha-album') linkers.push({ linkId: 'kept', mountPointId: 'vault-1', relativePath: 'photos/kept.webp', mountStoreType: 'character', isPhotoAlbum: true });
    return { count: linkers.length, linkers } as any;
  });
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
    repos.mocks.chats.findAll.mockResolvedValue([freshlyWhisperedChat, activeChat] as never);
    chatsNow['chat-stale'] = freshlyWhisperedChat;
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
        await fs.mkdir(path.join(shelf, 'restored', 'story-backgrounds'), { recursive: true });
        await fs.symlink('restored/story-backgrounds', path.join(shelf, 'photos'));
        repos.mocks.docMountPoints.findById.mockImplementation(
          async (id: string) => ({ id, mountType: 'filesystem', basePath: shelf, enabled: true }) as any);
        filed = { 'chat-stale': [
          { ...genFile('link-kept', 'sha-kept'), relativePath: 'restored/story-backgrounds/kept.webp' },
          { ...genFile('link-old', 'sha-old'), relativePath: 'generated/old.webp' },
        ] };
        await collapseStaleChatAssets(NOW);
        expect(deletedLinkIds()).toEqual(['link-old']);

        // Frozen and never scanned, the folder is not asked, and nothing goes on a guess.
        mockStoreDelete.mockClear();
        repos.mocks.docMountPoints.findById.mockImplementation(
          async (id: string) => ({ id, mountType: 'filesystem', basePath: shelf, enabled: false, lastScannedAt: null }) as any);
        await collapseStaleChatAssets(NOW);
        expect(deletedLinkIds()).toEqual([]);
      } finally {
        await fs.rm(shelf, { recursive: true, force: true });
      }
    });

    it('still reaps a superseded avatar whose only link is its history copy', async () => {
      filed = { 'chat-stale': [portrait('vault-av', 'sha-vault', { relativePath: 'images/history/avatar_old_0.webp' })] };
      elsewhere = [portrait('vault-av-new', 'sha-newer', { createdAt: isoDaysAgo(41) })];
      await collapseStaleChatAssets(NOW);
      expect(deletedLinkIds()).toEqual(['vault-av']);
      expect(mockStoreDelete).toHaveBeenCalledWith({ mountPointId: 'vault-1', relativePath: 'images/history/avatar_old_0.webp', linkId: 'vault-av' });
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

/** A quiet chat with one superseded portrait. A newer one of the same outfit was made for another chat. */
const withOldPortrait = (more: Partial<Picture> = {}) => {
  filed = { 'chat-stale': [portrait('av-old', 'sha-avold', more)] };
  elsewhere = [portrait('av-newer', 'sha-newer', { createdAt: isoDaysAgo(41) })];
};

describe('which superseded portraits go (L212)', () => {
  it('removes one that only its own link in the vault holds', async () => {
    withOldPortrait();
    expect(await sweep()).toEqual(['av-old']);
  });

  it('keeps one that an old line draws with', async () => {
    withOldPortrait();
    drawn = ['av-old'];
    expect(await sweep()).toEqual([]);
  });

  it('keeps one that the timeline names by the id it had before 4.17', async () => {
    withOldPortrait();
    drawn = ['row-av-old'];
    expect(await sweep()).toEqual([]);
  });

  it('keeps the newest for each outfit, and removes the older ones', async () => {
    filed = { 'chat-stale': [
      portrait('coat-old', 'sha-1', { createdAt: isoDaysAgo(70) }),
      portrait('coat-new', 'sha-2', { createdAt: isoDaysAgo(65) }),
      portrait('gown-only', 'sha-3', { createdAt: isoDaysAgo(90), generationKey: 'silk-gown' }),
    ] };
    expect(await sweep()).toEqual(['coat-old']);
  });

  it('keeps the newest for an outfit for each character: two can share a description', async () => {
    withOldPortrait({ tags: ['char-2'] });
    expect(await sweep()).toEqual([]);
  });

  it('keeps the newest that a chat without the uncensored desk may use again', async () => {
    withOldPortrait();
    elsewhere[0].generationModeration = 'uncensored';
    expect(await sweep()).toEqual([]);
  });

  it('keeps one that records no outfit, or no character: whether it is the newest cannot be told', async () => {
    filed = { 'chat-stale': [portrait('no-key', 'sha-1', { generationKey: null }), portrait('no-tag', 'sha-2', { tags: [] })] };
    elsewhere = [portrait('av-newer', 'sha-newer', { createdAt: isoDaysAgo(41) })];
    expect(await sweep()).toEqual([]);
  });

  it('keeps one whose bytes are in another vault place', async () => {
    withOldPortrait();
    elsewhere.push(portrait('copy', 'sha-avold', { relativePath: 'images/sketches/fern.webp', generationKey: null }));
    expect(await sweep()).toEqual([]);
  });

  it('keeps one that somebody moved to another folder of the vault', async () => {
    withOldPortrait({ relativePath: 'images/history/favourites/fern.webp' });
    expect(await sweep()).toEqual([]);
  });

  it('deletes nothing of the chat when the timeline cannot be read', async () => {
    repos.failReads('avatarTimeline', 'findImagesNamed');
    expect(await sweep()).toEqual([]);
  });

  it('keeps one when the portraits of its outfit cannot be read', async () => {
    withOldPortrait();
    repos.failReads('docMountLinkMeta', 'findByGenerationKey');
    expect(await sweep()).toEqual([]);
  });
});

describe('which pictures are ever candidates (L358)', () => {
  const sketch: Picture = { id: 'sketch', sha256: 'sha-sketch', relativePath: 'tool/sketch.webp', originalFileName: 'generated_1700000000000.webp' };

  it.each([['that a line of the quiet chat shows', true], ['that no line shows', false]])('never removes a picture made with the image tool %s', async (_which, isShown) => {
    filed['chat-stale'].push(sketch);
    if (isShown) attachments = [{ fileId: 'sketch', chatId: 'chat-stale' }];
    expect(await sweep()).toEqual(['av-old', 'bg-old1', 'bg-old2']);
  });

  it.each([
    ['in no folder that says so', { relativePath: 'recovered/fern.webp' }],
    ['in a folder called generated in a store of the person', { relativePath: 'generated/fern.webp', mountPointId: 'mp-shelf' }],
    ['in a folder called images/history in a store of the person', { relativePath: 'images/history/fern.webp', mountPointId: 'mp-shelf' }],
  ])('keeps a picture whose kind cannot be told: %s', async (_where, place) => {
    filed = { 'chat-stale': [{ ...genFile('unknown', 'sha-unknown'), ...place }] };
    expect(await sweep()).toEqual([]);
  });

  it('knows a backdrop that an upgrade, a restore or an import filed again', async () => {
    filed = { 'chat-stale': [
      { ...genFile('refiled', 'sha-1'), relativePath: 'recovered/fern.webp', mountPointId: 'mp-uploads', refiledFromFolder: '/story-backgrounds/' },
      { ...genFile('imported', 'sha-2'), relativePath: 'imported/story-backgrounds/fern.webp', mountPointId: 'mp-uploads' },
      { ...genFile('tool-refiled', 'sha-3'), relativePath: 'recovered/sketch.webp', mountPointId: 'mp-uploads', refiledFromFolder: '/tool/' },
    ] };
    expect(await sweep()).toEqual(['imported', 'refiled']);
  });

  it.each([
    ['by its link', 'bg-old1'],
    ['by its content, as some old lines do', 'content-sha-old1'],
  ])('keeps a superseded backdrop that a message of another chat shows, named %s', async (_how, fileId) => {
    attachments = [{ fileId, chatId: 'chat-active' }];
    expect(await sweep()).toEqual(['av-old', 'bg-old2']);
  });

  it('removes a superseded backdrop that only its own chat\'s messages show', async () => {
    attachments = [{ fileId: 'bg-old1', chatId: 'chat-stale' }];
    expect(await sweep()).toEqual(['av-old', 'bg-old1', 'bg-old2']);
  });

  it.each([
    ['the messages', 'chats', 'findAttachmentUsesInSlices'],
    ['the chat itself', 'chats', 'findById'],
    ['the times of filing', 'docMountLinkMeta', 'findFilingTimes'],
    ['the last line of the chat', 'chats', 'getLastPlayedMessageAt'],
    ['the chats that show a picture', 'chats', 'findShownPictures'],
    ['the chats a picture is filed for', 'chats', 'findExistingIds'],
    ['the projects', 'projects', 'findNamesAndStores'],
    ['the operator', 'users', 'findImages'],
    ['the characters', 'characters', 'findPictureUsers'],
  ] as const)('deletes nothing of the chat when %s cannot be read', async (_what, repo, method) => {
    subjects = { 'bg-old1': ['char-1'] };
    repos.failReads(repo, method as never);
    expect(await sweep()).toEqual([]);
  });

  it.each([
    ['another chat shows as its backdrop or a portrait', () => {
      repos.mocks.chats.findShownPictures.mockResolvedValue([{ fileId: 'bg-old1', chatId: 'chat-active' }]);
    }],
    ['its own chat took up again since the sweep read it', () => {
      repos.mocks.chats.findShownPictures.mockResolvedValue([{ fileId: 'bg-old1', chatId: 'chat-stale' }]);
    }],
    ['is filed for another chat too, whose gallery lists it', () => { subjects = { 'bg-old1': ['char-1', 'chat-active'] }; }],
    ['is the operator\'s profile picture', () => { repos.mocks.users.findImages.mockResolvedValue(['/api/v1/files/bg-old1']); }],
    ['was set by hand as a face in a chat', () => { drawn = ['bg-old1']; }],
    ['was moved while the sweep ran', () => {
      whenReadAgain('bg-old1', { relativePath: 'photos/fern.webp' });
    }],
  ])('keeps a superseded backdrop that %s', async (_why, arrange) => {
    arrange();
    expect(await sweep()).toEqual(['av-old', 'bg-old2']);
  });
});

describe('a folder name alone makes no picture a candidate', () => {
  const places = ['mp-shelf', 'vault-1', 'mp-project'];
  beforeEach(() => { projects = [{ id: 'project-1', name: 'Herbarium', storeId: 'mp-project' }]; });

  it.each(places)('keeps an image-tool picture that was moved into story-backgrounds/ or character-avatars/ in %s', async (mountPointId) => {
    const moved = { mountPointId, originalFileName: 'generated_1700000000000.webp' };
    filed = { 'chat-stale': [
      { ...genFile('one', 'sha-1'), ...moved, relativePath: 'story-backgrounds/a.webp' },
      { ...genFile('two', 'sha-2'), ...moved, relativePath: 'character-avatars/b.webp' },
    ] };
    expect(await sweep()).toEqual([]);
  });

  it('keeps one that was moved into the Lantern\'s own folder of backdrops, and one whose first name is not known', async () => {
    filed = { 'chat-stale': [
      { ...genFile('moved', 'sha-1'), originalFileName: 'generated_1700000000000.webp' },
      { ...genFile('nameless', 'sha-2'), originalFileName: null },
    ] };
    expect(await sweep()).toEqual([]);
  });

  it('takes a backdrop or an old portrait from a project\'s own store only', async () => {
    const pair = (mountPointId: string): Picture[] => [
      { ...genFile(`backdrop-${mountPointId}`, `sha-b-${mountPointId}`), mountPointId, relativePath: `story-backgrounds/${mountPointId}.webp` },
      portrait(`portrait-${mountPointId}`, `sha-p-${mountPointId}`, { mountPointId, relativePath: `character-avatars/${mountPointId}.webp` }),
    ];
    filed = { 'chat-stale': places.flatMap(pair) };
    elsewhere = [portrait('av-newer', 'sha-newer', { createdAt: isoDaysAgo(41) })];
    expect(await sweep()).toEqual(['backdrop-mp-project', 'portrait-mp-project']);
  });
});

describe('a picture that is less than a day old', () => {
  const anHourAgo = new Date(NOW - 60 * 60 * 1000).toISOString();
  it.each([
    ['its link was just made, as an import\'s is', { linkedAt: anHourAgo }],
    ['it was just painted', { createdAt: anHourAgo }],
    ['it was just filed for the chat, as an import that finds it here does', { filedAt: anHourAgo }],
    ['it has no readable time', { linkedAt: 'not a time' }],
  ])('stays: %s', async (_why, times) => {
    filed = { 'chat-stale': [{ ...genFile('fresh', 'sha-fresh'), ...times }, genFile('old', 'sha-old')] };
    expect(await sweep()).toEqual(['old']);
  });
});

describe('what a sweep asks, and how often', () => {
  const scans = () => repos.mocks.chats.findAttachmentUsesInSlices.mock.calls.filter(([, after]) => !after).length
    + repos.mocks.chats.findAttachmentUses.mock.calls.length;
  const manyChats = (pictureOf: (n: number) => Picture) => {
    const chats = Array.from({ length: 12 }, (_, n) => ({ ...staleChat, id: `chat-stale-${n}`, storyBackgroundImageId: null, characterAvatars: {} }));
    filed = Object.fromEntries(chats.map(({ id }, n) => [id, [pictureOf(n)]]));
    lastPlayedByChat = Object.fromEntries(chats.map(({ id }) => [id, isoDaysAgo(40)]));
    chatsNow = Object.fromEntries(chats.map((chat) => [chat.id, chat]));
    repos.mocks.chats.findAll.mockResolvedValue(chats as never);
    repos.mocks.docMountLinkMeta.findSubjectsByLinkIds.mockImplementation(async () => new Map());
  };

  it('reads no message for pictures that the timeline keeps', async () => {
    manyChats((n) => portrait(`worn-${n}`, `sha-${n}`));
    elsewhere = [portrait('av-newer', 'sha-newer', { createdAt: isoDaysAgo(41) })];
    drawn = Object.values(filed).flat().map(({ id }) => id);
    expect(await sweep()).toEqual([]);
    expect(scans()).toBe(0);
  });

  it('reads the messages once for all the chats', async () => {
    manyChats((n) => genFile(`old-${n}`, `sha-${n}`));
    expect(await sweep()).toHaveLength(12);
    expect(scans()).toBe(1);
  });
});

describe('a use that is set while the sweep runs', () => {
  const whenTheFirstGoes = (act: () => void) => mockStoreDelete.mockImplementationOnce(async (input) => {
    act();
    return { deleted: true, mountPointId: input.mountPointId, path: input.relativePath };
  });
  beforeEach(() => { filed = { 'chat-stale': [genFile('first', 'sha-1'), genFile('second', 'sha-2')] }; });

  it.each([
    ['the timeline names it', () => { drawn = ['second']; }],
    ['a chat shows it', () => { repos.mocks.chats.findShownPictures.mockResolvedValue([{ fileId: 'second', chatId: 'chat-stale' }]); }],
    ['a character uses it', () => { pictureUsers = { second: 'char-1' }; }],
    ['a message of another chat carries it', () => { lateAttachments = [{ fileId: 'second', chatId: 'chat-active' }]; }],
    ['that cannot be read', () => { repos.failReads('avatarTimeline', 'findImagesNamed'); }],
  ])('keeps the picture: %s', async (_what, act) => {
    whenTheFirstGoes(act);
    expect(await sweep()).toEqual(['first']);
  });

  it.each<[string, Partial<Picture> & { fileId?: string }]>([
    ['its bytes are others', { sha256: 'sha-uploaded' }],
    ['it is another file', { fileId: 'content-other' }],
    ['it is an upload now', { source: 'UPLOADED' }],
    ['it is no picture now', { category: 'DOCUMENT' }],
    ['it was filed again a moment ago', { createdAt: new Date(NOW).toISOString() }],
    ['its name is no backdrop\'s any more', { originalFileName: 'fern.webp' }],
  ])('keeps what stands in its place under the same link: %s', async (_what, change) => {
    whenReadAgain('second', change);
    expect(await sweep()).toEqual(['first']);
  });

  it('keeps a file on disk that is not the one the index knows, or that cannot be read', async () => {
    const bytes = { first: Buffer.from('dusk'), second: Buffer.from('dawn') };
    const sha256 = sha256OfBuffer(bytes.first);
    filed = { 'chat-stale': ['first', 'second', 'third'].map((id) => ({ ...genFile(id, sha256), source: 'GENERATED' })) };
    const read = repos.mocks.docMountFileLinks.findByIdsWithContent.getMockImplementation()!;
    repos.mocks.docMountFileLinks.findByIdsWithContent.mockImplementation(async (ids) =>
      (await read(ids)).map((link) => ({ ...link, source: 'filesystem' as const })));
    mockFiled.mockImplementation(async (chatId) => (filed[chatId] ?? []).map(record)
      .map((r) => ({ ...r, link: { ...r.link, source: 'filesystem' } })) as any);
    jest.mocked(readStoredFileBytes).mockImplementation(async ({ id }) => {
      if (id === 'third') throw new Error('The drive does not answer');
      return { bytes: bytes[id as 'first' | 'second'] } as never;
    });
    expect(await sweep()).toEqual(['first']);
  });

  it('goes by the chat as it is now, also for a copy of the same bytes', async () => {
    chatsNow['chat-stale'] = { ...staleChat, storyBackgroundImageId: 'bg-new' };
    mockResolveAvatar.mockImplementation(async (id) => (id === 'bg-new' ? { id, linkId: id, via: 'link', sha256: 'sha-2' } as any : null));
    expect(await sweep()).toEqual(['first']);
  });

  it('leaves a chat alone that somebody speaks in meanwhile', async () => {
    repos.mocks.chats.getLastPlayedMessageAt.mockImplementation(async (id) =>
      (id === 'chat-stale' && repos.mocks.chats.findAttachmentUsesInSlices.mock.calls.length > 0 ? isoDaysAgo(0) : lastPlayedByChat[id] ?? null));
    expect(await sweep()).toEqual([]);
  });
});

describe('what a sweep could not do is counted', () => {
  it.each([
    ['a project has no settings', () => { projects = [{ id: 'project-1', name: 'Herbarium', storeId: null }]; }, 'Herbarium'],
    ['a character\'s list of avatars is damaged', () => { repos.failReads('characters', 'findPictureUsers'); }, 'characters'],
  ])('stops once, before it reads a message: %s', async (_what, arrange, why) => {
    arrange();
    const summary = await collapseStaleChatAssets(NOW);
    expect(summary).toMatchObject({ staleChats: 1, filesDeleted: 0, chatsNotDone: 1, notDoneBecause: [expect.stringContaining(why)] });
    expect(mockFiled).not.toHaveBeenCalled();
    expect(repos.mocks.chats.findAttachmentUsesInSlices).not.toHaveBeenCalled();
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it('counts a store that takes no delete now, and a picture that could not be judged', async () => {
    filed = { 'chat-stale': [genFile('shut', 'sha-shut'), genFile('unknown', 'sha-unknown')] };
    mockStoreDelete.mockRejectedValue(new Error('This document store is switched off.'));
    const real = mockLinkSummary.getMockImplementation()!;
    mockLinkSummary.mockImplementation(async (sha) => {
      if (sha === 'sha-unknown') throw new Error('The album could not be read');
      return real(sha);
    });
    expect(await collapseStaleChatAssets(NOW)).toMatchObject({
      filesDeleted: 0, chatsNotDone: 0, picturesRefused: 1, picturesNotJudged: 1,
      notDoneBecause: ['The album could not be read', 'This document store is switched off.'],
    });
  });

  it('says nothing was left undone on an ordinary day', async () => {
    expect(await collapseStaleChatAssets(NOW)).toMatchObject({ chatsNotDone: 0, picturesRefused: 0, picturesNotJudged: 0, notDoneBecause: [] });
    expect(mockWarn).not.toHaveBeenCalled();
  });
});
