/**
 * Operator Document Actions
 *
 * What is the operator's own in Document Mode: access contexts, path
 * resolution with the operator override, blank-document naming, the open
 * and editor-write compositions, qtap:// target classification, and store
 * listing. Every file-level job (read, write, rename, delete, create, view
 * classification) is the document core's (`lib/documents/core`), which the
 * `doc_*` tools drive too. Two routes drive this module:
 *
 * - `/api/v1/chats/[id]?action=…-document` — the chat-scoped route, which adds
 *   chat_documents row tracking and Librarian announcements on top.
 * - `/api/v1/documents?action=…` — the chat-less standalone route (the left
 *   rail's Document Mode), which uses the core directly: no chat rows, no
 *   Librarian, nobody to announce to.
 *
 * @module lib/documents/operator-doc-actions
 */

import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { logger } from '@/lib/logger';
import {
  resolveDocEditPath,
  isTextFile,
  type DocEditScope,
  type ResolvedPath,
} from '@/lib/doc-edit';
import { mimeForExtension } from '@/lib/mount-index/path-utils';
import { getErrorMessage } from '@/lib/error-utils';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DocumentViewTarget } from '@/lib/folder-browser/document-actions';
import type { ChatMetadata } from '@/lib/schemas/types';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import {
  createDocument,
  ensureDocument,
  pathTaken,
  readDocument,
  recordedPathOf,
  viewTargetFor,
  writeDocument,
  DocumentConflictError,
  DocumentMissingError,
  DocumentReadOnlyError,
  type RecordedPath,
} from './core';
import path from 'path';

/**
 * Who is reaching for documents: the chat route fills this from the chat's
 * project and character participants; the standalone route passes an empty
 * context (no project, no characters) and relies on the operator override.
 */
export interface DocumentAccessContext {
  projectId?: string;
  characterIds: string[];
}

/** An access context with nothing behind it — the standalone (chat-less) caller. */
export const STANDALONE_ACCESS_CONTEXT: DocumentAccessContext = Object.freeze({
  projectId: undefined,
  characterIds: [],
});

/**
 * The access context a chat's Document Mode resolves against: the chat's
 * project plus every character participant (deduped). The chat-scoped document
 * actions and the qtap:// target stream both derive it from the same row.
 */
export function documentAccessContextForChat(
  chat: Pick<ChatMetadata, 'projectId' | 'participants'>,
): DocumentAccessContext {
  const characterIds = new Set<string>();
  // A partially-hydrated row (fixtures, older callers) may lack the array.
  const participants = Array.isArray(chat.participants) ? chat.participants : [];
  for (const participant of participants) {
    if (participant?.characterId) characterIds.add(participant.characterId);
  }
  return { projectId: chat.projectId ?? undefined, characterIds: Array.from(characterIds) };
}

export { DocumentConflictError, DocumentMissingError, DocumentReadOnlyError } from './core';

/**
 * Resolve a document path for an operator-driven Document Mode action
 * (open/read/write/rename/delete from the UI). The operator may reach any
 * store that may be read — including ones picked via the picker's "look everywhere"
 * mode and the chat-less standalone surface. Character doc tools use a
 * separate code path and never get this override.
 */
export async function resolveOperatorDocPath(
  ctx: DocumentAccessContext,
  params: {
    scope: DocEditScope;
    filePath: string;
    mountPoint?: string;
    /** Resolves the reserved `self` mount token to this character's vault. */
    characterId?: string;
  },
): Promise<ResolvedPath> {
  return resolveDocEditPath(params.scope, params.filePath, {
    projectId: ctx.projectId,
    characterIds: ctx.characterIds,
    characterId: params.characterId,
    mountPoint: params.mountPoint,
    operatorOverride: true,
  });
}

/**
 * {@link resolveOperatorDocPath} for a caller that already holds the store: a
 * sweep over every document in it (the Library's Search & Replace). The
 * operator override gathers every store that may be read on each call and looks each
 * one up, which is a query per store per document; handing the resolver the
 * one store as its whole pool resolves the same path with a single lookup.
 * No character is named, so the path is resolved as the operator's and
 * nothing a character may not see is hidden.
 */
