/**
 * Shared context, logging, and cross-cutting helpers for the doc-edit tool
 * handlers.
 *
 * These helpers are used across multiple handler groups (text, markdown, file
 * management, document UI, blob). Group-local helpers live alongside their
 * handlers instead of here.
 *
 * @module tools/handlers/doc-edit/shared
 */

import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { hiddenPeerCharacterIds } from '@/lib/disguises/vault-privacy';
import { createServiceLogger } from '@/lib/logging/create-logger';
import {
  PathResolutionError,
  resolveDocEditPath,
  type DocEditScope,
  type ResolvedPath,
} from '@/lib/doc-edit';
// Import the pure codec directly (not the barrel) so this module — and the
// handler tests that mock the barrel — never drag in native conversion deps.
import { parseQtapUri } from '@/lib/doc-edit/qtap-uri';
import { readEach } from '@/lib/database/repositories/read-each';
import { readOr } from '@/lib/database/repositories/read-or';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { getRepositories } from '@/lib/repositories/factory';
import { nameOfSeatNow, seatIdForCharacter } from '@/lib/chat/speaker-names';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import {
  classifyVaultManagedFile,
  isOwnVaultCorePath,
  isOwnVaultEntryHidden,
  isPeerVaultClosedToWrites,
  ownVaultCoreRefusal,
  ownVaultPathSegments,
  peerVaultCoreRefusal,
} from '@/lib/characters/vault/core-guard';
import { managedFieldGuidance } from '@/lib/services/character-field-semantics';
import { canonicaliseDocEditPath, FileNotFoundError, resolveSelfVaultMountPointId } from '@/lib/doc-edit/path-resolver';
import { assertMissingNotUnreachable, statDocument, uploadedFileAt } from '@/lib/documents/core';
import { holdersOfStore, nameHolders, type StoreHolder } from '@/lib/mount-index/store-holders';
import { matchStoreRef } from '@/lib/mount-index/store-ref';
import { findUploadHoldingPath, pathsThroughLinks, type PathsThroughLinks } from '@/lib/mount-index/indexed-place';
import { policyOfFileChangedSince, policyOfUnindexedFile, protectedUnindexedFilesUnder } from '@/lib/mount-index/unindexed-file-policy';
import { foldStorePath, isInsideStoreFolder } from '@/lib/mount-index/store-path-fold';
import { noteFileText } from '@/lib/mount-index/closed-file-text';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { PROJECT_SINGLE_FILE_OVERLAY_PATHS } from '@/lib/projects/project-store/schema';
import { GROUP_SINGLE_FILE_OVERLAY_PATHS } from '@/lib/groups/group-store/schema';

// The server-side qtap:// URI producers live in their own converters-free
// module; re-export them here so the doc-edit handlers keep importing from
// './shared'.
export {
  uriForResolvedPath,
  docStoreUriFor,
  buildDocStoreUriResolver,
} from '@/lib/doc-edit/uri-producers';
import { isParticipantPresent } from '@/lib/schemas/chat.types';
import type { LibrarianActorOrigin } from '@/lib/services/librarian-notifications/writer';
import type { TieredMountPool } from '@/lib/mount-index/tiered-mount-pool';
import type { ToolOffer } from '@/lib/tools/effects';
import type { PendingLinkChanges } from '@/lib/mount-index/store-file';
import { isJobChild } from '@/lib/process/runtime';
import { createCache } from '@/lib/utils/cache';
import { getErrorMessage } from '@/lib/error-utils';

export const logger = createServiceLogger('DocEdit:Handler');

/**
 * The store a published record or announcement names: the resolved store's
 * own name, never the `mount_point` the caller typed. A caller's `self` means
 * the caller's vault; written into a Librarian announcement or a
 * `chat_documents` row, every other reader would follow it into their own
 * vault instead (bug 256). Outside document-store scope the scope itself is
 * the address and no store is named: a `mount_point` passed beside `project`
 * or `general` is not where the file is (#403).
 */
export function publishedMountPoint(
  resolved: Pick<ResolvedPath, 'scope' | 'mountPointName'> | null | undefined,
  requested: string | undefined,
): string | undefined {
  if (resolved?.scope !== 'document_store') return undefined;
  return resolved.mountPointName || requested;
}

/**
 * Whether this turn has itself moved a file to the path, in the job child,
 * where a database store's move is only buffered and `pathTaken` still calls
 * the path free (#1101). A file the turn wrote there `pathTaken` does see, and
 * an upload lands at once. A move on disk does too, so only a database store
 * is asked about. A tool that promises never to replace a file (`doc_copy_file`,
 * `doc_open_document` with `create`, #1111) asks this beside `pathTaken`, so
 * the refusal comes in the tool call and not when the parent applies the write.
 * `doc_move_file` asks too (#1114), leaving out the file it is moving: `source`
 * may go to the same place twice, or change only its letter case. A source
 * that is not a file is false: the move itself says what is wrong with it.
 */
export async function ownMoveBoundFor(resolved: ResolvedPath, source?: ResolvedPath): Promise<boolean> {
  if (!isJobChild() || resolved.mountType !== 'database' || !resolved.mountPointId) return false;
  const { movedFileBoundFor } = await import('@/lib/background-jobs/child/child-repositories-proxy');
  if (!source) return movedFileBoundFor(resolved.mountPointId, resolved.relativePath);
  const { mountPointId: sourceStoreId } = source;
  const link = sourceStoreId
    ? await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(sourceStoreId, source.relativePath))
    : null;
  return !!link && movedFileBoundFor(resolved.mountPointId, resolved.relativePath, link.id);
}

/**
 * The files this turn has deleted or moved, in the job child, where neither has
 * happened yet: both land when the turn commits. For a write that goes to the
 * parent at once (`doc_write_blob`), which must not put new bytes in a link that
 * is about to be deleted or carried away. Null in the server process, where a
 * delete or a move has landed when its call returns.
 */
export async function linkChangesPendingInTurn(mountPointId: string): Promise<PendingLinkChanges | null> {
  if (!isJobChild()) return null;
  const { pendingLinkDeletes, pendingLinkMoves } = await import('@/lib/background-jobs/child/child-repositories-proxy');
  const moves = pendingLinkMoves();
  return {
    leavingLinkIds: [...pendingLinkDeletes(), ...moves.map((move) => move.linkId)],
    arrivingPaths: moves.filter((move) => move.mountPointId === mountPointId).map((move) => move.relativePath),
  };
}

/**
 * Resolve the LibrarianActorOrigin for a doc-tool call so a change
 * announcement can name who effected it. Characters are preferred; if the
 * context carries no characterId (operator / Document-Mode surfaces) or the
 * lookup fails, falls back to user attribution. Shared by every doc-edit
 * handler group that posts a Librarian announcement.
 */
