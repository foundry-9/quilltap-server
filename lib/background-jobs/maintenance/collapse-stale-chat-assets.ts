/**
 * Stale-chat asset collapse
 *
 * When a chat has gone quiet (no activity for the stale-chat window), the story
 * backdrops and outfit portraits it accumulated over its lifetime are mostly
 * dead weight. This sweep deletes the superseded ones, and the bytes with them
 * when no other link holds them.
 *
 * It is gated on CHAT staleness, never per-asset age: an active chat is never
 * touched no matter how many backgrounds it has piled up. It removes no message
 * and no memory.
 *
 * ## Why this runs on the parent process
 * Deletion bottoms out in `docMountFileLinks.deleteWithGC`, which opens a write
 * transaction on the raw mount-index DB. That is impossible in the forked job
 * child (readonly connection + buffered writes), so this is invoked inline by
 * the parent-side maintenance scheduler, not as a background job.
 *
 * ## What may go
 * Only a superseded story backdrop or outfit portrait (the owner's ruling, D20
 * in docs/developer/features/refactor-5-1.md; refactor 5.1, S11.P11). A
 * candidate is a picture filed for the chat (a subject of its link) whose meta
 * says GENERATED / IMAGE, that is where the Lantern stores a backdrop or the
 * avatar job a portrait, and that bears the mark of it: the name a backdrop was
 * stored under, or a portrait's key ({@link kindsOf}). A picture made with the
 * image tool has neither, wherever somebody moves it. One whose kind cannot be
 * told is never a candidate, nor is one less than a day old ({@link isNew}).
 *
 * ## What stays
 * When unsure, a candidate stays. It stays when any of these holds:
 *  - the chat shows it now, by its id or by the same bytes;
 *  - an album holds it, or any place in a character's vault other than a
 *    portrait's own link there ({@link skipReason});
 *  - it is a portrait and the newest of its outfit, which the avatar cache may
 *    hand out again, or it records no outfit;
 *  - something still shows it ({@link whatStillShows}): an old line of any chat
 *    (the avatar timeline), a message of another chat, another chat's backdrop or
 *    portraits, another chat it is filed for, a character, a project or the
 *    operator's profile.
 *
 * A message of the quiet chat itself does not protect a picture: the Lantern
 * announces every backdrop, so none would ever go. What the text of a line shows
 * is no use, as everywhere; only attachments count.
 *
 * ## How it goes
 * 1. What no chat decides (projects, characters, the profile) is read once. When
 *    it cannot be, the sweep stops there: any picture may be in use.
 * 2. Each quiet chat is gone through for its superseded pictures.
 * 3. What still shows them is asked once for all chats together. The messages
 *    come last, and only for pictures that nothing else keeps: one pass, in
 *    slices, and none when there is no such picture.
 * 4. Each picture is asked about again just before it goes: whether it is still
 *    the same picture, its chat as it is then, and the messages stored since.
 *
 * A read that fails is thrown, never taken for "nothing": in 2 it keeps the
 * picture, or all of the chat's, and in 1 and 3 every picture. The summary counts
 * what was not done and says why, and so does one warning.
 */

