/**
 * Disguise-ledger import: bring a bundle's `disguise_timeline` rows across,
 * keyed to the chats, seats, characters and messages as they landed on this
 * instance.
 *
 * Runs after characters, chats (with their messages) and document stores, so
 * every id map it reads is final. Each row gets a fresh `id`, and:
 *
 * - `chatId` goes through `idMaps.chats`; a row whose chat this import did not
 *   write is dropped (the caller passes only written chats' rows).
 * - `participantId` is a seat. Seats ride inside the chat row and keep their
 *   ids through `chats.create`, but the row is checked against the seats the
 *   destination chat actually has; a row for a seat that is not there is
 *   dropped, as an inform's is.
 * - `knownTo` keeps `"everyone"`; an array keeps only the seats the chat has
 *   (`remapDisguiseKnownTo`).
 * - `characterId` (the wearer) follows `idMaps.characters`; an id the bundle
 *   did not carry is kept.
 * - `hostMessageId` follows the chat's reminted message ids
 *   (`remapImportedMessageId`) and is cleared when the message is not there.
 * - `sourceMountPointId` follows `idMaps.mountPoints`, is kept when the store
 *   is already on this instance, and is cleared otherwise.
 * - `snapshot.portraitImageId` follows the imported vault link
 *   (`idMaps.storedFiles`), as an avatar-timeline `imageId` does; an id
 *   with no entry is kept. `snapshot.source.mountPointId` follows
 *   `idMaps.mountPoints` and is kept when unmapped.
 * - `entryIndex`, `effectiveAt`, `kind`, the disguise id and name, the rest
 *   of the snapshot and `createdAt` are copied as they are, so the dated
 *   sequence survives the trip. Disguise ids live in their files and travel
 *   verbatim.
 *
 * A (chat, seat) pair that already has ledger rows on this instance is left
 * alone: a ledger is never merged into a live one.
 *
 * The judgement is {@link remapDisguiseTimelineRows} (pure, unit-tested).
 *
 * Design of record: docs/developer/features/complete/disguises.md ("Data: migrations,
 * export, backup").
 *
 * @module import/quilltap-import/import-disguise-timeline
 */

import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import {
  ChatDisguiseTimelineRowSchema,
  type ChatDisguiseTimelineRow,
} from '@/lib/schemas/chat-disguise-timeline.types';
import { remapDisguiseKnownTo } from '@/lib/backup/disguise-known-to';
import { remapImportedMessageId } from './message-id-remap';
import type { IdMappingState, TimelineImportOptions } from './types';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'import:disguise-timeline' });

/** What a destination chat actually has. */
export interface LandedChat {
  participantIds: ReadonlySet<string>;
  messageIds: ReadonlySet<string>;
}

export interface DisguiseTimelineRemapContext {
  chatIds: ReadonlyMap<string, string>;
  characterIds: ReadonlyMap<string, string>;
  /** Source vault link id -> imported link id. */
  imageIds: ReadonlyMap<string, string>;
  /** Source store id -> imported store id. */
  mountPointIds: ReadonlyMap<string, string>;
  /** Store ids already on this instance (a pointer to one is kept); null when they could not be read (every pointer is). */
  localMountPointIds: ReadonlySet<string> | null;
  /** Destination chat id -> its seats and messages. */
  landed: ReadonlyMap<string, LandedChat>;
  /** A source message id in a source chat -> its imported id, or null. */
  remapMessageId: (sourceChatId: string, messageId: string) => string | null;
  mintId: () => string;
}

export interface DisguiseTimelineRemapResult {
  rows: ChatDisguiseTimelineRow[];
  droppedInvalid: number;
  droppedUnknownChat: number;
  droppedUnknownSeat: number;
  /** Seats removed from `knownTo` arrays because the chat does not have them. */
  droppedKnownToSeats: number;
  clearedHostMessages: number;
}