export async function resolveActorOrigin(
  context: DocEditToolContext
): Promise<LibrarianActorOrigin> {
  if (!context.characterId) return { kind: 'by-user' };
  try {
    const repos = getRepositories();
    const character = await repos.characters.findById(context.characterId);
    if (character?.name) {
      return { kind: 'by-character', characterName: await seatNameInForce(context, character.name) };
    }
  } catch {
    // Fall through to user attribution on lookup failure.
  }
  return { kind: 'by-user' };
}

/** Who acted, when the name the room knows them by cannot be read. */
const UNNAMED_ACTOR = 'A character';

/**
 * The acting character's name as the room knows it: the name in force of
 * their seat in the chat (the outward door), or the character's own name when
 * they hold no seat. When the chat or its disguises cannot be read it is
 * {@link UNNAMED_ACTOR}: the act is done, the line is public, and the seat may
 * be wearing one.
 */
async function seatNameInForce(context: DocEditToolContext, fallback: string): Promise<string> {
  if (!context.chatId || !context.characterId) return fallback;
  try {
    const { chatId } = context;
    const chat = await withStrictRepositoryFailures(() => getRepositories().chats.findById(chatId));
    if (!chat) return fallback;
    const seatId = seatIdForCharacter(chat.participants, context.characterId);
    const name = await nameOfSeatNow(chat, seatId);
    logger.debug('Librarian actor named by the seat in force', {
      chatId: context.chatId,
      characterId: context.characterId,
      participantId: seatId,
      fromSeat: name !== undefined,
    });
    return name ?? fallback;
  } catch (error) {
    logger.warn('Librarian actor left unnamed: the name of the seat could not be read', {
      chatId: context.chatId,
      characterId: context.characterId,
      error: getErrorMessage(error),
    });
    return UNNAMED_ACTOR;
  }
}

/**
 * The familiar addressing fields a `qtap://` URI populates on a doc-tool call,
 * plus the heading/level a URI fragment may carry. `applyQtapUriToInput`
 * projects a `uri` onto these so the rest of a handler reads `scope` /
 * `mount_point` / `path` exactly as before.
 */
export interface QtapAddressableInput {
  scope?: string;
  mount_point?: string;
  path?: string;
  uri?: string;
  /** Heading text carried by the URI fragment (resolved by heading tools). */
  uriHeading?: string;
  /** Heading level carried by the URI fragment (resolved by heading tools). */
  uriLevel?: number;
}

/**
 * When a doc-tool call carries a `uri`, parse it and project its parts onto the
 * familiar `scope` / `mount_point` / `path` fields, returning a normalized copy
 * (the URI wins over any stale scope/mount_point/path on the same input, per
 * the spec). The fragment's heading/level are surfaced as `uriHeading` /
 * `uriLevel` for heading tools to apply with explicit-overrides-fragment
 * precedence. The returned object has `uri` cleared, so the helper is
 * idempotent (calling it again is a no-op). Pure string work — no DB. A
 * malformed URI throws `QtapUriError`, which surfaces as a clean tool error.
 *
 * Every read/write doc tool funnels its addressing through this helper (the
 * handler calls it first; the resolution-context builders call it again
 * defensively), so `uri` support is uniform without per-tool parsing.
 */
export function applyQtapUriToInput<T extends QtapAddressableInput>(
  input: T
): T & { uriHeading?: string; uriLevel?: number } {
  if (!input.uri) return input;
  const parts = parseQtapUri(input.uri);
  return {
    ...input,
    uri: undefined,
    scope: parts.scope,
    mount_point: parts.mountPoint,
    path: parts.path,
    uriHeading: parts.heading,
    uriLevel: parts.level,
  };
}

/**
 * Context required for doc-edit tool execution.
 */
export interface DocEditToolContext {
  chatId: string;
  userId: string;
  projectId?: string;
  characterId?: string;
  /**
   * Operator "look everywhere" override — every document store that may be read is
   * reachable, regardless of project/character context. Set by the human
   * operator's surfaces (Document Mode HTTP actions and the Brahma Console),
   * never by character tool handlers. Passed straight through to the path
   * resolver's `operatorOverride`.
   */
  operatorOverride?: boolean;
  /**
   * A pre-built accessible set (the Scenario Builder's "what this chat could
   * see", built by `resolveScenarioBuilderMountPool`). Passed straight through
   * to the path resolver's `mountPool`; never combined with `operatorOverride`.
   */
  mountPool?: TieredMountPool;
  /**
   * The tools the caller can use this turn, for a message that names another tool
   * (`toolHint`, `lib/tools/tool-hint.ts`). Absent, as for a person, no tool is named.
   */
  offer?: ToolOffer;
}

/**
 * Collect the character IDs of other present participants in the chat whose
 * vaults should be readable — only when the chat has the
 * `allowCrossCharacterVaultReads` flag enabled. Returns an empty array when
 * the flag is off, the chat isn't found, or the acting character is the only
 * present participant.
 */
export async function collectPeerCharacterIdsForReads(
  context: DocEditToolContext
): Promise<string[]> {
  if (!context.chatId) return [];
  const repos = getRepositories();
  const chat = await repos.chats.findById(context.chatId);
  if (!chat || !chat.allowCrossCharacterVaultReads) return [];

  const acting = context.characterId;
  // A disguised wearer's vault would name them: hidden from anyone not in on it.
  const hidden = await hiddenPeerCharacterIds(chat, acting);
  const peers = new Set<string>();
  for (const p of chat.participants) {
    if (!p.characterId) continue;
    if (p.characterId === acting) continue;
    if (!isParticipantPresent(p.status)) continue;
    if (hidden.has(p.characterId)) continue;
    peers.add(p.characterId);
  }
  return Array.from(peers);
}

/**
 * When a character has `systemTransparency !== true` they accept the covenant
 * of trust: every PEER vault is hidden from the doc_* tools, and her OWN vault
 * is reachable with its core guarded — no root-level file, and nothing in the
 * managed folders (`lib/characters/vault/core-guard.ts`). Returns true if the
 * acting character is opaque; falls back to "opaque" on lookup failure so a
 * transient repo error doesn't accidentally grant access.
 *
 * The group, project and global tiers remain accessible regardless —
 * including the stores of the character's own groups, which the callers keep
 * by passing `characterId` alongside `guardOwnVault` (bug 152).
 */
export async function actingCharacterIsOpaqueToVaults(
  context: DocEditToolContext
): Promise<boolean> {
  if (!context.characterId) return false;
  try {
    const repos = getRepositories();
    const character = await repos.characters.findById(context.characterId);
    return character?.systemTransparency !== true;
  } catch (err) {
    logger.warn('systemTransparency lookup failed; defaulting to opaque', {
      characterId: context.characterId,
      error: getErrorMessage(err),
    });
    return true;
  }
}