import { logger } from '@/lib/logger';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import { findPicturesShown } from '@/lib/files/files-of-deleted-chats';
import { filedFolderPaths, isRefiledPath } from '@/lib/files/refiled-folder';
import { readStoredFileBytes, resolveStoredFileImage } from '@/lib/files/stored-file-ref';
import { findStoredFilesByLinkIds, findStoredFilesBySubject, storedFileNameOf, type StoredFileRecord } from '@/lib/files/stored-file-records';
import { isVaultAvatarPath } from '@/lib/file-storage/bridge-path-helpers';
import { isReusableAvatar } from '@/lib/image-gen/avatar-cache';
import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';
import { isAvatarFile, isStoryBackgroundFile } from '@/lib/photos/generated-image-kind';
import { readPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { isInAlbum } from '@/lib/photos/album-places';
import type { MessageMark } from '@/lib/database/repositories/chats-messages.ops';
import type { ChatMetadata } from '@/lib/schemas/types';
import { resolveStaleChatDays, retentionCutoff } from './retention-constants';
import { getErrorMessage } from '@/lib/error-utils';
import { forEachRow } from '@/lib/utils/for-each-row';
import { sha256OfBuffer } from '@/lib/utils/sha256';

const moduleLogger = logger.child({ module: 'maintenance.collapse-stale-chat-assets' });

export interface StaleChatCollapseSummary {
  /** Total chats examined. */
  chatsScanned: number;
  /** Chats found stale (eligible for collapse). */
  staleChats: number;
  /** Stale chats from which at least one asset was deleted. */
  chatsCollapsed: number;
  /** Superseded generated pictures deleted (each a stored file, by its link). */
  filesDeleted: number;
  /**
   * Best-effort upper bound on bytes reclaimed (sum of deleted files' recorded
   * sizes). Actual reclaim is lower when bytes are shared via sha256 dedup and
   * survive the hard-link GC — we don't thread the per-link `fileGC` flag back
   * through the deletion chokepoint, so this is an estimate, not a guarantee.
   */
  bytesReleasedEstimate: number;
  /** Stale chats none of whose pictures could be judged, because a read failed. */
  chatsNotDone: number;
  /** Pictures, in the other chats, that were kept because a read failed. */
  picturesNotJudged: number;
  /** Pictures that were to go and whose store did not delete them: one that is switched off, for example. */
  picturesRefused: number;
  /** Why, each reason once. Empty when nothing was left undone. */
  notDoneBecause: string[];
}

/**
 * True when the chat's last *played* activity is older than the staleness
 * cutoff. "Played" means a message authored by a participant character or the
 * human user — `getLastPlayedMessageAt` excludes Staff / personified-feature
 * announcements (Lantern, Aurora, Host, Prospero, Carina, Concierge, Commonplace
 * Book, Ariel, Suparṇā, Librarian), which persist as `type: 'message'` rows and
 * therefore bump the chat's `lastMessageAt` even though no character actually
 * spoke. We must NOT let such a whisper keep a quiet chat's images alive.
 *
 * Falls back to `chat.updatedAt` only when the chat has no played messages at
 * all (a brand-new or transcript-less chat), matching the previous "unknown
 * activity — never touch" safety: a null/NaN timestamp is never stale.
 *
 * Exported as THE staleness gate for every stale-gated maintenance sweep
 * (asset collapse, cache collapse), so they can never disagree on what
 * "stale" means. Note that conversation-chunk embeddings are NOT stale-gated
 * any more — they are never cold-tiered, so the startup render/embed
 * reconcile treats every chat, stale or not, the same way.
 *
 * Takes only the fields it reads (`id`, `updatedAt`) so callers that scan
 * with raw SQL don't have to hydrate full ChatMetadata rows.
 *
 * @throws when the messages cannot be read: `updatedAt` stands in for a chat that
 *   has no played message, never for one that could not be asked
 */
export async function isStale(
  chat: Pick<ChatMetadata, 'id' | 'updatedAt'>,
  cutoffMs: number,
  repos: ReturnType<typeof getRepositories>,
): Promise<boolean> {
  const lastPlayedAt = await withStrictRepositoryFailures(() => repos.chats.getLastPlayedMessageAt(chat.id));
  const lastActivity = lastPlayedAt ?? chat.updatedAt;
  if (!lastActivity) return false; // unknown activity — never touch
  const ms = new Date(lastActivity).getTime();
  if (Number.isNaN(ms)) return false;
  return ms < cutoffMs;
}

/**
 * Walk every chat and apply `collapse` to each one that is stale at
 * `cutoffMs`. Chats are processed independently: a throw, also of the question
 * whether the chat is stale, is handed to `onFailure` and the walk continues, so
 * one bad chat cannot abort the rest.
 * Staleness is decided one chat at a time through {@link isStale} —
 * deliberately not batched — so every stale-gated sweep asks the identical
 * question. Others get a turn between chats, so a `chat` may be older than what
 * is stored: what a collapse goes by, it reads again.
 *
 * @returns how many chats were scanned and how many of them were stale
 */
export async function forEachStaleChat(
  repos: ReturnType<typeof getRepositories>,
  cutoffMs: number,
  collapse: (chat: ChatMetadata) => Promise<void>,
  onFailure: (chat: ChatMetadata, error: unknown) => void,
): Promise<{ chatsScanned: number; staleChats: number }> {
  const allChats = await repos.chats.findAll();
  let staleChats = 0;
  await forEachRow(allChats, async (chat) => {
    try {
      if (!(await isStale(chat, cutoffMs, repos))) return;
      staleChats++;
      await collapse(chat);
    } catch (error) {
      onFailure(chat, error);
    }
  });
  return { chatsScanned: allChats.length, staleChats };
}

/**
 * Build the keep-set for a chat: the ids it currently references plus their
 * resolved content hashes, so a current asset is protected whether a
 * candidate is the very link the chat binds or another link to its bytes.
 */
async function buildKeepSet(
  chat: ChatMetadata,
  repos: ReturnType<typeof getRepositories>,
): Promise<{ keepIds: Set<string>; keepShas: Set<string> }> {
  const keepIds = new Set<string>();
  const keepShas = new Set<string>();

  const candidateIds: string[] = [];
  if (chat.storyBackgroundImageId) candidateIds.push(chat.storyBackgroundImageId);

  // characterAvatars is an object map keyed by characterId:
  //   { [characterId]: { imageId, generatedAt, afterMessageCount } }
  const avatars = chat.characterAvatars;
  if (avatars && typeof avatars === 'object') {
    for (const entry of Object.values(avatars as Record<string, unknown>)) {
      if (entry && typeof entry === 'object') {
        const imageId = (entry as { imageId?: unknown }).imageId;
        if (typeof imageId === 'string' && imageId) candidateIds.push(imageId);
      }
    }
  }

  for (const id of candidateIds) {
    keepIds.add(id);
    // Let resolution errors propagate. An incomplete keep-set is dangerous:
    // a copy of the current background/avatar filed under another link is
    // guarded ONLY by its sha256 (the bound link id won't match the copy's),
    // so a transient resolve failure that drops the sha could make the
    // *current* asset look deletable. A throw here keeps every
    // picture of the chat ("when unsure, skip"), and the next sweep tries again. A clean `null` (the id
    // names no link) is safe: there is no live asset to protect.
    const resolved = await resolveStoredFileImage(id, repos);
    if (resolved?.sha256) keepShas.add(resolved.sha256);
  }

  return { keepIds, keepShas };
}

type PictureKind = 'backdrop' | 'portrait';

interface Candidate {
  chatId: string;
  record: StoredFileRecord;
  kind: PictureKind;
}

/**
 * How the Lantern has named every backdrop since there were any
 * (`handlers/story-background.ts`). The link keeps the name through a move, a
 * rename and an import. The image tool's pictures have another.
 */
const BACKDROP_NAME = /^story_background_/i;

/** For this long after it was made or filed, a picture may still be on its way into its chat. */
const NEW_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * Which of a chat's generated pictures are backdrops and which are portraits, by
 * link id; any other is left out. Told by where the picture is, or was filed
 * before an upgrade, a restore or an import filed it again: `generated/` counts
 * in the Lantern's own store only, `images/history/` in a character's vault only,
 * and the folders `story-backgrounds/` and `character-avatars/` in a project's own
 * store, where the jobs write them, or for a file that was filed again. In any
 * other store such a folder is the person's.
 *
 * The place alone is not enough, for somebody may have moved a picture there: a
 * backdrop has its name ({@link BACKDROP_NAME}), and a portrait its
 * `generationKey`, for which {@link skipReason} asks.
 */
async function kindsOf(
  records: readonly StoredFileRecord[],
  projectStores: ReadonlySet<string>,
  repos: ReturnType<typeof getRepositories>,
): Promise<Map<string, PictureKind>> {
  const kinds = new Map<string, PictureKind>();
  if (records.length === 0) return kinds;
  const folders = await filedFolderPaths(records.map(({ link }) => link), repos, { strict: true });
  const lantern = await getBuiltInStoreIdOrThrow('lanternBackgroundsMountPointId');
  const vaults = new Map<string, boolean>();
  await forEachRow(records, async ({ linkId, link }) => {
    const { mountPointId, relativePath } = link;
    const filed = { folderPath: isRefiledPath(relativePath) || projectStores.has(mountPointId) ? folders.get(linkId) : null };
    if (isStoryBackgroundFile(filed, mountPointId === lantern ? [relativePath] : [])) {
      if (BACKDROP_NAME.test(storedFileNameOf(link))) kinds.set(linkId, 'backdrop');
      return;
    }
    let isInVault = false;
    if (isVaultAvatarPath(relativePath)) {
      isInVault = vaults.get(mountPointId)
        ?? (await repos.docMountPoints.findById(mountPointId))?.storeType === 'character';
      vaults.set(mountPointId, isInVault);
    }
    if (isAvatarFile(filed, isInVault ? [relativePath] : [])) kinds.set(linkId, 'portrait');
  });
  return kinds;
}

/**
 * Whether a picture was made, stored or filed for the chat less than a day ago,
 * or may have been. A job stores its picture before the chat is pointed at it,
 * and an import files what its chats are to show before they show it; an import
 * that finds the bytes here files an old link, so the filing counts as well. Of
 * the three times the latest decides, and one that cannot be read counts as now.
 * A move changes none of them.
 */
function isNew({ link, meta }: StoredFileRecord, filedAt: string | undefined, now: number): boolean {
  const times = [link.createdAt, meta?.createdAt, filedAt].map((time) => Date.parse(String(time)));
  return !times.every((time) => time < now - NEW_FOR_MS);
}

/**
 * Why a candidate stays, as far as the picture itself and the chat tell, or null
 * when it may go if nothing else shows it ({@link whatStillShows}). Throws when
 * it cannot tell.
 */
async function skipReason(
  { record, kind }: Candidate,
  { keepIds, keepShas }: Awaited<ReturnType<typeof buildKeepSet>>,
  repos: ReturnType<typeof getRepositories>,
): Promise<string | null> {
  if (keepIds.has(record.linkId)) return 'current';
  if (record.link.sha256 && keepShas.has(record.link.sha256)) return 'current-sha';

  // Saved to an album, or linked into a vault: content somebody kept. The same
  // bytes are found in every store by their hash. A portrait's own link in the
  // vault is where the avatar job put it, and says nothing.
  if (record.link.sha256) {
    const summary = await readPhotoLinkSummaryBySha256(record.link.sha256, repos);
    const isOwnPlace = (linkId: string) => kind === 'portrait' && linkId === record.linkId;
    if (summary.linkers.some((l) => l.isPhotoAlbum || (l.mountStoreType === 'character' && !isOwnPlace(l.linkId)))) {
      return 'album-or-vault-link';
    }
  }

  // The link itself is an album picture: never a superseded leftover.
  if (await isInAlbum(record.link, repos, { strict: true })) return 'album-link';

  if (kind === 'portrait') {
    const isReusable = record.meta ? await isReusableAvatar(repos, record.meta) : null;
    if (isReusable === null) return 'no-outfit-recorded';
    if (isReusable) return 'newest-of-its-outfit';
  }
  return null;
}

/**
 * Which of these pictures something still shows, and what. A picture is asked
 * for by its link id, by its content's id, which some old lines hold, and by the
 * `files.id`s it had before 4.17. Each question is one read for all of them, the
 * cheap ones first, and a picture that one keeps is not asked about again. So
 * the messages are read only for those that nothing else keeps, and only the ones
 * stored after `messagesAfter`. `readTo` is where that reading ended.
 *
 * @throws when any of it cannot be read: then none of these pictures may go
 */
async function whatStillShows(
  candidates: readonly Candidate[],
  messagesAfter: MessageMark | null,
  repos: ReturnType<typeof getRepositories>,
): Promise<{ reasons: Map<string, string>; readTo: MessageMark | null }> {
  const reasons = new Map<string, string>();
  const named = new Map<string, Candidate[]>();
  await forEachRow(candidates, async (candidate) => {
    const { linkId, link } = candidate.record;
    for (const id of new Set([linkId, link.fileId, ...(await repos.docMountLinkAliases.findLegacyFileIdsByLinkId(linkId))])) {
      named.set(id, [...(named.get(id) ?? []), candidate]);
    }
  });
  const isKept = ({ record }: Candidate) => reasons.has(record.linkId);
  /** The ids of the pictures that nothing has kept so far. */
  const idsLeft = () => [...named].filter(([, by]) => !by.every(isKept)).map(([id]) => id);
  const keep = (id: string, reason: string, counts: (candidate: Candidate) => boolean = () => true): void => {
    for (const candidate of named.get(id) ?? []) {
      if (!isKept(candidate) && counts(candidate)) reasons.set(candidate.record.linkId, reason);
    }
  };

  for (const id of await repos.avatarTimeline.findImagesNamed(idsLeft())) keep(id, 'drawn-by-old-lines');
  if (candidates.every(isKept)) return { reasons, readTo: messagesAfter };

  // An import or a repeated upload can file one picture for two chats, and each
  // chat's gallery lists what is filed for it.
  const left = candidates.filter((candidate) => !isKept(candidate));
  const subjects = await repos.docMountLinkMeta.findSubjectsByLinkIds(left.map(({ record }) => record.linkId));
  const chats = await repos.chats.findExistingIds([...new Set([...subjects.values()].flat())]);
  if (!chats) throw new Error('The chats that the pictures are filed for could not be read');
  for (const candidate of left) {
    const isForAnother = (id: string) => id !== candidate.chatId && chats.has(id);
    if (subjects.get(candidate.record.linkId)?.some(isForAnother)) reasons.set(candidate.record.linkId, 'filed-for-another-chat');
  }

  for (const [id, use] of await findPicturesShown(idsLeft(), repos)) keep(id, use);
  if (candidates.every(isKept)) return { reasons, readTo: messagesAfter };

  const { uses, readTo } = await repos.chats.findAttachmentUsesInSlices(idsLeft(), messagesAfter);
  for (const { fileId, chatId } of uses) keep(fileId, 'message', (candidate) => candidate.chatId !== chatId);
  return { reasons, readTo };
}

/** What a sweep has done so far. */
class SweepTally {
  deleted = 0;
  bytes = 0;
  readonly chatsCollapsed = new Set<string>();
  readonly chatsNotDone = new Set<string>();
  readonly notJudged = new Set<string>();
  readonly refused = new Set<string>();
  readonly reasons = new Set<string>();

  chatNotDone(chatId: string, error: unknown): void {
    this.chatsNotDone.add(chatId);
    this.because(error, 'Kept every picture of a stale chat: what it goes by could not be read', { chatId });
  }

  pictureNotJudged({ chatId, record: { linkId } }: Candidate, error: unknown): void {
    this.notJudged.add(linkId);
    this.because(error, 'Kept a stale-chat asset whose uses could not be read', { chatId, linkId });
  }

  pictureRefused({ chatId, record: { linkId, link } }: Candidate, error: unknown): void {
    this.refused.add(linkId);
    this.because(error, 'Kept a stale-chat asset that its store did not delete', { chatId, linkId, mountPointId: link.mountPointId });
  }

  private because(error: unknown, message: string, at: Record<string, unknown>): void {
    const reason = getErrorMessage(error);
    this.reasons.add(reason);
    moduleLogger.debug(message, { ...at, error: reason });
  }

  /** One warning for the whole sweep, and none on an ordinary day. */
  warnOfWhatIsUndone(): void {
    if (this.reasons.size === 0) return;
    moduleLogger.warn('The clean-up of quiet chats left something undone; the next one tries again', {
      chatsNotDone: this.chatsNotDone.size,
      picturesNotJudged: this.notJudged.size,
      picturesRefused: this.refused.size,
      because: [...this.reasons],
      chatIds: [...this.chatsNotDone].slice(0, 20),
      linkIds: [...this.notJudged, ...this.refused].slice(0, 20),
    });
  }
}

const logKept = ({ chatId, record: { linkId }, kind }: Candidate, reason: string): void =>
  moduleLogger.debug('Kept stale-chat asset', { chatId, linkId, kind, reason });

/** What one sweep goes by. */
interface Sweep {
  now: number;
  cutoffMs: number;
  projectStores: ReadonlySet<string>;
  tally: SweepTally;
  repos: ReturnType<typeof getRepositories>;
  /** How far the messages have been read. */
  messagesReadTo: MessageMark | null;
}

/** The candidates among some pictures that are filed for a chat: see "What may go" in the module note. */
async function candidatesAmong(chatId: string, records: readonly StoredFileRecord[], { now, projectStores, repos }: Sweep): Promise<Candidate[]> {
  const generated = records.filter((record) => record.meta?.source === 'GENERATED' && record.meta.category === 'IMAGE');
  if (generated.length === 0) return [];
  const kinds = await kindsOf(generated, projectStores, repos);
  const filedAt = await repos.docMountLinkMeta.findFilingTimes(chatId);
  const candidates = generated.flatMap((record): Candidate[] => {
    const kind = kinds.get(record.linkId);
    if (kind && !isNew(record, filedAt.get(record.linkId), now)) return [{ chatId, record, kind }];
    moduleLogger.debug('Kept stale-chat asset', { chatId, linkId: record.linkId, reason: kind ? 'less-than-a-day-old' : 'not-a-backdrop-or-portrait' });
    return [];
  });
  moduleLogger.debug('Stale-chat collapse candidates', { chatId, asked: records.length, generated: generated.length, candidates: candidates.length });
  return candidates;
}

/** A stale chat's superseded pictures, as far as they and the chat tell. */
async function supersededIn(chatId: string, sweep: Sweep): Promise<Candidate[]> {
  const { repos, tally } = sweep;
  const candidates = await candidatesAmong(chatId, await findStoredFilesBySubject(chatId, repos), sweep);
  if (candidates.length === 0) return [];

  // The chat was read before the walk began, and others have had turns since.
  const chat = await repos.chats.findById(chatId);
  if (!chat) return [];
  const shownNow = await buildKeepSet(chat, repos);
  const superseded: Candidate[] = [];
  await forEachRow(candidates, async (candidate) => {
    try {
      const skip = await skipReason(candidate, shownNow, repos);
      if (skip) logKept(candidate, skip);
      else superseded.push(candidate);
    } catch (error) {
      tally.pictureNotJudged(candidate, error);
    }
  });
  return superseded;
}

/**
 * Why a picture that was to go stays after all, asked just before it goes:
 * everything that kept others, of the world as it is now. A chat may have been
 * given the picture back, somebody may have moved it or put another file in its
 * place under the same link, and another chat may carry it in a message stored
 * since the pass.
 */
async function whyItStays({ chatId, record: { linkId, link } }: Candidate, sweep: Sweep): Promise<string | null> {
  const { repos, cutoffMs } = sweep;
  // A file on disk can be another one before the index knows. First, for the
  // disk takes time, and what is asked after it is asked without a pause.
  if (link.source === 'filesystem') {
    const onDisk = await readStoredFileBytes(link, { unreadable: 'throw' });
    if (!onDisk) return 'already-gone';
    if (sha256OfBuffer(onDisk.bytes) !== link.sha256) return 'replaced-meanwhile';
  }
  const chat = await repos.chats.findById(chatId);
  if (!chat) return 'chat-gone';
  if (!(await isStale(chat, cutoffMs, repos))) return 'chat-active-again';
  const [there] = await findStoredFilesByLinkIds([linkId], repos);
  if (!there) return 'already-gone';
  if (there.link.mountPointId !== link.mountPointId || there.link.relativePath !== link.relativePath) return 'moved-meanwhile';
  // The content row too: a write gives its file another one, or this one another hash.
  if (there.link.sha256 !== link.sha256 || there.link.fileId !== link.fileId) return 'replaced-meanwhile';
  const [candidate] = await candidatesAmong(chatId, [there], sweep);
  if (!candidate) return 'no-candidate-any-more';
  const skip = await skipReason(candidate, await buildKeepSet(chat, repos), repos);
  if (skip) return skip;
  const { reasons, readTo } = await whatStillShows([candidate], sweep.messagesReadTo, repos);
  sweep.messagesReadTo = readTo;
  return reasons.get(linkId) ?? null;
}

/**
 * Delete a superseded picture that nothing shows: its link, through its store's
 * own delete door (`deleteFile`, `lib/mount-index/file-ops.ts`: the link's meta,
 * subjects and aliases go with it, and the content when no other link holds it).
 *
 * Not `deleteStoredFile`, which refuses a picture that any message names: a
 * message of the quiet chat itself does not protect one, and shows the
 * deleted-picture placeholder afterwards.
 */
async function deleteCandidate(candidate: Candidate, sweep: Sweep): Promise<void> {
  const { tally } = sweep;
  const { chatId, kind, record: { linkId, link: { mountPointId, relativePath, fileSizeBytes } } } = candidate;
  // Loaded on use, for it pulls in the write pipeline, and before the last
  // question, so that nothing comes between that and the delete.
  const { deleteFile } = await import('@/lib/mount-index/file-ops');
  let reason: string | null;
  try {
    reason = await withStrictRepositoryFailures(() => whyItStays(candidate, sweep));
  } catch (error) {
    tally.pictureNotJudged(candidate, error);
    return;
  }
  if (reason) {
    logKept(candidate, reason);
    return;
  }
  try {
    const { deleted } = await deleteFile({ mountPointId, relativePath, linkId });
    moduleLogger.debug(deleted ? 'Deleted stale-chat asset' : 'A stale-chat asset was not there to delete', { chatId, linkId, kind, mountPointId, relativePath });
    if (!deleted) return;
    tally.deleted++;
    tally.bytes += fileSizeBytes ?? 0;
    tally.chatsCollapsed.add(chatId);
  } catch (error) {
    tally.pictureRefused(candidate, error);
  }
}

/** Names no picture. Asking about it reads what asking about any picture reads, and fails as that does. */
const NO_PICTURE = '00000000-0000-0000-0000-000000000000';

/**
 * Collapse every stale chat's superseded generated assets: see "How it goes" in
 * the module note.
 *
 * @throws when the stale-chat window or the list of chats cannot be read
 */
export async function collapseStaleChatAssets(
  now: number = Date.now(),
): Promise<StaleChatCollapseSummary> {
  const repos = getRepositories();
  const cutoffMs = retentionCutoff(await resolveStaleChatDays(), now).getTime();
  const tally = new SweepTally();

  let sweep: Sweep | null = null;
  let stoppedBy: unknown;
  try {
    const projectStores = await withStrictRepositoryFailures(async () => {
      await findPicturesShown([NO_PICTURE], repos);
      return new Set((await repos.projects.findNamesAndStores()).flatMap(({ storeId }) => storeId ?? []));
    });
    sweep = { now, cutoffMs, projectStores, tally, repos, messagesReadTo: null };
  } catch (error) {
    stoppedBy = error;
  }

  const superseded: Candidate[] = [];
  const { chatsScanned, staleChats } = await forEachStaleChat(
    repos,
    cutoffMs,
    async (chat) => {
      // The chats are still counted: the summary says how many were not done.
      const current = sweep;
      if (!current) throw stoppedBy;
      superseded.push(...await withStrictRepositoryFailures(() => supersededIn(chat.id, current)));
    },
    (chat, error) => tally.chatNotDone(chat.id, error),
  );

  if (sweep && superseded.length > 0) {
    const current = sweep;
    try {
      const { reasons, readTo } = await withStrictRepositoryFailures(() => whatStillShows(superseded, null, repos));
      current.messagesReadTo = readTo;
      await forEachRow(superseded, async (candidate) => {
        const reason = reasons.get(candidate.record.linkId);
        if (reason) logKept(candidate, reason);
        else await deleteCandidate(candidate, current);
      });
    } catch (error) {
      for (const { chatId } of superseded) tally.chatNotDone(chatId, error);
    }
  }

  tally.warnOfWhatIsUndone();
  const summary: StaleChatCollapseSummary = {
    chatsScanned,
    staleChats,
    chatsCollapsed: tally.chatsCollapsed.size,
    filesDeleted: tally.deleted,
    bytesReleasedEstimate: tally.bytes,
    chatsNotDone: tally.chatsNotDone.size,
    picturesNotJudged: tally.notJudged.size,
    picturesRefused: tally.refused.size,
    notDoneBecause: [...tally.reasons],
  };
  moduleLogger.info('Stale-chat asset collapse complete', summary);
  return summary;
}
