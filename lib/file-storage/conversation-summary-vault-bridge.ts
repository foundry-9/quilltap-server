/**
 * Conversation Summary Vault Bridge
 *
 * Mirrors a conversation's rolling context summary into every participant
 * character's vault as a managed markdown file under `Conversation Summaries/`.
 * Part A of improving the Commonplace Book retrieval system: because vault
 * documents are chunked and embedded, depositing the summary here makes past
 * conversations retrievable per-character.
 *
 * The file carries YAML frontmatter — most importantly the conversation UUID —
 * so each regeneration can find its own prior file and replace it, the new one
 * first, even after the conversation has been renamed, and so deletion of the conversation can sweep
 * the matching file out of every vault.
 *
 * Like the avatar / Lantern bridges, the write/delete paths short-circuit to
 * the parent via host-RPC when running inside the forked job child
 * (`QUILLTAP_JOB_CHILD === '1'`): `writeDatabaseDocument` issues real
 * `doc_mount_*` inserts whose server-computed ids the child's buffered-write
 * proxy can't model, and we want the documents committed on the RW connection
 * independently of the job's later buffered writes.
 *
 * @module file-storage/conversation-summary-vault-bridge
 */

import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getCharacterVaultStore } from './character-vault-bridge';
import { sanitizeLeafName } from './bridge-path-helpers';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import {
  writeDatabaseDocument,
  deleteDatabaseDocument,
  listDatabaseFiles,
  readDatabaseDocumentIfExists,
} from '@/lib/mount-index/database-store';
import { isNameTakenError } from '@/lib/mount-index/database-store-error';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { sameStorePath } from '@/lib/mount-index/store-path-fold';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { parseFrontmatter, serializeFrontmatter } from '@/lib/doc-edit/markdown-parser';
import type { ChatEvent, MessageEvent } from '@/lib/schemas/types';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';
import { withoutSupersededSwipes } from '@/lib/chat/swipe-variants';
import { throwIfRunStopped } from '@/lib/process/stoppable-runs';
import { forEachRow } from '@/lib/utils/for-each-row';
import {
  forgetSummaryRemovalsOwedBy,
  owedSummaryRemovals,
  setSummaryRemovalsOwed,
  summaryRemovalsSettled,
  type OwedRemoval,
} from './summary-removals-owed';

/**
 * One change to a vault's summaries at a time: a second writer or remover of the
 * same conversation must see the file the first one stored. The start-up title
 * sync, which renames and rewrites the same files, takes it too. Read what the
 * change depends on inside it.
 */
export const oneChangePerVault = createKeyedLock('conversation-summary.vault');

/** Folder, inside each character vault, that holds conversation summaries. */
export const SUMMARIES_FOLDER = 'Conversation Summaries';

/** Frontmatter `type` marker stamped on every summary file we author. */
export const SUMMARY_FRONTMATTER_TYPE = 'conversation-summary';

/**
 * Is this a "real" conversational message — authored by an LLM or user
 * character — as opposed to an announcement, whisper, or other synthetic
 * Staff message?
 *
 * Mirrors the filter in `partitionMessagesIntoTurns` (skip non-`message`
 * events, non-USER/ASSISTANT roles, and `systemSender` messages) and, per the
 * summary-file spec, additionally drops whispers (`targetParticipantIds`
 * non-empty) and user-authored announcement bubbles (`customAnnouncer`).
 */
export function isConversationalMessage(event: ChatEvent): event is MessageEvent {
  if (event.type !== 'message') return false;
  const m = event as MessageEvent;
  if (m.role !== 'USER' && m.role !== 'ASSISTANT') return false;
  if (m.systemSender) return false;
  if (m.customAnnouncer) return false;
  if (Array.isArray(m.targetParticipantIds) && m.targetParticipantIds.length > 0) return false;
  return true;
}