export async function resolveOperatorDocPathInStore(
  mountPointId: string,
  filePath: string,
): Promise<ResolvedPath> {
  return resolveDocEditPath('document_store', filePath, {
    mountPoint: mountPointId,
    mountPool: {
      characterMountPointId: null,
      participantMountPointIds: [],
      groupMountPointIds: [],
      projectMountPointIds: [mountPointId],
      globalMountPointId: null,
      unread: [],
    },
  });
}

/** Classify a resolved target for qtap:// link gating: document, image, or other. */
export async function classifyResolvedTarget(
  repos: RepositoryContainer,
  resolved: ResolvedPath,
): Promise<'document' | 'image' | 'other'> {
  if (isTextFile(resolved.relativePath)) {
    return 'document';
  }

  const extensionMime = mimeForExtension(resolved.relativePath);
  if (extensionMime.startsWith('image/')) {
    return 'image';
  }

  if (resolved.mountType === 'database' && resolved.mountPointId) {
    const link = await repos.docMountFileLinks.findByMountPointAndPath(
      resolved.mountPointId,
      resolved.relativePath,
    );
    if (link?.fileType === 'blob') {
      const blob = await repos.docMountBlobs.findByFileId(link.fileId);
      if (blob?.storedMimeType?.startsWith('image/')) {
        return 'image';
      }
    }
  }

  return 'other';
}

/**
 * Pick an unused "Untitled Document.md" filename inside `targetFolder`.
 * On collision, appends a counter ("Untitled Document 2.md", etc.). Returns
 * both the relative file path (for tracking rows and rename math) and the
 * resolved path it lives at (so the caller can write without a second
 * resolution round-trip).
 */
export async function pickUntitledDocumentPath(
  ctx: DocumentAccessContext,
  scope: DocEditScope,
  mountPoint: string | undefined,
  targetFolder: string | undefined,
): Promise<{ filePath: string; resolved: ResolvedPath }> {
  const folder = (targetFolder ?? '').replace(/^\/+|\/+$/g, '');
  const join = (name: string) => (folder ? `${folder}/${name}` : name);
  const MAX_ATTEMPTS = 1000;

  for (let i = 1; i <= MAX_ATTEMPTS; i++) {
    const candidate = i === 1 ? 'Untitled Document.md' : `Untitled Document ${i}.md`;
    const filePath = join(candidate);
    const resolved = await resolveOperatorDocPath(ctx, { scope, filePath, mountPoint });
    // "Free" is free of anything, an uploaded file included: `ensureDocument`
    // will not write over one, so a name only a document-lookup calls free
    // would be picked and then refused, every time.
    if (!(await pathTaken(resolved))) {
      return { filePath, resolved };
    }
  }

  // Defensive: if a thousand "Untitled Document N.md" already exist, fall
  // back to a UUID so the user can still create a new doc.
  const filePath = join(`Untitled Document ${crypto.randomUUID()}.md`);
  const resolved = await resolveOperatorDocPath(ctx, { scope, filePath, mountPoint });
  return { filePath, resolved };
}

export interface OpenDocumentFileParams {
  filePath?: string;
  title?: string;
  scope: DocEditScope;
  mountPoint?: string;
  /** Folder (relative to scope root) for a new blank document; ignored when `filePath` is set. */
  targetFolder?: string;
}

export interface OpenedDocumentFile {
  /** The store's own spelling of the path, which the row records and the client is answered with. */
  filePath: RecordedPath;
  displayTitle: string;
  content: string;
  mtime?: number;
  /** True when a new blank document was created (no `filePath` was given). */
  isNew: boolean;
  /** Set for a file shown read-only (not text); `content` is then empty. */
  viewer?: DocumentViewTarget;
  /**
   * The store the file resolved into, when it lives in one. A route records
   * the id in its `chat_documents` row (`recordedMountPoint`) — never the
   * reference the opener typed, which may be a name the store later gives up.
   */
  mountPointId?: string;
  /** The path the file has on disk, when that is another one (`ResolvedPath.diskRelativePath`). */
  diskRelativePath?: string;
}

/** The part of a resolved path that whoever tells a chat of the file must ask about. */
const diskPathOfResolved = (resolved: ResolvedPath): Pick<ResolvedPath, 'diskRelativePath'> =>
  resolved.diskRelativePath === undefined ? {} : { diskRelativePath: resolved.diskRelativePath };