/**
 * If the requested mount_point refers to a peer participant's vault while
 * cross-character reads are enabled, throw a clear read-only error. This
 * turns what would otherwise be a generic "mount point not accessible"
 * message into a specific message explaining the cross-character boundary.
 */
export async function assertWriteDoesNotTargetPeerVault(
  mountPointHint: string | undefined,
  peerCharacterIds: string[]
): Promise<void> {
  if (!mountPointHint || peerCharacterIds.length === 0) return;
  const repos = getRepositories();
  // Each peer's vault, as a store reference can name it: its id, its name, or
  // a name it used to carry (`matchStoreRef`).
  const peerVaults: Array<{ id: string; name: string; formerNames: string[]; peerId: string; peerName: string }> = [];
  // The raw rows: a peer whose vault cannot be read must not stop a write to
  // another store, and the pointer and the name are columns. A row that cannot
  // be read costs only the wording of the refusal: the resolver, which the write
  // goes through next, does not reach a peer's vault for a write.
  const { rows: peers } = await readEach(peerCharacterIds, (id) => repos.characters.findByIdRaw(id));
  const vaultIds = [...peers.values()].flatMap((peer) => peer.characterDocumentMountPointId ?? []);
  const vaults = await readEach(vaultIds, (id) => repos.docMountPoints.findById(id));
  for (const [peerId, peer] of peers) {
    if (!peer.characterDocumentMountPointId) continue;
    const mp = vaults.rows.get(peer.characterDocumentMountPointId);
    peerVaults.push({
      id: peer.characterDocumentMountPointId,
      name: mp?.name ?? '',
      formerNames: mp?.formerNames ?? [],
      peerId,
      peerName: peer.name,
    });
  }
  const hit = matchStoreRef(mountPointHint, peerVaults);
  if (!hit) return;
  logger.info('Rejected write to peer character vault (read-only in this chat)', {
    peerCharacterId: hit.store.peerId,
    mountPointId: hit.store.id,
    matchedBy: hit.via,
  });
  throw new PathResolutionError(
    `${hit.store.peerName}'s vault is read-only in this chat. Cross-character vault sharing permits reads only.`,
    'ACCESS_DENIED'
  );
}

// ============================================================================
// Per-document policy gates (character_read / character_write)
//
// These enforce the three frontmatter policy flags persisted on the link row
// (allowEmbed / allowCharacterRead / allowCharacterWrite). They govern
// CHARACTERS only — the human operator (operatorOverride) is never restricted,
// so every gate is a no-op when `context.operatorOverride === true`. The flags
// are the single chokepoint: callers funnel reads/writes through these helpers
// rather than scattering raw flag checks across handlers.
//
// Existence-leak rule: a `character_read:false` file must produce the SAME
// not-found error as a genuinely missing file, so a character can't probe for
// protected filenames. The write gate therefore checks readability first, and
// every tool that finds nothing at a path answers through `answerFileNotFound`,
// as the gates do. What a tool can say of a path by its name alone (not a text
// file) it says before the gate, or a closed file and a missing one would differ.
//
// A call that would make something at a path cannot give that answer: where
// nothing is, it succeeds. It asks `assertCharacterMayCreateAt` (and resolves its
// path with `resolvePathToCreate`), and every reason a character may not write at
// a path gets the one answer of `answerNotWritable`, which says none of them.
// ============================================================================

/**
 * The one answer for a path at which there is no file for the caller: nothing is
 * there, or what is there is closed to characters.
 *
 * @throws FileNotFoundError
 * @throws FileOpError `CONFLICT` when the store's own folder is not there, so that every file reads as missing
 */
export async function answerFileNotFound(resolved: ResolvedPath): Promise<never> {
  await assertMissingNotUnreachable(resolved);
  throw new FileNotFoundError(resolved.relativePath);
}

/**
 * The one answer for a path at which a character may not make a file or a folder:
 * a file closed to characters is there, or a read-only one, or the path runs
 * through either, or it is in `Disguises/`. It does not say which, so it is not a
 * sign of a closed file; that something keeps the path cannot be hidden.
 */
export class PathNotWritableError extends PathResolutionError {
  constructor(relativePath: string) {
    super(
      `That path cannot be written: ${relativePath}. Characters may not put anything there; nothing was changed. Choose another path.`,
      'ACCESS_DENIED',
    );
  }
}

/**
 * {@link PathNotWritableError}, thrown.
 *
 * @throws FileOpError `CONFLICT` when the store's own folder is not there, as for a path where nothing is
 */
async function answerNotWritable(resolved: ResolvedPath): Promise<never> {
  await assertMissingNotUnreachable(resolved);
  throw new PathNotWritableError(resolved.relativePath);
}

/**
 * `resolveDocEditPath` for a path at which a tool is to make something. The
 * resolver answers a character for `Disguises/`, and for what leads there, with a
 * missing file's words, which say nothing to a caller that expects the path to be
 * free ({@link PathNotWritableError}).
 */
export async function resolvePathToCreate(...args: Parameters<typeof resolveDocEditPath>): Promise<ResolvedPath> {
  try {
    return await resolveDocEditPath(...args);
  } catch (error) {
    if (!(error instanceof FileNotFoundError)) throw error;
    const [scope, relativePath] = args;
    logger.debug('A path to make something at is closed to the caller; answered as not writable', { scope });
    throw new PathNotWritableError(canonicaliseDocEditPath(relativePath, { scope }));
  }
}

/** What a read through the document core answers, or {@link answerFileNotFound} when nothing is at the path. */
export async function readOrNotFound<T>(resolved: ResolvedPath, read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (!isNothingThere(error)) throw error;
    logger.debug('Nothing to read at the path', { mountPointId: resolved.mountPointId, relativePath: resolved.relativePath });
    return answerFileNotFound(resolved);
  }
}