export interface SummaryConversationStats {
  /** Count of real (non-announcement, non-whisper) USER/ASSISTANT messages. */
  messageCount: number;
  /** ISO timestamp of the first real message, or null when there are none. */
  firstMessageAt: string | null;
  /** ISO timestamp of the last real message, or null when there are none. */
  lastMessageAt: string | null;
}

/**
 * Derive the real-message count and first/last timestamps from a chat's full
 * event stream. `events` is expected in ascending `createdAt` order (the order
 * `repos.chats.getMessages` returns), so first/last are simply the first and
 * last matches. A regenerated reply counts once.
 */
export function computeConversationStats(events: ChatEvent[]): SummaryConversationStats {
  let messageCount = 0;
  let firstMessageAt: string | null = null;
  let lastMessageAt: string | null = null;
  for (const event of withoutSupersededSwipes(events.filter((e): e is MessageEvent => e.type === 'message'))) {
    if (!isConversationalMessage(event)) continue;
    messageCount += 1;
    if (firstMessageAt === null) firstMessageAt = event.createdAt;
    lastMessageAt = event.createdAt;
  }
  return { messageCount, firstMessageAt, lastMessageAt };
}

export interface WriteConversationSummaryInput {
  chatId: string;
  chatTitle: string;
  summary: string;
  /** `chat.compactionGeneration` after the fold that produced this summary. */
  summaryGeneration: number;
  /** The characters (llm- and user-controlled) whose vaults get the file. */
  participantCharacterIds: string[];
  /** Everybody the file names as the cast, when that is more than who gets it. */
  castCharacterIds?: string[];
  messageCount: number;
  firstMessageAt: string | null;
  lastMessageAt: string | null;
  /** ISO timestamp stamped into frontmatter as `updatedAt`. */
  updatedAt: string;
}

export interface RemoveConversationSummaryInput {
  chatId: string;
  participantCharacterIds: string[];
}

/** Resolve `{ id, name }` for each character via the raw read (survives a broken vault). */
async function resolveCast(
  characterIds: string[]
): Promise<Array<{ id: string; name: string }>> {
  const repos = getRepositories();
  const cast: Array<{ id: string; name: string }> = [];
  for (const id of characterIds) {
    try {
      const character = await repos.characters.findByIdRaw(id);
      if (character) cast.push({ id, name: character.name });
    } catch (error) {
      logger.debug('Skipping character during summary cast resolution', {
        context: 'file-storage.conversation-summary-vault-bridge',
        characterId: id,
        error: getErrorMessage(error),
      });
    }
  }
  return cast;
}

/** Build the full markdown file body (frontmatter + summary). */
function buildSummaryFile(
  input: WriteConversationSummaryInput,
  cast: Array<{ id: string; name: string }>
): string {
  const frontmatter = serializeFrontmatter({
    type: SUMMARY_FRONTMATTER_TYPE,
    conversationId: input.chatId,
    conversationTitle: input.chatTitle,
    characters: cast.map(c => c.name),
    characterIds: cast.map(c => c.id),
    messageCount: input.messageCount,
    firstMessageAt: input.firstMessageAt,
    lastMessageAt: input.lastMessageAt,
    summaryGeneration: input.summaryGeneration,
    updatedAt: input.updatedAt,
  });
  return `${frontmatter}\n${input.summary.trim()}\n`;
}

/**
 * Target filename for a conversation, from its current title. When that name
 * is taken by a different conversation the writer falls back to
 * {@link disambiguatedSummaryFileName}.
 */
export function summaryFileName(chatId: string, chatTitle: string): string {
  const stem = sanitizeLeafName(chatTitle);
  return `${stem && stem !== 'unnamed' ? stem : `conversation-${chatId}`}.md`;
}

/** The collision fallback: the title's filename plus the short chat id. */
export function disambiguatedSummaryFileName(chatId: string, chatTitle: string): string {
  const stem = summaryFileName(chatId, chatTitle).replace(/\.md$/i, '');
  return `${stem} (${chatId.slice(0, 8)}).md`;
}