/** The part of a resolved path an opened document carries on. */
function storeOf(resolved: ResolvedPath): Pick<OpenedDocumentFile, 'mountPointId' | 'diskRelativePath'> {
  return { ...(resolved.mountPointId ? { mountPointId: resolved.mountPointId } : {}), ...diskPathOfResolved(resolved) };
}

/**
 * The file half of opening a document: read an existing file (or, for a file
 * Document Mode only views, its view target), or pick an unused "Untitled
 * Document.md" name and create it blank. Throws {@link DocumentMissingError}
 * when a named file can't be read.
 */
export async function openDocumentFile(
  ctx: DocumentAccessContext,
  params: OpenDocumentFileParams,
): Promise<OpenedDocumentFile> {
  if (params.filePath) {
    try {
      const resolved = await resolveOperatorDocPath(ctx, {
        scope: params.scope,
        filePath: params.filePath,
        mountPoint: params.mountPoint,
      });
      const filePath = await recordedPathOf(resolved);
      const displayTitle = params.title || path.basename(filePath);
      const viewer = await viewTargetFor(resolved);
      if (viewer) {
        logger.debug('openDocumentFile: opening read-only', { filePath, mountPointId: viewer.mountPointId });
        return { filePath, displayTitle, content: '', isNew: false, viewer, ...storeOf(resolved) };
      }
      const { content, mtime } = await readDocument(resolved);
      return { filePath, displayTitle, content, mtime, isNew: false, ...storeOf(resolved) };
    } catch (error) {
      logger.debug('openDocumentFile: file not readable', {
        filePath: params.filePath,
        scope: params.scope,
        mountPoint: params.mountPoint,
        error: getErrorMessage(error),
      });
      throw new DocumentMissingError(`File not found: ${params.filePath}`);
    }
  }

  const picked = await pickUntitledDocumentPath(
    ctx,
    params.scope,
    params.mountPoint,
    params.targetFolder,
  );
  // Before the blank is made, so that a read that fails leaves none behind.
  const filePath = await recordedPathOf(picked.resolved);
  const ensured = await ensureDocument(picked.resolved);
  if (!ensured.created) {
    // The name was free a moment ago; something else took it.
    throw new DocumentConflictError('A file already exists at that name.');
  }
  return {
    filePath,
    displayTitle: params.title || path.basename(filePath),
    content: '',
    mtime: ensured.mtime,
    isNew: true,
    ...storeOf(picked.resolved),
  };
}

/**
 * Write a document from the editor: resolve with the operator override,
 * refuse a file Document Mode only views ({@link DocumentReadOnlyError}),
 * then the core's {@link writeDocument} (mtime-checked, refreshed). A stale
 * mtime surfaces as a {@link DocumentConflictError} for the route to map.
 * With `createOnly` it is the core's {@link createDocument} instead: `mtime`
 * is not read, and a path anything holds is the same conflict, with nothing
 * written. Answers the file's path on disk too, when it is another one than was
 * given: `contentHiddenFromCharacters` has to be asked about both.
 */
export async function writeDocumentFile(
  ctx: DocumentAccessContext,
  params: {
    filePath: string;
    scope: DocEditScope;
    mountPoint?: string;
    content: string;
    mtime?: number;
    createOnly?: boolean;
  },
): Promise<{ mtime: number; diskRelativePath?: string }> {
  const resolved = await resolveOperatorDocPath(ctx, {
    scope: params.scope,
    filePath: params.filePath,
    mountPoint: params.mountPoint,
  });

  if (params.createOnly) {
    const made = await createDocument(resolved, params.content);
    if (!made.created) throw new DocumentConflictError('Something is already at that name; nothing was written.');
    return { mtime: made.mtime, ...diskPathOfResolved(resolved) };
  }

  if (await viewTargetFor(resolved)) {
    throw new DocumentReadOnlyError(`${params.filePath} is shown read-only and cannot be written from the editor`);
  }

  return { ...(await writeDocument(resolved, params.content, params.mtime)), ...diskPathOfResolved(resolved) };
}

/**
 * Kind of an accessible store, used by the picker to bucket the right-column
 * accordions. `character` → a character vault; `document-store` → any other
 * document store.
 */