/** Whether a read failed because nothing is at the path, or because the path runs through a file. */
export function isNothingThere(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Whether a document, a folder or an upload is at a path. */
export async function isSomethingAt(resolved: ResolvedPath): Promise<boolean> {
  return (await statDocument(resolved)) !== null || (await uploadedFileAt(resolved)) !== null;
}

/**
 * {@link answerFileNotFound} unless something is at the path. A tool with two
 * paths asks it of the source right after the source's gate: anything said about
 * the destination first would tell a closed source from a missing one.
 */
export async function assertSomethingAt(resolved: ResolvedPath): Promise<void> {
  if (!(await isSomethingAt(resolved))) await answerFileNotFound(resolved);
}

/** What a gate needs to know about where a read or a write lands. */
type WriteTarget = { mountPointId?: string; relativePath: string } & PathsThroughLinks;

/**
 * Every path a gate that goes by path must ask about: the one as typed, and in
 * a folder-backed store the one it leads to on disk, which is another where the
 * path runs through a symbolic link (`ResolvedPath.diskRelativePath`), and the one
 * of a link at the end of it (`ResolvedPath.entryRelativePath`).
 */
function pathsOf(target: WriteTarget): string[] {
  return [target.relativePath, target.diskRelativePath, target.entryRelativePath].filter((p): p is string => p !== undefined);
}

/** Whether a path is in `Disguises/`, as typed or where it leads on disk: such a file or folder is never named to a character. */
export function leadsIntoDisguises(target: WriteTarget): boolean {
  return pathsOf(target).some((p) => isUnderDisguisesFolder(p));
}

/**
 * The own-vault core guard for a file operation (read, write, create, delete,
 * move). The resolver has already refused the root and the core folders; this
 * refuses a root-level file, which only a caller that means a file can judge.
 * No-op unless the resolution carried `ownVaultGuarded`.
 */
export function assertOwnVaultFileOpen(
  target: { ownVaultGuarded?: boolean } & WriteTarget,
  context: DocEditToolContext
): void {
  if (!target.ownVaultGuarded) return;
  if (!pathsOf(target).some((p) => isOwnVaultCorePath(p, 'file'))) return;
  logger.info('Refused own-vault core file for an opaque character', {
    characterId: context.characterId,
    mountPointId: target.mountPointId,
    relativePath: target.relativePath,
  });
  throw new PathResolutionError(ownVaultCoreRefusal(target.relativePath), 'ACCESS_DENIED');
}

/**
 * The own-vault core guard for an enumeration (doc_list_files, doc_grep,
 * doc_list_blobs): a predicate that is true for an entry to leave out. Always
 * false for any store but her own guarded vault.
 */
export function ownVaultEntryFilter(
  mount: { ownVaultGuarded?: boolean }
): (relativePath: string, kind: 'file' | 'folder') => boolean {
  if (!mount.ownVaultGuarded) return () => false;
  return (relativePath, kind) => isOwnVaultEntryHidden(relativePath, kind);
}

// ============================================================================
// Managed-file gates and guidance
//
// Three questions about a write that lands on a file Quilltap reads back as
// part of a record, each answered here and nowhere else:
//   - another character's core            → refused (assertPeerVaultCoreClosedToWrites)
//   - a project's or group's overlay file → refused (assertNotOwnerOverlayFile)
//   - the acting character's own field    → allowed, with the field's rules
//                                           appended to the tool result
//                                           (managedFieldNoteFor)
// The operator (operatorOverride) is never restricted and never lectured.
// ============================================================================


/**
 * Refuse a write (create, edit, move, delete) into the core of ANOTHER
 * character's vault, or into her `Scenarios/`. Cross-character sharing already
 * keeps a present peer's vault read-only by leaving it out of the write pool;
 * this holds the same line when a vault comes into reach any other way (linked
 * to the project, a group store, an id typed by hand). No-op for the operator,
 * for a call with no acting character, and for the character's own vault.
 *
 * @throws RepositoryReadError when whose vault it is cannot be read; nothing is written then
 */
export async function assertPeerVaultCoreClosedToWrites(
  target: WriteTarget,
  context: DocEditToolContext,
  operation: 'file' | 'folder' = 'file'
): Promise<void> {
  if (context.operatorOverride === true) return;
  if (!context.characterId || !target.mountPointId) return;
  if (!pathsOf(target).some((p) => isPeerVaultClosedToWrites(p, operation))) return;
  const holders = await holdersOfStore(target.mountPointId, ['character']);
  // A vault that two characters have is each one's own.
  if (holders.length === 0 || holders.some(({ id }) => id === context.characterId)) return;
  const [owner] = holders;
  logger.info('Refused write to another character\'s core vault files', {
    characterId: context.characterId,
    ownerCharacterId: owner.id,
    mountPointId: target.mountPointId,
    relativePath: target.relativePath,
    operation,
  });
  throw new PathResolutionError(peerVaultCoreRefusal(owner.name, target.relativePath) + (await damagedOwnerNote(holders)), 'ACCESS_DENIED');
}

/** What a refusal adds when the record of one that has the store is damaged; empty otherwise. */
async function damagedOwnerNote(holders: readonly StoreHolder[]): Promise<string> {
  const { label, damagedIds } = await nameHolders(holders);
  return damagedIds.length > 0 ? ` Tell the operator that this store belongs to ${label}.` : '';
}

const OWNER_OVERLAY_FILE_KEYS = new Set<string>(
  [...PROJECT_SINGLE_FILE_OVERLAY_PATHS, ...GROUP_SINGLE_FILE_OVERLAY_PATHS].map((p) => p.toLowerCase())
);

/**
 * Refuse a write to one of the files a project's or group's record is read
 * from (`instructions.md`, `description.md`, `properties.json`, `state.json`
 * at the root of its official store). Those are the operator's: the standing
 * instructions in every in-scope character's prompt are built from them.
 * Reads stay open. Applies to every caller but the operator.
 *
 * @throws RepositoryReadError when whose store it is cannot be read; nothing is written then
 */
export async function assertNotOwnerOverlayFile(
  target: WriteTarget,
  context: DocEditToolContext
): Promise<void> {
  if (context.operatorOverride === true) return;
  if (!target.mountPointId) return;
  const isOverlayFile = pathsOf(target).some((p) => {
    const segments = ownVaultPathSegments(p);
    return segments.length === 1 && OWNER_OVERLAY_FILE_KEYS.has(segments[0].toLowerCase());
  });
  if (!isOverlayFile) return;
  const holders = await holdersOfStore(target.mountPointId, ['project', 'group']);
  const [owner] = holders;
  if (!owner) return;
  logger.info('Refused character write to a project/group overlay file', {
    characterId: context.characterId,
    ownerKind: owner.kind,
    ownerId: owner.id,
    mountPointId: target.mountPointId,
    relativePath: target.relativePath,
  });
  throw new PathResolutionError(
    `"${target.relativePath}" holds the ${owner.kind} "${owner.name}"'s own settings and standing instructions, ` +
      `which only the operator may change (on the ${owner.kind}'s own page). You may read it; nothing was changed, and retrying will not help. ` +
      `If it ought to change, say so to the operator.${await damagedOwnerNote(holders)}`,
    'ACCESS_DENIED'
  );
}

/**
 * The field-aware note for a read or a write of one of the acting character's
 * OWN managed files (a root-level core file, `Prompts/*.md`, `Scenarios/*.md`),
 * or '' when there is none. Appended to the tool result, never written into
 * the file (it would round-trip into the field). Advisory: it blocks nothing.
 * The text is `managedFieldGuidance` — the same summaries `self_inventory`
 * lists under `vault.coreFiles`.
 *
 * Every doc-tool write appends this note, so it is also where a write to her
 * own core file or system prompt reaches her running conversations: the
 * compiled identity stacks of her seats are rebuilt
 * ({@link refreshOwnIdentityStacks}), which is what makes "live from your
 * next turn" true.
 */
export async function managedFieldNoteFor(
  resolved: WriteTarget,
  context: DocEditToolContext,
  action: 'read' | 'write'
): Promise<string> {
  if (!context.characterId || !resolved.mountPointId) return '';
  const file = classifyVaultManagedFile(resolved.relativePath);
  if (!file) return '';
  const guidance = managedFieldGuidance(file);
  if (!guidance) return '';
  // The document is read or written by now: a note that cannot be made does not undo that.
  const ownVaultId = await readOr(null, () => resolveSelfVaultMountPointId(context.characterId), 'the note on what this file is for is left out');
  if (!ownVaultId || ownVaultId !== resolved.mountPointId) return '';
  logger.debug('Appending managed-field guidance to a doc-tool result', {
    characterId: context.characterId,
    relativePath: resolved.relativePath,
    kind: file.kind,
    action,
  });
  // A scenario is not part of the identity stack (a chat takes its text when
  // the scenario is chosen); everything else she owns here is.
  const inIdentityStack = file.kind !== 'scenario';
  const live = inIdentityStack && canRefreshIdentityStacks();
  if (action === 'write' && inIdentityStack) {
    await refreshOwnIdentityStacks(context.characterId, resolved.relativePath);
  }
  const what =
    file.kind === 'prompt'
      ? 'one of your own system prompts'
      : file.kind === 'scenario'
        ? 'one of your own scenarios'
        : 'one of the files that define you';
  const whenLive = file.kind === 'scenario'
    ? 'a chat takes it up when the scenario is chosen'
    : live
      ? 'it is live from your next turn'
      : 'conversations already under way may keep the earlier version until their prompt is next rebuilt';
  const close =
    action === 'write'
      ? `The change is saved; ${whenLive}. If what you just wrote does not fit this, correct it now.`
      : `If you change it, keep to this; ${whenLive}.`;
  return `\n\n[About this file] ${resolved.relativePath} is ${what}, and Quilltap reads it back as part of you. What belongs in it: ${guidance} ${close}`;
}

/**
 * Whether a doc-tool write can rebuild the writer's identity stacks here. Not
 * in the job child (an autonomous room's turn): its writes are buffered for
 * the parent, so a rebuild there would read the file as it was.
 */
function canRefreshIdentityStacks(): boolean {
  return !isJobChild();
}

/**
 * Rebuild the compiled identity stack of every seat the character holds, after
 * she wrote one of her own core files or system prompts with a doc tool. The
 * compiler does not notice a character edit by itself, so without this the
 * chats she is in would go on reading the stack compiled before the write.
 * Fails soft, like every fan-out.
 */
async function refreshOwnIdentityStacks(characterId: string, relativePath: string): Promise<void> {
  if (!canRefreshIdentityStacks()) {
    logger.debug('Own managed file written in the job child; identity stacks left for the next rebuild', {
      characterId,
      relativePath,
    });
    return;
  }
  try {
    const { recompileCharacterSeats } = await import('@/lib/services/system-prompt-compiler/character-fanout');
    const result = await recompileCharacterSeats(characterId, { reason: `own managed file written: ${relativePath}` });
    logger.debug('Rebuilt identity stacks after an own managed-file write', {
      characterId,
      relativePath,
      ...result,
    });
  } catch (error) {
    logger.warn('Could not rebuild identity stacks after an own managed-file write', {
      characterId,
      relativePath,
      error: getErrorMessage(error),
    });
  }
}

/**
 * Say that a tool's answer, or the note it posts, holds text of the file at a path
 * (`noteFileText`): every doc tool that shows any of a file's text calls it, before the
 * note is posted. `texts` are the file's whole texts the tool has in hand, as it was and
 * as it is now.
 */
export async function noteTextShown(resolved: Pick<ResolvedPath, 'mountPointId' | 'relativePath'>, tool: string, ...texts: string[]): Promise<void> {
  const file = { mountPointId: resolved.mountPointId, relativePath: resolved.relativePath };
  await noteFileText(texts.length > 0 ? texts.map((text) => ({ ...file, text })) : [file], tool);
}

/** What the index says a character may do with a file. */
interface PathPolicy {
  characterRead: boolean;
  characterWrite: boolean;
}

/**
 * The policy that governs a resolved path, or null when the index has no row
 * for it. In a folder-backed store two rows can speak for one file: the one at
 * the path as given, and the one at the path the disk has for it
 * (`ResolvedPath.diskRelativePath`), which is another where the path runs
 * through a linked folder or is spelled otherwise. An entry an earlier version
 * left under the path as typed may still say the file is open (#1135), so both
 * are asked and the stricter flag holds. A link at the end of the path is asked
 * about by its own path as well, since an upload can be filed there.
 *
 * A row is the answer where there is one: the writers derive its flags from the
 * file's text (`policyFor`), an upload's included. A file on disk can be newer
 * than its row, though, and {@link policyAt} says what else can close the path.
 */
async function policyLinkFor(resolved: ResolvedPath): Promise<PathPolicy | null> {
  if (!resolved.mountPointId) return null;
  const store = await folderBackedStoreOf(resolved);
  const fileAt = resolved.diskRelativePath ?? resolved.relativePath;
  const found: PathPolicy[] = [];
  for (const relativePath of pathsOf(resolved)) {
    const policy = await policyAt(resolved.mountPointId, store, relativePath, relativePath === fileAt);
    if (policy) found.push(policy);
  }
  if (found.length === 0) return null;
  const policy: PathPolicy = {
    characterRead: found.every((one) => one.characterRead),
    characterWrite: found.every((one) => one.characterWrite),
  };
  if (pathsOf(resolved).length > 1) {
    logger.debug('Policy looked up under a path as typed and as the disk has it', {
      mountPointId: resolved.mountPointId,
      paths: pathsOf(resolved),
      found: found.length,
      ...policy,
    });
  }
  return policy;
}

/** The store of a path when its files are on disk; null for a database-backed one. */
async function folderBackedStoreOf(resolved: ResolvedPath): Promise<DocMountPoint | null> {
  if (!resolved.mountPointId || resolved.mountType === 'database') return null;
  const { mountPointId } = resolved;
  return withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
}

/**
 * The policy at one path: its row's, and for a file on disk saved since the row
 * was made, what it says for itself now as well (the stricter holds). Without a
 * row, in a folder-backed store,
 * that of an upload whose accented name is this one in another spelling (a file
 * put here would take its place), else what a file on disk that is not
 * indexed says for itself (`onDisk`: the path is where the file is). Null when
 * nothing there has a policy.
 */
async function policyAt(
  mountPointId: string,
  store: DocMountPoint | null,
  relativePath: string,
  onDisk = true,
): Promise<PathPolicy | null> {
  const row = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath))
    ?? (store ? await findUploadHoldingPath(store, relativePath) : null);
  if (row) {
    // Asked at the path as given: an upload found by another spelling is not the file there.
    const now = store && onDisk ? await policyOfFileChangedSince(store, { ...row, relativePath }) : null;
    return {
      characterRead: row.allowCharacterRead !== false && now?.characterRead !== false,
      characterWrite: row.allowCharacterWrite !== false && now?.characterWrite !== false,
    };
  }
  return store && onDisk ? policyOfUnindexedFile(store, relativePath) : null;
}