/** Remap a bundle's ledger rows onto this instance's ids. Pure. */
export function remapDisguiseTimelineRows(
  incoming: readonly unknown[],
  ctx: DisguiseTimelineRemapContext,
): DisguiseTimelineRemapResult {
  const rows: ChatDisguiseTimelineRow[] = [];
  let droppedInvalid = 0;
  let droppedUnknownChat = 0;
  let droppedUnknownSeat = 0;
  let droppedKnownToSeats = 0;
  let clearedHostMessages = 0;

  for (const raw of incoming) {
    const parsed = ChatDisguiseTimelineRowSchema.safeParse(raw);
    if (!parsed.success) {
      droppedInvalid += 1;
      continue;
    }
    const row = parsed.data;
    const chatId = ctx.chatIds.get(row.chatId);
    const landed = chatId ? ctx.landed.get(chatId) : undefined;
    if (!chatId || !landed) {
      droppedUnknownChat += 1;
      continue;
    }
    // Seats keep their ids through the chat import; check the seat is there.
    const seat = (id: string): string | undefined => (landed.participantIds.has(id) ? id : undefined);
    if (!seat(row.participantId)) {
      droppedUnknownSeat += 1;
      continue;
    }

    const knownTo = remapDisguiseKnownTo(row.knownTo, seat);
    droppedKnownToSeats += knownTo.dropped;

    let hostMessageId: string | null = null;
    if (row.hostMessageId) {
      const mapped = ctx.remapMessageId(row.chatId, row.hostMessageId);
      if (mapped && landed.messageIds.has(mapped)) hostMessageId = mapped;
      else clearedHostMessages += 1;
    }

    const sourceMountPointId = row.sourceMountPointId
      ? ctx.mountPointIds.get(row.sourceMountPointId) ??
        (ctx.localMountPointIds === null || ctx.localMountPointIds.has(row.sourceMountPointId) ? row.sourceMountPointId : null)
      : null;

    const snapshot = row.snapshot
      ? {
          ...row.snapshot,
          portraitImageId: row.snapshot.portraitImageId
            ? ctx.imageIds.get(row.snapshot.portraitImageId) ?? row.snapshot.portraitImageId
            : row.snapshot.portraitImageId,
          source: row.snapshot.source
            ? {
                ...row.snapshot.source,
                mountPointId: ctx.mountPointIds.get(row.snapshot.source.mountPointId) ?? row.snapshot.source.mountPointId,
              }
            : row.snapshot.source,
        }
      : null;

    rows.push({
      ...row,
      id: ctx.mintId(),
      chatId,
      characterId: ctx.characterIds.get(row.characterId) ?? row.characterId,
      knownTo: knownTo.knownTo,
      hostMessageId,
      sourceMountPointId,
      snapshot,
    });
  }
  return { rows, droppedInvalid, droppedUnknownChat, droppedUnknownSeat, droppedKnownToSeats, clearedHostMessages };
}

/** Read the seats and message ids of each destination chat the rows name; `unread` are those that could not be. */
async function loadLandedChats(
  repos: RepositoryContainer,
  chatIds: Iterable<string>,
  abortOn?: (error: unknown) => boolean,
): Promise<{ landed: Map<string, LandedChat>; unread: Set<string> }> {
  const landed = new Map<string, LandedChat>();
  const unread = new Set<string>();
  for (const chatId of chatIds) {
    if (landed.has(chatId)) continue;
    try {
      const chat = await repos.chats.findById(chatId);
      if (!chat) continue;
      const participantIds = new Set<string>();
      for (const participant of chat.participants ?? []) if (participant.id) participantIds.add(participant.id);
      const messageIds = new Set<string>();
      for (const event of await repos.chats.getMessages(chatId)) {
        const id = (event as { id?: string }).id;
        if (id) messageIds.add(id);
      }
      landed.set(chatId, { participantIds, messageIds });
    } catch (error) {
      if (abortOn?.(error)) throw error;
      unread.add(chatId);
      moduleLogger.warn('Failed to read chat while importing the disguise ledger', {
        chatId,
        error: getErrorMessage(error),
      });
    }
  }
  return { landed, unread };
}