export type AccessibleStoreKind = 'character' | 'document-store';

export interface AccessibleStoreOption {
  /** Mount point UUID — used to list files (`/api/v1/mount-points/:id/files`). */
  mountPointId: string;
  /**
   * The mount point's own name, as the store browser and the picker show it.
   * A document open names its store by `mountPointId`, which a rename cannot
   * break; the name is for people.
   */
  name: string;
  /** Display label for the row — character name for vaults, store name otherwise. */
  label: string;
  kind: AccessibleStoreKind;
  mountType: 'filesystem' | 'obsidian' | 'database';
  storeType: 'documents' | 'character';
  /** Present for `kind: 'character'`. */
  characterId?: string;
  /**
   * True when this store is reachable via a group membership of some character
   * participant. The picker buckets these into a dedicated "Group Files"
   * accordion. Only the chat route can know this — the standalone route never
   * sets it.
   */
  isGroupStore?: boolean;
}

/** A store the picker reaches from a left-column button (Project library, General library). */
export interface LibraryTarget {
  mountPointId: string;
  /** The store's own name, for display; an open names the store by `mountPointId`. */
  name: string;
  mountType: 'filesystem' | 'obsidian' | 'database';
}

/**
 * Quilltap General, the instance-wide store behind the picker's "General
 * library" button. Null when it is not provisioned; frozen, it is
 * still a library to read from.
 */
export async function resolveGeneralLibrary(repos: RepositoryContainer): Promise<LibraryTarget | null> {
  const generalId = await getGeneralMountPointId();
  if (!generalId) return null;
  const mp = await repos.docMountPoints.findById(generalId);
  if (!mp || !storeMayBeRead(mp)) {
    logger.debug('resolveGeneralLibrary: Quilltap General is missing or may not be read', { generalId });
    return null;
  }
  return { mountPointId: mp.id, name: mp.name, mountType: mp.mountType };
}

/**
 * One picker row for a store. Labelled by the owning character's name when
 * `owner` is given (a vault), else by the store's own name.
 */
export function storeOptionFor(
  mp: Pick<DocMountPoint, 'id' | 'name' | 'mountType' | 'storeType'>,
  kind: AccessibleStoreKind,
  extra: { owner?: { id: string; name?: string | null }; isGroupStore?: boolean } = {},
): AccessibleStoreOption {
  return {
    mountPointId: mp.id,
    name: mp.name,
    label: extra.owner?.name ?? mp.name,
    kind,
    mountType: mp.mountType,
    storeType: mp.storeType,
    ...(extra.owner ? { characterId: extra.owner.id } : {}),
    ...(extra.isGroupStore ? { isGroupStore: true } : {}),
  };
}

/**
 * Every store that may be read, frozen ones included — the "look everywhere" listing. Character vaults are
 * labelled by their owning character's name. `exclude` holds back stores the
 * caller surfaces elsewhere (the chat route's project-official mount);
 * `groupMountIds` lets the chat route tag its reachable group stores.
 */
export async function listAllReadableStores(
  repos: RepositoryContainer,
  opts: { exclude?: Set<string>; groupMountIds?: Set<string> } = {},
): Promise<AccessibleStoreOption[]> {
  const exclude = opts.exclude ?? new Set<string>();
  const groupMountIds = opts.groupMountIds ?? new Set<string>();

  const [mounts, characters] = await Promise.all([
    repos.docMountPoints.findReadable(),
    repos.characters.findAllRaw(),
  ]);
  // Reverse-map character vaults to their owning character for labelling.
  const vaultOwner = new Map<string, { id: string; name: string }>();
  for (const c of characters) {
    if (c.characterDocumentMountPointId) {
      vaultOwner.set(c.characterDocumentMountPointId, { id: c.id, name: c.name });
    }
  }

  const stores: AccessibleStoreOption[] = [];
  for (const mp of mounts) {
    if (exclude.has(mp.id)) continue;
    exclude.add(mp.id);
    const isCharacter = mp.storeType === 'character';
    const owner = isCharacter ? vaultOwner.get(mp.id) : undefined;
    stores.push(storeOptionFor(mp, isCharacter ? 'character' : 'document-store', {
      owner,
      isGroupStore: groupMountIds.has(mp.id),
    }));
  }
  return stores;
}