/**
 * Whether the file at a path is closed to the calling character. For a tool that
 * says what is at a path which is not the kind of thing it is for (the folder
 * tools): it then answers as if nothing were there. Also for a document the operator
 * pointed at that a turn is about to hand to a character (`doc-references-section.ts`).
 */
export async function isFileClosedToCharacter(
  resolved: ResolvedPath,
  context: Pick<DocEditToolContext, 'operatorOverride' | 'characterId'> = {},
): Promise<boolean> {
  if (context.operatorOverride === true) return false;
  const closed = (await policyLinkFor(resolved))?.characterRead === false;
  if (closed) {
    logger.info('The file at a path is closed to characters', {
      mountPointId: resolved.mountPointId, relativePath: resolved.relativePath, characterId: context.characterId,
    });
  }
  return closed;
}

/**
 * Whether a path runs through a file that `isInTheWay` says a character may not
 * know of or change. In a folder-backed store the write would be refused by
 * naming the file that is in the way; in a database-backed one nothing is.
 */
async function runsThroughFile(resolved: ResolvedPath, isInTheWay: (policy: PathPolicy) => boolean): Promise<boolean> {
  const store = await folderBackedStoreOf(resolved);
  if (!store) return false;
  const folders = new Set(pathsOf(resolved).flatMap((p) => {
    const names = p.split('/').slice(0, -1);
    return names.map((_, i) => names.slice(0, i + 1).join('/'));
  }));
  for (const folder of folders) {
    const policy = await policyAt(store.id, store, folder);
    if (!policy || !isInTheWay(policy)) continue;
    logger.debug('A path runs through a file characters may not change', { mountPointId: store.id, relativePath: resolved.relativePath });
    return true;
  }
  return false;
}