/**
 * The character's vault. A lookup that fails is logged by the resolver; outside
 * the strict scope it would pass for a character without one.
 */
const vaultOf = (characterId: string) => withStrictRepositoryFailures(() => getCharacterVaultStore(characterId));

/**
 * The conversation that the document at a path is the summary of. Null for one that
 * is not there, or whose frontmatter cannot be parsed or names none.
 *
 * @throws when the store cannot be read: whose file it is is not known then
 */
async function chatOfSummary(mountPointId: string, relativePath: string): Promise<string | null> {
  const content = await withStrictRepositoryFailures(() => readDatabaseDocumentIfExists(mountPointId, relativePath));
  const chatId = content === null ? null : parseFrontmatter(content).data?.conversationId;
  return typeof chatId === 'string' ? chatId : null;
}

/** Whether the document at a path is this conversation's summary. Throws as {@link chatOfSummary}. */
const isSummaryOf = async (mountPointId: string, relativePath: string, chatId: string): Promise<boolean> =>
  (await chatOfSummary(mountPointId, relativePath)) === chatId;

/** A file of the folder: where it is, and its link's id, which a rename or a new text leaves it. */
interface SummaryFile {
  path: string;
  linkId: string;
}

/**
 * The `.md` files in a vault's `Conversation Summaries/` folder.
 *
 * @throws when the vault cannot be listed
 */
async function listSummaryFiles(mountPointId: string): Promise<SummaryFile[]> {
  const entries = await withStrictRepositoryFailures(() => listDatabaseFiles(mountPointId, { folder: SUMMARIES_FOLDER }));
  return entries
    .filter(entry => entry.kind !== 'folder' && entry.relativePath.toLowerCase().endsWith('.md'))
    .map(entry => ({ path: entry.relativePath, linkId: entry.id }));
}

/**
 * Of those, the files whose frontmatter `conversationId` matches `chatId`.
 *
 * @throws when the vault or a file in it cannot be read: that is not "no summary yet"
 */
async function findExistingSummaries(
  mountPointId: string,
  chatId: string
): Promise<SummaryFile[]> {
  const matches: SummaryFile[] = [];
  for (const file of await listSummaryFiles(mountPointId)) {
    if (await isSummaryOf(mountPointId, file.path, chatId)) matches.push(file);
  }
  return matches;
}

/**
 * Store the summary under the title's name, or under the fallback name when
 * another file has that one, and answer where. A copy of this conversation that
 * is already at a name is written over; anything else there is left alone. When
 * both names are taken, an earlier copy keeps its own name and gets the text.
 *
 * @throws when both names are taken and there is no earlier copy
 */
async function storeSummary(
  mountPointId: string,
  input: WriteConversationSummaryInput,
  body: string,
  earlier: SummaryFile[],
): Promise<string> {
  const names = [summaryFileName(input.chatId, input.chatTitle), disambiguatedSummaryFileName(input.chatId, input.chatTitle)];
  for (const name of names) {
    const relativePath = `${SUMMARIES_FOLDER}/${name}`;
    const own = earlier.some(({ path }) => sameStorePath(path, relativePath));
    try {
      await writeDatabaseDocument(mountPointId, relativePath, body, undefined, own ? {} : { createOnly: true });
      return relativePath;
    } catch (error) {
      if (!isNameTakenError(error)) throw error;
      logger.debug('A name for a conversation summary is taken by another file', {
        context: 'file-storage.conversation-summary-vault-bridge',
        chatId: input.chatId,
        mountPointId,
        relativePath,
      });
    }
  }
  if (earlier.length === 0) throw new Error('Both names for the conversation summary are taken by other files');
  await writeDatabaseDocument(mountPointId, earlier[0].path, body);
  return earlier[0].path;
}

