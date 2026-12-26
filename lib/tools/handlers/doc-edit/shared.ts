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

import { hiddenPeerCharacterIds } from '@/lib/disguises/vault-privacy';
import { createServiceLogger } from '@/lib/logging/create-logger';
import {
  PathResolutionError,
  type ResolvedPath,
} from '@/lib/doc-edit';
// Import the pure codec directly (not the barrel) so this module — and the
// handler tests that mock the barrel — never drag in native conversion deps.
import { parseQtapUri } from '@/lib/doc-edit/qtap-uri';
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
import { resolveSelfVaultMountPointId } from '@/lib/doc-edit/path-resolver';
import { matchStoreRef } from '@/lib/mount-index/store-ref';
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
import { isJobChild } from '@/lib/process/runtime';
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
  const link = source.mountPointId
    ? await getRepositories().docMountFileLinks.findByMountPointAndPath(source.mountPointId, source.relativePath)
    : null;
  return !!link && movedFileBoundFor(resolved.mountPointId, resolved.relativePath, link.id);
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

/**
 * The acting character's name as the room knows it: the name in force of
 * their seat in the chat (the outward door), or the character's own name when
 * they hold no seat or the chat cannot be read.
 */
async function seatNameInForce(context: DocEditToolContext, fallback: string): Promise<string> {
  if (!context.chatId || !context.characterId) return fallback;
  try {
    const chat = await getRepositories().chats.findById(context.chatId);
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
  } catch {
    return fallback;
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
   * Operator "look everywhere" override — every enabled document store is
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
  for (const peerId of peerCharacterIds) {
    const peer = await repos.characters.findById(peerId);
    if (!peer?.characterDocumentMountPointId) continue;
    const mp = await repos.docMountPoints.findById(peer.characterDocumentMountPointId);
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
// protected filenames. The write gate therefore checks readability first.
// ============================================================================

/** What a gate needs to know about where a read or a write lands. */
type WriteTarget = { mountPointId?: string; relativePath: string; diskRelativePath?: string };

/**
 * Every path a gate that goes by path must ask about: the one as typed, and in
 * a folder-backed store the one it leads to on disk, which is another where the
 * path runs through a symbolic link (`ResolvedPath.diskRelativePath`).
 */
function pathsOf(target: WriteTarget): string[] {
  return target.diskRelativePath === undefined ? [target.relativePath] : [target.relativePath, target.diskRelativePath];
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
 */
export async function assertPeerVaultCoreClosedToWrites(
  target: WriteTarget,
  context: DocEditToolContext,
  operation: 'file' | 'folder' = 'file'
): Promise<void> {
  if (context.operatorOverride === true) return;
  if (!context.characterId || !target.mountPointId) return;
  if (!pathsOf(target).some((p) => isPeerVaultClosedToWrites(p, operation))) return;
  const owner = await getRepositories().characters.findByStorePointerRaw(target.mountPointId);
  if (!owner || owner.id === context.characterId) return;
  logger.info('Refused write to another character\'s core vault files', {
    characterId: context.characterId,
    ownerCharacterId: owner.id,
    mountPointId: target.mountPointId,
    relativePath: target.relativePath,
    operation,
  });
  throw new PathResolutionError(peerVaultCoreRefusal(owner.name, target.relativePath), 'ACCESS_DENIED');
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
  const repos = getRepositories();
  const project = await repos.projects.findByStorePointerRaw(target.mountPointId);
  const group = project ? null : await repos.groups.findByStorePointerRaw(target.mountPointId);
  const owner = project
    ? { kind: 'project', name: project.name, editor: 'the project\'s own page' }
    : group
      ? { kind: 'group', name: group.name, editor: 'the group\'s own page' }
      : null;
  if (!owner) return;
  logger.info('Refused character write to a project/group overlay file', {
    characterId: context.characterId,
    ownerKind: owner.kind,
    mountPointId: target.mountPointId,
    relativePath: target.relativePath,
  });
  throw new PathResolutionError(
    `"${target.relativePath}" holds the ${owner.kind} "${owner.name}"'s own settings and standing instructions, ` +
      `which only the operator may change (on ${owner.editor}). You may read it; nothing was changed, and retrying will not help. ` +
      `If it ought to change, say so to the operator.`,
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
  const ownVaultId = await resolveSelfVaultMountPointId(context.characterId);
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
 * The index row whose policy governs a resolved path: the one at the path as
 * given, and failing that the one at the path as the disk spells it
 * (`ResolvedPath.diskRelativePath`). The second look is what stops a file in a
 * folder-backed store from being opened under a spelling its policy row is
 * not filed under.
 */
async function policyLinkFor(resolved: ResolvedPath) {
  if (!resolved.mountPointId) return null;
  const links = getRepositories().docMountFileLinks;
  const link = await links.findByMountPointAndPath(resolved.mountPointId, resolved.relativePath);
  if (link || !resolved.diskRelativePath) return link;
  const onDisk = await links.findByMountPointAndPath(resolved.mountPointId, resolved.diskRelativePath);
  if (onDisk) {
    logger.debug('Policy looked up under the disk spelling of a path', {
      mountPointId: resolved.mountPointId,
      typed: resolved.relativePath,
      onDisk: resolved.diskRelativePath,
    });
  }
  return onDisk;
}

/**
 * Throw a not-found-style PathResolutionError when the acting character may not
 * read the resolved document (`character_read:false`). No-op for the operator,
 * for non-mount scopes (project-legacy / general have no policy row), and for
 * paths with no link row yet (a not-yet-indexed file).
 */
export async function assertCharacterMayRead(
  resolved: ResolvedPath,
  context: DocEditToolContext
): Promise<void> {
  if (context.operatorOverride === true) return;
  assertOwnVaultFileOpen(resolved, context);
  if (!resolved.mountPointId) return;
  const link = await policyLinkFor(resolved);
  if (link && link.allowCharacterRead === false) {
    logger.info('Blocked character read of character_read:false document', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
      characterId: context.characterId,
    });
    // Mirror the "missing file" shape so existence isn't leaked.
    throw new PathResolutionError(`File not found: ${resolved.relativePath}`, 'NOT_FOUND');
  }
}

/**
 * Throw when the acting character may not mutate the resolved document. Checks
 * the read gate first: a `character_read:false` file is reported as not-found
 * (don't leak existence); a readable-but-`character_write:false` file is
 * reported as read-only. No-op for the operator and non-mount scopes. A path
 * with no link row (a brand-new file being created) is allowed.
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
  const link = await policyLinkFor(resolved);
  if (!link) return; // creating a new file — no policy row to honour yet
  if (link.allowCharacterRead === false) {
    logger.info('Blocked character write of character_read:false document (reported as not-found)', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
      characterId: context.characterId,
    });
    throw new PathResolutionError(`File not found: ${resolved.relativePath}`, 'NOT_FOUND');
  }
  if (link.allowCharacterWrite === false) {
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
 * Build the set of relativePaths (lowercased) in a mount point that are hidden
 * from characters by `character_read:false`. Empty for the operator (sees
 * everything) or when no link is blocked. Used by doc_list_files / doc_grep,
 * which enumerate files directly rather than resolving each one.
 */
export async function getCharacterBlockedReadPaths(
  mountPointId: string,
  context: DocEditToolContext
): Promise<Set<string>> {
  const blocked = new Set<string>();
  if (context.operatorOverride === true) return blocked;
  const repos = getRepositories();
  const links = await repos.docMountFileLinks.findByMountPointId(mountPointId);
  for (const link of links) {
    if (link.allowCharacterRead === false) {
      blocked.add(link.relativePath.toLowerCase());
    }
  }
  return blocked;
}

/**
 * Guard a folder delete/move: if any document under `folderRelativePath` is
 * `character_write:false` (or `character_read:false`, which is stricter still),
 * fail the whole operation naming the protected document, so a character can't
 * relocate or delete a protected file by operating on its parent folder. No-op
 * for the operator and non-mount scopes.
 */
export async function assertFolderHasNoWriteProtectedDescendants(
  resolved: ResolvedPath,
  context: DocEditToolContext
): Promise<void> {
  if (context.operatorOverride === true) return;
  if (!resolved.mountPointId) return;
  const repos = getRepositories();
  const links = await repos.docMountFileLinks.findByMountPointId(resolved.mountPointId);
  // Normalise the folder path to a POSIX-style prefix with a trailing slash so
  // "Notes" doesn't match "Notes-archive/x.md".
  const folder = resolved.relativePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const prefix = folder === '' ? '' : `${folder.toLowerCase()}/`;
  // The folder as the disk spells it, when that is another spelling: the
  // index files its documents under that one.
  const diskFolder = resolved.diskRelativePath?.replace(/\/+$/, '');
  const diskPrefix = diskFolder ? `${diskFolder.toLowerCase()}/` : null;
  for (const link of links) {
    const rel = link.relativePath.toLowerCase();
    const inFolder =
      prefix === '' ? true : rel.startsWith(prefix) || (diskPrefix !== null && rel.startsWith(diskPrefix));
    if (!inFolder) continue;
    if (link.allowCharacterWrite === false || link.allowCharacterRead === false) {
      logger.info('Blocked folder operation over a protected document', {
        mountPointId: resolved.mountPointId,
        folder: resolved.relativePath,
        protectedPath: link.relativePath,
        characterId: context.characterId,
      });
      throw new PathResolutionError(
        `This folder contains a protected document (${link.relativePath}) that characters may not move or delete. The operation was cancelled.`,
        'ACCESS_DENIED'
      );
    }
  }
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
 * missing or disabled; unlike the project scope there is no directory on disk
 * to fall back to.
 */
export async function resolveGeneralStoreMount(): Promise<OfficialProjectMount | null> {
  try {
    const generalMountPointId = await getGeneralMountPointId();
    if (!generalMountPointId) {
      logger.debug('No Quilltap General store is recorded; the general scope lists nothing');
      return null;
    }
    const mp = await getRepositories().docMountPoints.findById(generalMountPointId);
    if (!mp || !mp.enabled) {
      logger.debug('The Quilltap General store is missing or disabled; the general scope lists nothing', {
        generalMountPointId,
        found: !!mp,
      });
      return null;
    }
    return { id: mp.id, name: mp.name, basePath: mp.basePath, mountType: mp.mountType };
  } catch (err) {
    logger.warn('Failed to resolve the Quilltap General store', {
      error: getErrorMessage(err),
    });
    return null;
  }
}