/**
 * Throw a not-found-style PathResolutionError when the acting character may not
 * read the resolved document (`character_read:false`). No-op for the operator,
 * for non-mount scopes (a project's legacy directory has no policy row), and for
 * paths at which nothing has a policy. A Markdown file with no link row (left out
 * by the store's patterns, or not indexed yet) is asked for its own.
 */
export async function assertCharacterMayRead(
  resolved: ResolvedPath,
  context: DocEditToolContext
): Promise<void> {
  if (context.operatorOverride === true) return;
  assertOwnVaultFileOpen(resolved, context);
  if (!resolved.mountPointId) return;
  const policy = await policyLinkFor(resolved);
  if (policy && !policy.characterRead) {
    logger.info('Blocked character read of character_read:false document', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
      characterId: context.characterId,
    });
    // Mirror the "missing file" shape so existence isn't leaked.
    return answerFileNotFound(resolved);
  }
}

/**
 * Throw when the acting character may not change the resolved document, which the
 * tool expects to be there. Checks the read gate first: a `character_read:false`
 * file is reported as not-found (don't leak existence); a
 * readable-but-`character_write:false` file is reported as read-only. No-op for
 * the operator and non-mount scopes. A path where nothing has a policy is allowed,
 * but not one below a closed file. A tool that can make a file at the path asks
 * {@link assertCharacterMayCreateAt} instead.
 */
export async function assertCharacterMayWrite(
  resolved: ResolvedPath,
  context: DocEditToolContext
): Promise<void> {
  if (context.operatorOverride === true) return;
  // Before the "new file" early return: creating a root-level file in her own
  // vault is as closed as editing one.
  assertOwnVaultFileOpen(resolved, context);
  // Likewise: another character's core, and a project's or group's own
  // settings files, are closed whether or not the file exists yet.
  await assertPeerVaultCoreClosedToWrites(resolved, context);
  await assertNotOwnerOverlayFile(resolved, context);
  if (!resolved.mountPointId) return;
  if (await runsThroughFile(resolved, (one) => !one.characterRead)) {
    logger.info('Blocked a character\'s write below a file closed to characters (reported as not-found)', {
      mountPointId: resolved.mountPointId, relativePath: resolved.relativePath, characterId: context.characterId,
    });
    return answerFileNotFound(resolved);
  }
  const policy = await policyLinkFor(resolved);
  if (!policy) return; // nothing there has a policy to honour
  if (!policy.characterRead) {
    logger.info('Blocked character write of character_read:false document (reported as not-found)', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
      characterId: context.characterId,
    });
    return answerFileNotFound(resolved);
  }
  if (!policy.characterWrite) {
    logger.info('Blocked character write of character_write:false document', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
      characterId: context.characterId,
    });
    throw new PathResolutionError(
      `This document is read-only to characters: ${resolved.relativePath}`,
      'ACCESS_DENIED'
    );
  }
}

/**
 * Throw when the acting character may not make a file or a folder at a path, or
 * replace the file there: for a tool whose call succeeds where nothing is
 * (`doc_write_file`, `doc_write_blob`, `doc_open_document` with `create`,
 * `doc_create_folder`, and the destination of a move or a copy). A closed file, a
 * read-only one and a path through either all get {@link answerNotWritable}. What
 * is refused by the path alone (a vault's core, a project's settings files) is
 * said first, in its own words: it is said whether or not a file is there. Ask it
 * after everything else that can be wrong with the call, or a call that could
 * never have made a file tells the two apart. No-op for the operator and non-mount
 * scopes.
 */
export async function assertCharacterMayCreateAt(
  resolved: ResolvedPath,
  context: DocEditToolContext,
  making: 'file' | 'folder' = 'file',
): Promise<void> {
  if (context.operatorOverride === true) return;
  if (making === 'file') assertOwnVaultFileOpen(resolved, context);
  await assertPeerVaultCoreClosedToWrites(resolved, context, making);
  if (making === 'file') await assertNotOwnerOverlayFile(resolved, context);
  if (!resolved.mountPointId) return;
  const isClosedOrReadOnly = (policy: PathPolicy) => !policy.characterRead || !policy.characterWrite;
  const policy = await policyLinkFor(resolved);
  if (!(policy && isClosedOrReadOnly(policy)) && !(await runsThroughFile(resolved, isClosedOrReadOnly))) return;
  logger.info('Blocked a character from making something at a path a protected file keeps (reported as not writable)', {
    mountPointId: resolved.mountPointId,
    relativePath: resolved.relativePath,
    making,
    characterId: context.characterId,
  });
  return answerNotWritable(resolved);
}

/**
 * What an enumeration of a store must leave out for the caller
 * ({@link characterReadRuleFor}). A tool that names or quotes a file of a
 * folder-backed store asks `isClosedOnDisk`, also when it goes by the index rows:
 * the file may have been closed since the last scan.
 */