/**
 * Remove a file if it is still this conversation's summary, and answer whether it
 * went. The link is read before the text and the delete is made only while the
 * link stands as read, so nothing put there since is removed.
 *
 * @throws when it cannot be read or deleted, or changed in between
 */
async function removeSummaryFile(mountPointId: string, path: string, chatId: string): Promise<boolean> {
  const link = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(mountPointId, path));
  if (!link || !(await isSummaryOf(mountPointId, path, chatId))) {
    logger.debug('A file is no longer the summary of the conversation; left alone', {
      context: 'file-storage.conversation-summary-vault-bridge', chatId, mountPointId, path,
    });
    return false;
  }
  const removed = await deleteDatabaseDocument(mountPointId, path, undefined, {
    onlyIf: { linkId: link.id, fileId: link.fileId, descriptionUpdatedAt: link.descriptionUpdatedAt ?? null },
  });
  if (removed !== true) throw new Error('The file was changed, moved or removed after it was read');
  return true;
}

/**
 * Remove the copies of the summary stored before the one at `writtenAt`, and
 * answer which stayed. Never throws: the new one is there, and the next
 * summary finds what stayed.
 */
async function removeEarlierCopies(mountPointId: string, chatId: string, earlier: SummaryFile[], writtenAt: string): Promise<string[]> {
  const stayed: string[] = [];
  for (const { path, linkId } of earlier) {
    if (sameStorePath(path, writtenAt)) continue;
    try {
      // Asked again: storing the new one took a while, and somebody else's file may be there by now.
      if (!(await removeSummaryFile(mountPointId, path, chatId))) continue;
      logger.debug('Removed an earlier copy of a conversation summary', {
        context: 'file-storage.conversation-summary-vault-bridge', chatId, mountPointId, path, writtenAt,
      });
    } catch (error) {
      stayed.push(linkId);
      logger.warn('The new conversation summary is stored, but an earlier copy could not be removed', {
        context: 'file-storage.conversation-summary-vault-bridge',
        chatId,
        mountPointId,
        path,
        error: getErrorMessage(error),
      });
    }
  }
  return stayed;
}

/**
 * Write (or replace) the conversation's summary file in the vault of each
 * character given. Who may have one is decided by the caller,
 * `mirrorSummaryToVaults` (`lib/chat/summary-vault-copies.ts`). Best-effort per character: one bad vault never aborts the
 * rest, and a failure never propagates to the caller (the summary itself is
 * already persisted on the chat row by the time we run). A vault that is switched
 * off or being converted is left alone; the next summary of the chat is copied into it.
 */
export async function writeConversationSummaryToVaults(
  input: WriteConversationSummaryInput
): Promise<void> {
  if (isJobChild()) {
    const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client');
    await callHost<void>('writeConversationSummaryToVaults', input);
    return;
  }

  const cast = await resolveCast(input.castCharacterIds ?? input.participantCharacterIds);
  const body = buildSummaryFile(input, cast);

  for (const characterId of input.participantCharacterIds) {
    try {
      // Archived characters keep a live (pruned) vault, but `Conversation
      // Summaries/` is part of what the archive packed away — writing here
      // would silently resurrect the folder outside the bundle. Skip them;
      // rehydration restores the folder and future summaries resume.
      const raw = await withStrictRepositoryFailures(() => getRepositories().characters.findByIdRaw(characterId));
      if (raw?.archivedAt) {
        logger.debug('Skipping conversation summary write for archived character', {
          context: 'file-storage.conversation-summary-vault-bridge',
          chatId: input.chatId,
          characterId,
        });
        continue;
      }

      const target = await vaultOf(characterId);
      if (!target) continue;
      if (!(await storeTakesWrites(target.mountPointId, 'conversation-summary-vault-bridge.write'))) {
        logger.debug('No copy of the conversation summary: the vault takes no write', {
          context: 'file-storage.conversation-summary-vault-bridge', chatId: input.chatId, characterId,
        });
        continue;
      }

      await oneChangePerVault(target.mountPointId, async () => {
        await ensureFolderPath(target.mountPointId, SUMMARIES_FOLDER);
        // Found by conversation id, so also when an older title named it.
        const earlier = await findExistingSummaries(target.mountPointId, input.chatId);
        // The new one first: a write that fails leaves the earlier copy.
        const writtenAt = await storeSummary(target.mountPointId, input, body, earlier);
        const stayed = await removeEarlierCopies(target.mountPointId, input.chatId, earlier, writtenAt);
        // Of the copies that were to go, only those are owed still: the new one, which
        // may stand where one of them stood, stays.
        const owed = owedSummaryRemovals().filter(([chatId, store]) => chatId === input.chatId && store === target.mountPointId).map(([, , linkId]) => linkId);
        if (owed.length > 0) setSummaryRemovalsOwed(input.chatId, target.mountPointId, stayed.filter((linkId) => owed.includes(null) || owed.includes(linkId)));
      });
    } catch (error) {
      logger.warn('Failed to write conversation summary to a character vault', {
        context: 'file-storage.conversation-summary-vault-bridge',
        chatId: input.chatId,
        characterId,
        error: getErrorMessage(error),
      });
    }
  }
}