/** The stores already on this instance; null when they cannot be read, which is not "none". */
export async function loadLocalMountPointIds(): Promise<ReadonlySet<string> | null> {
  try {
    return new Set((await getRepositories().docMountPoints.findAll()).map((mp) => mp.id));
  } catch (error) {
    moduleLogger.warn('Could not read local stores for the disguise ledger; unmapped source stores are kept', {
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * Import the bundle's ledger rows. Returns the number written; a row that
 * could not be is counted in a warning. `options.localMountPointIds` is for a
 * caller inside a main-database transaction, which reads the stores first.
 */
export async function importDisguiseTimeline(
  incoming: readonly unknown[],
  idMaps: IdMappingState,
  repos: RepositoryContainer,
  warnings: string[],
  options: TimelineImportOptions & { localMountPointIds?: ReadonlySet<string> | null } = {},
): Promise<number> {
  if (incoming.length === 0) return 0;
  const globalRepos = getRepositories();

  const destinationChatIds = new Set<string>();
  for (const raw of incoming) {
    const sourceChatId = (raw as { chatId?: unknown })?.chatId;
    const chatId = typeof sourceChatId === 'string' ? idMaps.chats.get(sourceChatId) : undefined;
    if (chatId) destinationChatIds.add(chatId);
  }
  const { landed, unread } = await loadLandedChats(repos, destinationChatIds, options.abortOn);

  // Null was read too, by a caller that must not read again here.
  const localMountPointIds = options.localMountPointIds === undefined ? await loadLocalMountPointIds() : options.localMountPointIds;

  const result = remapDisguiseTimelineRows(incoming, {
    chatIds: idMaps.chats,
    characterIds: idMaps.characters,
    imageIds: idMaps.storedFiles,
    mountPointIds: idMaps.mountPoints,
    localMountPointIds,
    landed,
    remapMessageId: (sourceChatId, messageId) => remapImportedMessageId(idMaps, sourceChatId, messageId),
    mintId: () => randomUUID(),
  });
  const leftOut = unread.size === 0 ? 0 : incoming.filter((raw) => {
    const chatId = idMaps.chats.get((raw as { chatId?: string } | null)?.chatId ?? '');
    return chatId !== undefined && unread.has(chatId);
  }).length;
  if (leftOut > 0) {
    warnings.push(`Left out ${leftOut} disguise-ledger row(s): the imported chat they belong to could not be read back.`);
  }
  if (result.droppedInvalid > 0) {
    warnings.push(`Dropped ${result.droppedInvalid} malformed disguise-ledger row(s).`);
  }
  if (result.droppedUnknownSeat > 0) {
    warnings.push(`Dropped ${result.droppedUnknownSeat} disguise-ledger row(s) for seats the imported chats do not have.`);
  }

  // Never merge into a live ledger.
  const existingByChat = new Map<string, ChatDisguiseTimelineRow[]>();
  const toWrite: ChatDisguiseTimelineRow[] = [];
  const skippedSeats = new Set<string>();
  const acceptedSeats = new Set<string>();
  for (const row of result.rows) {
    const key = `${row.chatId}\u0000${row.participantId}`;
    if (skippedSeats.has(key)) continue;
    if (!acceptedSeats.has(key)) {
      let existing = existingByChat.get(row.chatId);
      if (!existing) {
        existing = await globalRepos.disguiseTimeline.findByChatId(row.chatId);
        existingByChat.set(row.chatId, existing);
      }
      if (existing.some((e) => e.participantId === row.participantId)) {
        skippedSeats.add(key);
        continue;
      }
      acceptedSeats.add(key);
    }
    toWrite.push(row);
  }

  const written = toWrite.length > 0 ? await globalRepos.disguiseTimeline.upsertRows(toWrite, { abortOn: options.abortOn }) : 0;
  if (written < toWrite.length) {
    warnings.push(`${toWrite.length - written} disguise-ledger row(s) could not be written.`);
  }
  moduleLogger.info('Imported disguise ledger', {
    incoming: incoming.length,
    written,
    droppedInvalid: result.droppedInvalid,
    droppedUnknownChat: result.droppedUnknownChat,
    droppedUnknownSeat: result.droppedUnknownSeat,
    droppedKnownToSeats: result.droppedKnownToSeats,
    clearedHostMessages: result.clearedHostMessages,
    skippedLedgers: skippedSeats.size,
  });
  return written;
}