export interface CharacterReadRule {
  /** Closed by its index row. */
  isClosed: (relativePath: string) => boolean;
  /** The same for a file met on disk, which may have no row or a newer text: then the file itself says. */
  isClosedOnDisk: (relativePath: string) => Promise<boolean>;
}

/** Files of a folder-backed store asked for their policy at once. */
const DISK_CHECKS_AT_ONCE = 64;

/** The rows of files that a {@link CharacterReadRule} leaves open, many asked at once. */
export async function rowsLeftOpen<T extends { relativePath: string }>(
  rows: readonly T[],
  isClosedOnDisk: CharacterReadRule['isClosedOnDisk'],
): Promise<T[]> {
  const open: T[] = [];
  for (let i = 0; i < rows.length; i += DISK_CHECKS_AT_ONCE) {
    const batch = rows.slice(i, i + DISK_CHECKS_AT_ONCE);
    const closed = await Promise.all(batch.map((row) => isClosedOnDisk(row.relativePath)));
    open.push(...batch.filter((_, index) => !closed[index]));
  }
  return open;
}

/** What the files of a store last said on disk, by store and then by path, for a caller that only counts them. */
const countedOnDisk = createCache<Map<string, { lastModified: string; closed: boolean }>>('doc-edit.counted-on-disk', { maxEntries: 16, ttlMs: 60_000 });

/**
 * The files of a store that `character_read: false` hides from the calling
 * character, as two tests for a listing or a search. Everything is open to the
 * operator.
 *
 * `onlyCounted` is for a summary that says how many files a store holds and names
 * none: a file on disk is then asked once a minute at most, however often the
 * summary is, since a store can hold a hundred thousand of them. Its row is still
 * asked every time.
 */
export async function characterReadRuleFor(
  mountPointId: string,
  context: DocEditToolContext,
  { onlyCounted = false }: { onlyCounted?: boolean } = {},
): Promise<CharacterReadRule> {
  if (context.operatorOverride === true) return { isClosed: () => false, isClosedOnDisk: async () => false };
  const { docMountFileLinks, docMountPoints } = getRepositories();
  const indexed = new Map((await docMountFileLinks.findByMountPointId(mountPointId))
    .map((link) => [foldStorePath(link.relativePath), link]));
  const store = await docMountPoints.findById(mountPointId);
  logger.debug('Reading a store\'s files by what characters may read', {
    mountPointId, characterId: context.characterId, closed: [...indexed.values()].filter((link) => link.allowCharacterRead === false).length,
  });
  const isClosed = (relativePath: string) => indexed.get(foldStorePath(relativePath))?.allowCharacterRead === false;
  let counted: Map<string, { lastModified: string; closed: boolean }> | null = null;
  if (onlyCounted && store && store.mountType !== 'database') {
    counted = countedOnDisk.peek(mountPointId) ?? new Map();
    // Set once, so that all of it is a minute old at most.
    if (countedOnDisk.peek(mountPointId) === undefined) countedOnDisk.set(mountPointId, counted);
  }
  return {
    isClosed,
    isClosedOnDisk: async (relativePath) => {
      // A database-backed store has no file on disk to say more than the row.
      if (!store || store.mountType === 'database' || isClosed(relativePath)) return isClosed(relativePath);
      const key = foldStorePath(relativePath);
      const row = indexed.get(key);
      const known = row && counted?.get(key);
      if (known && known.lastModified === row.lastModified) return known.closed;
      const closed = (await (row ? policyOfFileChangedSince(store, row) : policyOfUnindexedFile(store, relativePath)))?.characterRead === false;
      if (row) counted?.set(key, { lastModified: row.lastModified, closed });
      return closed;
    },
  };
}

/**
 * The rows of a store that the calling character may be told of
 * ({@link characterReadRuleFor}, and nothing under `Disguises/`): for a report that
 * names, counts or dates the files of a store. Filter first, then count.
 */
export async function rowsOpenToCharacter<T extends { relativePath: string }>(
  mountPointId: string,
  rows: readonly T[],
  context: DocEditToolContext,
  { onlyCounted = false }: { onlyCounted?: boolean } = {},
): Promise<T[]> {
  if (context.operatorOverride === true) return [...rows];
  const { isClosedOnDisk } = await characterReadRuleFor(mountPointId, context, { onlyCounted });
  const open = await rowsLeftOpen(rows.filter((row) => !isUnderDisguisesFolder(row.relativePath)), isClosedOnDisk);
  logger.debug('Left the files closed to characters out of a report on a store', {
    mountPointId, characterId: context.characterId, rows: rows.length, closed: rows.length - open.length,
  });
  return open;
}

/**
 * What the calling character may be told of a document that is open in a chat.
 * Only `open` lets it be named. `unchecked` is a document whose store or policy
 * could not be read: the caller says that one could not be checked, without
 * naming it, and never that nothing is open. The operator can open any file
 * there, so the row is resolved as the operator resolves it. One whose store is
 * gone or disabled is `closed`: nothing says that it is open to characters.
 */
export async function openDocumentStanding(
  document: { scope: DocEditScope; mountPoint?: string | null; filePath: string },
  context: Pick<DocEditToolContext, 'projectId' | 'characterId'>,
): Promise<'open' | 'closed' | 'unchecked'> {
  try {
    // Strict whoever asks: outside the scope, a policy row that could not be read
    // is no row, and the document would count as open.
    return await withStrictRepositoryFailures(async () => {
      const resolved = await resolveDocEditPath(document.scope, document.filePath, {
        mountPoint: document.mountPoint ?? undefined, projectId: context.projectId, operatorOverride: true,
      });
      return leadsIntoDisguises(resolved) || await isFileClosedToCharacter(resolved, { characterId: context.characterId })
        ? 'closed' : 'open';
    });
  } catch (error) {
    // The resolver's refusal is an answer; anything else is a check that was not made.
    const standing = error instanceof PathResolutionError && !error.storeUnread ? 'closed' : 'unchecked';
    logger.warn('An open document is not named to the character: its store or policy did not say that it may be', {
      scope: document.scope, characterId: context.characterId, standing, error: getErrorMessage(error),
    });
    return standing;
  }
}

/**
 * Whether any document in a folder is `character_write:false` (or
 * `character_read:false`, which is stricter still), so that a character may
 * neither move nor delete the folder. It answers only yes or no: a refusal that
 * names a read-only document and not a closed one tells which it was. A Markdown
 * file on disk with no index row, or
 * saved since its row was made, counts by its own frontmatter. The folder is
 * looked for under every path it has ({@link pathsOf}), or a folder link reached
 * through a linked parent would be moved with the uploads filed under its own
 * path. A path that ends in a symbolic link is the link: moving or deleting it
 * leaves what it leads to alone, so only an upload filed under the link's own path
 * counts, and a link to a folder with a protected document is a link like any
 * other. Always false for the operator and non-mount scopes.
 */