/**
 * Remove every copy of a chat's summary in one vault, or owe it. The caller holds
 * the vault ({@link oneChangePerVault}).
 *
 * @throws when a copy could not be read or removed; the removal is owed then too
 */
async function removeSummariesIn(mountPointId: string, chatId: string): Promise<void> {
  const about = { context: 'file-storage.conversation-summary-vault-bridge', chatId, mountPointId };
  let removed = 0;
  const owed: Array<string | null> = [];
  const failures: unknown[] = [];
  try {
    if (!(await storeTakesWrites(mountPointId, 'conversation-summary-vault-bridge.remove'))) {
      const copies = await findExistingSummaries(mountPointId, chatId);
      setSummaryRemovalsOwed(chatId, mountPointId, copies.map(({ linkId }) => linkId));
      logger.debug('The copies of the conversation summary stay for now: the vault takes no write', { ...about, copies: copies.length });
      return;
    }
    for (const { path, linkId } of await listSummaryFiles(mountPointId)) {
      let isCopy = false;
      try {
        isCopy = await isSummaryOf(mountPointId, path, chatId);
        if (isCopy && await removeSummaryFile(mountPointId, path, chatId)) removed += 1;
      } catch (error) {
        // One file that cannot be read must not keep the copy in another. Whose it is, is not known.
        failures.push(error);
        owed.push(isCopy ? linkId : null);
      }
    }
  } catch (error) {
    setSummaryRemovalsOwed(chatId, mountPointId, [null]);
    throw error;
  }
  if (removed > 0) logger.debug('Removed conversation summary from character vault', { ...about, removed });
  setSummaryRemovalsOwed(chatId, mountPointId, owed);
  if (failures.length > 0) {
    throw new Error(`${failures.length} file(s) could not be read or removed; the first: ${getErrorMessage(failures[0])}`);
  }
}

/** The files of a vault's summaries by the chat they are of, each read once; `whole` is false when one could not be read. */
async function summariesByChat(mountPointId: string): Promise<{ paths: Map<string, string[]>; whole: boolean }> {
  const paths = new Map<string, string[]>();
  let whole = true;
  await forEachRow(await listSummaryFiles(mountPointId), async ({ path }) => {
    throwIfRunStopped();
    try {
      const chatId = await chatOfSummary(mountPointId, path);
      if (chatId !== null) paths.set(chatId, [...(paths.get(chatId) ?? []), path]);
    } catch (error) {
      whole = false;
      logger.warn('A summary could not be read while owed removals were made', {
        context: 'file-storage.conversation-summary-vault-bridge', mountPointId, path, error: getErrorMessage(error),
      });
    }
  });
  return { paths, whole };
}

/** Make what one vault owes. The caller holds the vault, so that no summary is written meanwhile. */
async function settleOwedIn(mountPointId: string): Promise<void> {
  const owed = owedSummaryRemovals().filter(([, store]) => store === mountPointId);
  if (owed.length === 0) return;
  const { docMountPoints, docMountFileLinks } = getRepositories();
  if (!(await withStrictRepositoryFailures(() => docMountPoints.findById(mountPointId)))) return forgetSummaryRemovalsOwedBy(mountPointId);
  if (!(await storeTakesWrites(mountPointId, 'conversation-summary-vault-bridge.settle'))) return;

  const settled: OwedRemoval[] = [];
  let summaries: Awaited<ReturnType<typeof summariesByChat>> | null = null;
  let shut = false;
  try {
    await forEachRow(owed, async (removal) => {
      throwIfRunStopped();
      if (shut) return;
      const [chatId, , linkId] = removal;
      try {
        let paths: string[];
        if (linkId === null) {
          summaries ??= await summariesByChat(mountPointId);
          paths = summaries.paths.get(chatId) ?? [];
        } else {
          const link = await withStrictRepositoryFailures(() => docMountFileLinks.findByIdWithContent(linkId));
          paths = link?.mountPointId === mountPointId ? [link.relativePath] : [];
        }
        for (const path of paths) await removeSummaryFile(mountPointId, path, chatId);
        if (linkId !== null || summaries?.whole) settled.push(removal);
      } catch (error) {
        shut = isStoreShut(error);
        logger.warn('An owed removal of a conversation summary could not be made; the next start tries again', {
          context: 'file-storage.conversation-summary-vault-bridge', chatId, mountPointId, error: getErrorMessage(error),
        });
      }
    });
  } finally {
    // Once for the vault: the list can be long.
    summaryRemovalsSettled(settled);
  }
}

/**
 * Make the removals that are owed. Every start does it, and a store that is
 * switched on. What still cannot be made, because its store is off still or for a
 * failure, stays owed. Parent only.
 */
export async function settleOwedSummaryRemovals(): Promise<void> {
  const owed = owedSummaryRemovals();
  if (owed.length === 0) return;
  await forEachRow(new Set(owed.map(([, store]) => store)), async (mountPointId) => {
    throwIfRunStopped();
    try {
      await oneChangePerVault(mountPointId, () => settleOwedIn(mountPointId));
    } catch (error) {
      throwIfRunStopped();
      logger.warn('What a vault owes of summary removals could not be looked at; the next start tries again', {
        context: 'file-storage.conversation-summary-vault-bridge', mountPointId, error: getErrorMessage(error),
      });
    }
  });
  logger.info('Looked at the summary removals that were owed', { owed: owed.length, left: owedSummaryRemovals().length });
}

/**
 * Remove the conversation's summary file from every participant character's
 * vault (matched by frontmatter `conversationId`). Called when the conversation
 * is deleted, and when its summary is withdrawn because a message it covers was
 * changed. Archived characters are not skipped, unlike in the write: this only
 * deletes, so it cannot recreate the folder. Best-effort per character: what stays,
 * in a vault that takes no write or for a failure, is owed ({@link settleOwedSummaryRemovals}).
 */
export async function removeConversationSummariesFromVaults(
  input: RemoveConversationSummaryInput
): Promise<void> {
  if (isJobChild()) {
    const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client');
    await callHost<void>('removeConversationSummariesFromVaults', input);
    return;
  }

  for (const characterId of input.participantCharacterIds) {
    try {
      const target = await vaultOf(characterId);
      if (!target) continue;
      await oneChangePerVault(target.mountPointId, () => removeSummariesIn(target.mountPointId, input.chatId));
    } catch (error) {
      logger.warn('Failed to remove conversation summary from a character vault', {
        context: 'file-storage.conversation-summary-vault-bridge',
        chatId: input.chatId,
        characterId,
        error: getErrorMessage(error),
      });
    }
  }
}