export async function folderHoldsProtectedFile(
  resolved: ResolvedPath,
  context: DocEditToolContext
): Promise<boolean> {
  if (context.operatorOverride === true) return false;
  const { mountPointId } = resolved;
  if (!mountPointId) return false;
  const repos = getRepositories();
  const links = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointId(mountPointId));
  const isLink = resolved.entryPath !== undefined;
  const ownPaths = isLink ? pathsOf({ ...resolved, diskRelativePath: undefined }) : pathsOf(resolved);
  const folders = [...new Set(ownPaths.map((p) => p.replace(/\\/g, '/').replace(/\/+$/, '')))];
  const found = (protectedPath: string): true => {
    logger.info('A folder holds a document characters may not move or delete', {
      mountPointId: resolved.mountPointId,
      folder: resolved.relativePath,
      protectedPath,
      characterId: context.characterId,
    });
    return true;
  };
  // The store's own folder holds everything; "Notes" does not hold "Notes-archive/x.md".
  const inFolder = links.filter((link) => (!isLink || link.source === 'database') && folders.some((folder) => folder === '' || isInsideStoreFolder(link.relativePath, folder)));
  for (const link of inFolder) {
    if (link.allowCharacterWrite === false || link.allowCharacterRead === false) {
      return found(link.relativePath);
    }
  }
  if (isLink) {
    logger.debug('A folder path is a symbolic link; what it leads to is not asked about', {
      mountPointId: resolved.mountPointId, folder: resolved.relativePath, uploads: inFolder.length,
    });
    return false;
  }
  const store = await folderBackedStoreOf(resolved);
  if (!store) return false;
  for (const link of inFolder) {
    const now = await policyOfFileChangedSince(store, link);
    if (now && !(now.characterRead && now.characterWrite)) return found(link.relativePath);
  }
  const indexed = new Set(links.map((link) => foldStorePath(link.relativePath)));
  // On disk the paths lead to one folder, and its files are indexed where it really is.
  const [unindexed] = await protectedUnindexedFilesUnder(
    store, resolved.diskRelativePath ?? resolved.relativePath, (p) => indexed.has(foldStorePath(p)));
  return unindexed !== undefined && found(unindexed);
}

/**
 * Refuse to move a folder that holds a protected document
 * ({@link folderHoldsProtectedFile}), in the same words whichever kind it is. A
 * folder to be deleted is refused as one that is not empty, which it is.
 */
export async function assertCharacterMayMoveFolder(resolved: ResolvedPath, context: DocEditToolContext): Promise<void> {
  if (!(await folderHoldsProtectedFile(resolved, context))) return;
  await assertMissingNotUnreachable(resolved);
  throw new PathResolutionError(
    `This folder cannot be moved: ${resolved.relativePath}. It holds something characters may not move or delete; nothing was changed.`,
    'ACCESS_DENIED',
  );
}

/**
 * Build resolution context for a read operation. When the chat has
 * `allowCrossCharacterVaultReads` enabled, the vaults of other present
 * participants are added to `characterIds` so the path resolver admits them.
 */
export async function buildReadResolutionContext(
  input: QtapAddressableInput,
  context: DocEditToolContext
) {
  // Accept a qtap:// URI in place of scope/mount_point/path. Idempotent when the
  // handler already normalized (the common case), so this never double-parses.
  input = applyQtapUriToInput(input);
  const opaque = await actingCharacterIsOpaqueToVaults(context);
  if (opaque) {
    // `guardOwnVault` hides peer vaults and guards the core of her own, and
    // leaves group, project and global reachable. The character is still
    // passed: group membership is derived from `characterId` and from nothing
    // else (bug 152).
    return {
      projectId: context.projectId,
      characterId: context.characterId,
      guardOwnVault: true,
      mountPoint: input.mount_point,
      operatorOverride: context.operatorOverride,
      mountPool: context.mountPool,
    };
  }
  const peerCharacterIds = await collectPeerCharacterIdsForReads(context);
  return {
    projectId: context.projectId,
    characterId: context.characterId,
    characterIds: peerCharacterIds.length > 0 ? peerCharacterIds : undefined,
    mountPoint: input.mount_point,
    operatorOverride: context.operatorOverride,
    mountPool: context.mountPool,
  };
}

/**
 * Build resolution context for a write operation. Peer vaults are never
 * admitted here; attempts to write to a peer's vault by name or ID raise
 * a clear read-only error before resolution runs.
 */
export async function buildWriteResolutionContext(
  input: QtapAddressableInput,
  context: DocEditToolContext
) {
  // Accept a qtap:// URI in place of scope/mount_point/path (see read builder).
  input = applyQtapUriToInput(input);
  const opaque = await actingCharacterIsOpaqueToVaults(context);
  if (opaque) {
    // See the read builder (bug 152).
    return {
      projectId: context.projectId,
      characterId: context.characterId,
      guardOwnVault: true,
      mountPoint: input.mount_point,
      operatorOverride: context.operatorOverride,
      mountPool: context.mountPool,
    };
  }
  const peerCharacterIds = await collectPeerCharacterIdsForReads(context);
  await assertWriteDoesNotTargetPeerVault(input.mount_point, peerCharacterIds);
  return {
    projectId: context.projectId,
    characterId: context.characterId,
    mountPoint: input.mount_point,
    operatorOverride: context.operatorOverride,
    mountPool: context.mountPool,
  };
}

/**
 * A scope's store as a listing needs it: the project's official store (from
 * `resolveProjectStore`, `lib/mount-index/reach.ts` — the store row fits) or
 * the Quilltap General store ({@link resolveGeneralStoreMount}).
 */
export interface OfficialProjectMount {
  id: string;
  name: string;
  basePath: string;
  mountType: 'filesystem' | 'obsidian' | 'database';
}

/**
 * The Quilltap General store, which `scope: 'general'` means (#402), as a
 * listing needs it. Null when the instance has none recorded, or it is
 * missing or out of sight; unlike the project scope there is no directory on disk
 * to fall back to.
 *
 * @throws when it cannot be read: that is not an instance without the store
 */
export async function resolveGeneralStoreMount(): Promise<OfficialProjectMount | null> {
  const generalMountPointId = await getGeneralMountPointId();
  if (!generalMountPointId) {
    logger.debug('No Quilltap General store is recorded; the general scope lists nothing');
    return null;
  }
  const mp = await getRepositories().docMountPoints.findById(generalMountPointId);
  if (!mp || !storeMayBeRead(mp)) {
    logger.debug('The Quilltap General store is missing or may not be read; the general scope lists nothing', {
      generalMountPointId,
      found: !!mp,
    });
    return null;
  }
  return { id: mp.id, name: mp.name, basePath: mp.basePath, mountType: mp.mountType };
}
