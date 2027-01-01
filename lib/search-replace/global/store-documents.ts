/**
 * Search & Replace over the text documents in the Scriptorium's stores.
 *
 * One walk of every searchable store answers for seven classes: plain
 * documents, scenarios, letters, and the Atlas, Wardrobe, Inventory and
 * Disguises item files. Which class a file is, or whether it is left alone,
 * is {@link classifyStoreDocument}.
 *
 * This is the document layer: each file is rewritten as the operator would
 * rewrite it in the Scriptorium's editor, read with `readDocument` and
 * written with `writeDocument` under the file's own mtime, so the store's
 * guards apply (a store being converted, or frozen, refuses the write, the Inventory's
 * title lint runs) and the write re-chunks the document and queues its
 * embedding. The text is rewritten by kind (`rewriteDocumentText`): prose as
 * prose, YAML front matter and JSON by value, never by key.
 *
 * Files another class owns are not touched here, so nothing is rewritten
 * twice or behind its owner's back:
 *
 *  - a character's managed files (its root-level layout files, `Prompts/`,
 *    `Scenarios/`) belong to Characters, which writes them through the
 *    characters repository;
 *  - a project's or group's overlay files belong to Projects and Groups;
 *  - `Conversation Summaries/` and `Commonplace/` are mirrors, rewritten when
 *    their sources (a chat's summary, a memory digest) are;
 *  - custom tool definitions (`Tools/`), theme drafts (`Themes/`), kept
 *    pictures (`photos/`, or the folder that `photos` links to in a store
 *    kept on disk) and Quilltap General's `state.json` are code or state,
 *    not prose.
 *
 * File and folder names are never changed.
 *
 * @module search-replace/global/store-documents
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { forEachRow } from '@/lib/utils/for-each-row';
import { readDocument, writeDocument, DocumentConflictError } from '@/lib/documents/core';
import { resolveOperatorDocPathInStore } from '@/lib/documents/operator-doc-actions';
import { resolveSearchableStores } from '@/lib/mount-index/searchable-stores';
import { classifyMountOrThrow, type OwnerScope } from '@/lib/mount-index/reach';
import { nameHolder } from '@/lib/mount-index/store-holders';
import { publicErrorMessage } from '@/lib/public-error-text';
import { storeRefusalNow } from '@/lib/mount-index/archived-owner';
import { storeIsFrozen, storeWriteRefusal } from '@/lib/mount-index/capabilities';
import { ownVaultPathSegments } from '@/lib/characters/vault/core-guard';
import {
  CHARACTER_VAULT_FILE_PATHS,
  CHARACTER_VAULT_LAYOUT_FOLDERS,
  CHARACTER_WARDROBE_JSON_PATH,
} from '@/lib/characters/vault/layout';
import { foldStorePath, isInsideStoreFolder } from '@/lib/mount-index/store-path-fold';
import { detectNativeText } from '@/lib/mount-index/path-utils';
import { policyFor } from '@/lib/doc-edit/document-policy';
import { PROJECT_SINGLE_FILE_OVERLAY_PATHS } from '@/lib/projects/project-store/schema';
import { GROUP_SINGLE_FILE_OVERLAY_PATHS } from '@/lib/groups/group-store/schema';
import { SUMMARIES_FOLDER } from '@/lib/file-storage/conversation-summary-vault-bridge';
import { COMMONPLACE_FOLDER } from '@/lib/memory/commonplace-file';
import { PHOTOS_FOLDER } from '@/lib/photos/photos-paths';
import { linkedAlbumFolder } from '@/lib/photos/album-places';
import { isStateFolderPath, itemFolderFamilyOf } from '@/lib/mount-index/tier-item-folders';
import { EDITABLE_TEXT_FILE_TYPES, type DocMountPoint } from '@/lib/schemas/mount-index.types';
import { rewriteDocumentText } from '../structured-text';
import type { ReplaceTargetId } from '../targets';
import type { TargetOutcome, TargetPreview } from '../types';
import { untilStopped } from '../until-stopped';
import {
  errorText,
  OutcomeTally,
  PreviewTally,
  type ProgressReporter,
  type ReplaceRun,
  type ReplaceTargetHandler,
} from './handler';

const log = logger.child({ module: 'search-replace:global:store-documents' });

export type StoreDocumentTargetId =
  | 'documents'
  | 'scenarios'
  | 'mail'
  | 'atlas'
  | 'wardrobe'
  | 'inventory'
  | 'disguises';

const IDS = [
  'documents',
  'scenarios',
  'mail',
  'atlas',
  'wardrobe',
  'inventory',
  'disguises',
] as const satisfies readonly StoreDocumentTargetId[];

// One folding rule for a store path segment, the store's own.
const fold = foldStorePath;

/** Mirrors in a character's vault, rewritten with their sources. */
const VAULT_MIRROR_FOLDERS = new Set([SUMMARIES_FOLDER, COMMONPLACE_FOLDER].map(fold));
/** A character's managed folders: the Characters class writes them. */
const VAULT_MANAGED_FOLDERS = new Set(CHARACTER_VAULT_LAYOUT_FOLDERS.map(fold));
/** A character's managed root-level files. */
// The legacy root `wardrobe.json` is read, never written, and holds the same
// enum strings an item file does: left alone with the rest.
const VAULT_MANAGED_FILES = new Set<string>(
  [...CHARACTER_VAULT_FILE_PATHS, CHARACTER_WARDROBE_JSON_PATH].map(fold),
);
/** A project's or group's overlay files, at the root of its official store. */
const OWNER_OVERLAY_FILES = new Set<string>(
  [...PROJECT_SINGLE_FILE_OVERLAY_PATHS, ...GROUP_SINGLE_FILE_OVERLAY_PATHS].map(fold),
);
/** Quilltap General's own state file. */
const GENERAL_STATE_FILE = 'state.json';

/**
 * Which class a text document in a store belongs to, or null when the sweep
 * leaves it alone.
 *
 * `owner` is whose store it is (`classifyMountOrThrow`): Quilltap General, a
 * character's vault, a project's or group's official store, or null for any
 * other store. The item folders mean what they mean only in an owned store;
 * in a store of the operator's own (a folder of notes with a `Mail/` in it),
 * every text file is a plain document.
 *
 * `linkedAlbum` is the folder the store's `photos` link leads to, when it is a
 * link (`linkedAlbumFolder`): the index files what is in the album under that
 * folder's own name, and it is the album all the same (#1156).
 */
export function classifyStoreDocument(
  owner: OwnerScope | null,
  relativePath: string,
  linkedAlbum: string | null = null,
): StoreDocumentTargetId | null {
  const segments = ownVaultPathSegments(relativePath);
  if (segments.length === 0) return null;
  if (owner === null) return 'documents';
  const first = fold(segments[0]);
  const atRoot = segments.length === 1;

  if (atRoot) {
    if (owner === 'character' && VAULT_MANAGED_FILES.has(first)) return null;
    if ((owner === 'project' || owner === 'group') && OWNER_OVERLAY_FILES.has(first)) return null;
    if (owner === 'general' && first === GENERAL_STATE_FILE) return null;
    return 'documents';
  }

  // Never prose, in any owned store: code and state (`Tools/`, `Themes/`) and the album.
  if (isStateFolderPath(relativePath) || first === fold(PHOTOS_FOLDER)) return null;
  if (owner === 'character') {
    if (VAULT_MANAGED_FOLDERS.has(first) || VAULT_MIRROR_FOLDERS.has(first)) return null;
  }
  // The one list of item folders (`tier-item-folders`); a family is its class here.
  const itemClass: StoreDocumentTargetId | null = itemFolderFamilyOf(relativePath);
  if (itemClass) return itemClass;
  // After the item folders: a link that makes one of them the album too does
  // not take its records out of their own class.
  if (linkedAlbum !== null && isInsideStoreFolder(relativePath, linkedAlbum)) return null;
  return 'documents';
}

/** One text document the sweep may rewrite. */
interface Candidate {
  store: DocMountPoint;
  relativePath: string;
  classId: StoreDocumentTargetId;
  /** The text, when the listing already carried it (a database-backed store). */
  preloaded?: string;
}

interface StoreListing {
  candidates: Candidate[];
  /** Stores that could not be listed, or would refuse a write, with the reason. */
  notes: string[];
}

function isEditableText(fileType: string): boolean {
  return (EDITABLE_TEXT_FILE_TYPES as readonly string[]).includes(fileType);
}

function documentLabel(candidate: Pick<Candidate, 'store' | 'relativePath'>): string {
  return `${candidate.relativePath} in ${candidate.store.name}`;
}

/**
 * Every text document in every searchable store that falls in a wanted class.
 * A database-backed store's documents come with their text in one read; a
 * folder-backed store's are read one at a time through the document core.
 *
 * Every read is strict: a store that cannot be read is named in the notes, and
 * a list of stores that cannot be read throws, which the engine reports for
 * every class here.
 */
function listCandidates(wanted: ReadonlySet<ReplaceTargetId>): Promise<StoreListing> {
  return withStrictRepositoryFailures(() => walkStores(wanted));
}

async function walkStores(wanted: ReadonlySet<ReplaceTargetId>): Promise<StoreListing> {
  const repos = getRepositories();
  const { stores, vaultsUnread, unread } = await resolveSearchableStores();
  const listing: StoreListing = { candidates: [], notes: [] };
  if (vaultsUnread) {
    listing.notes.push('The character vaults were left alone: which of them belong to archived characters could not be read.');
  }
  for (const id of unread ?? []) {
    // Its name is in the row that could not be read.
    listing.notes.push(`A document store could not be read and was left alone (its id is ${id}).`);
  }

  await forEachRow(stores, async (store) => {
    // A store that is frozen or being converted takes no write. Say so once,
    // rather than failing every document in it. The vaults of archived characters
    // are not in the list, but for one archived since it was made.
    let refusal: string | null;
    let holder: Awaited<ReturnType<typeof classifyMountOrThrow>>;
    try {
      refusal = await storeRefusalNow(store, 'write');
      holder = refusal ? null : await classifyMountOrThrow(store.id);
    } catch (error) {
      listing.notes.push(`"${store.name}": Could not read who this store belongs to; it was left alone.`);
      log.warn('Could not read who a store belongs to; search and replace left it alone', { mountPointId: store.id, error: errorText(error) });
      return;
    }
    if (refusal) {
      const shut = storeWriteRefusal(store, 'delete') !== null;
      listing.notes.push(`"${store.name}" was left alone: it ${!shut ? 'belongs to an archived character' : storeIsFrozen(store) ? 'is frozen' : 'is being converted'}.`);
      log.debug('Skipping a store that would refuse a write', { mountPointId: store.id, refusal });
      return;
    }

    try {
      const owner = holder?.scope ?? null;
      if (holder && holder.scope !== 'general' && holder.ownerId) {
        // The class that has the files of a sound record does not find this one.
        const { label, damaged } = await nameHolder({ kind: holder.scope, id: holder.ownerId, name: holder.ownerName });
        if (damaged) listing.notes.push(`"${store.name}" belongs to ${label}; the files that are part of that record were left alone.`);
      }
      if (store.mountType === 'database') {
        await forEachRow(await repos.docMountDocuments.findByMountPointId(store.id), (doc) => {
          if (!isEditableText(doc.fileType)) return;
          const classId = classifyStoreDocument(owner, doc.relativePath);
          if (!classId || !wanted.has(classId)) return;
          listing.candidates.push({ store, relativePath: doc.relativePath, classId, preloaded: doc.content ?? '' });
        });
      } else {
        // Only a store kept in a folder can have its album behind a link. Read
        // strictly: a failure leaves the store alone, and does not take what
        // is in the album for plain documents.
        const linkedAlbum = owner === null ? null : await linkedAlbumFolder(store, { strict: true });
        await forEachRow(await repos.docMountFileLinks.findByMountPointId(store.id), (link) => {
          if (!isEditableText(link.fileType)) return;
          const classId = classifyStoreDocument(owner, link.relativePath, linkedAlbum);
          if (!classId || !wanted.has(classId)) return;
          listing.candidates.push({ store, relativePath: link.relativePath, classId });
        });
      }
    } catch (error) {
      listing.notes.push(`"${store.name}" could not be read and was left alone (${publicErrorMessage(error)}).`);
      log.warn('Could not list a store for search and replace', {
        mountPointId: store.id,
        error: errorText(error),
      });
    }
  });
  log.debug('Listed store documents for search and replace', {
    stores: stores.length,
    candidates: listing.candidates.length,
    skippedStores: listing.notes.length,
  });
  return listing;
}

/** A file on disk whose text cannot be written back whole; counted and left alone. */
class NotUtf8Error extends Error {}

/**
 * The document's text as the store holds it now, with the mtime a write must
 * name. A file that is not valid UTF-8 throws {@link NotUtf8Error}. Null when what is at the path is not a document (an uploaded blob's
 * text is not the file's own bytes and is never written back).
 */
async function readThroughCore(candidate: Candidate) {
  const resolved = await resolveOperatorDocPathInStore(candidate.store.id, candidate.relativePath);
  const read = await readDocument(resolved);
  if (read.source !== 'document') return null;
  if (read.notUtf8) {
    log.debug('Left a file that is not valid UTF-8 out of search and replace', {
      mountPointId: candidate.store.id,
      relativePath: candidate.relativePath,
    });
    throw new NotUtf8Error();
  }
  return { resolved, content: read.content, mtime: read.mtime };
}

const UNPARSEABLE_NOTE = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'file holds' : 'files hold'} the term but could not be read as the JSON ${count === 1 ? 'its name says it is' : 'their names say they are'}, and ${count === 1 ? 'was' : 'were'} left alone.`;

const NOT_UTF8_NOTE = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'file is' : 'files are'} not saved as UTF-8 text and ${count === 1 ? 'was' : 'were'} left alone, whether or not ${count === 1 ? 'it holds' : 'they hold'} the term.`;

const FRONT_MATTER_NOTE = (count: number) =>
  `In ${count.toLocaleString('en-US')} ${count === 1 ? 'file' : 'files'} the front matter holds the term but is not valid YAML; it was left as it is and only the body was rewritten.`;

function wantedIds(wanted: ReadonlySet<ReplaceTargetId>): StoreDocumentTargetId[] {
  return IDS.filter((id) => wanted.has(id));
}

export const storeDocumentsHandler: ReplaceTargetHandler<StoreDocumentTargetId> = {
  ids: IDS,

  async scan(run: ReplaceRun, wanted): Promise<TargetPreview[]> {
    const ids = wantedIds(wanted);
    const tallies = new Map(ids.map((id) => [id, new PreviewTally(id)]));
    const unparseable = new Map<StoreDocumentTargetId, number>();
    const badFrontMatter = new Map<StoreDocumentTargetId, number>();
    const notUtf8 = new Map<StoreDocumentTargetId, number>();
    const listing = await listCandidates(wanted);

    await forEachRow(listing.candidates, async (candidate) => {
      const tally = tallies.get(candidate.classId);
      if (!tally) return;
      try {
        const content = candidate.preloaded ?? (await readThroughCore(candidate))?.content;
        if (content === undefined) return;
        const rewrite = rewriteDocumentText(
          candidate.relativePath,
          content,
          run.matcher,
          tally.samplesWanted > 0 ? 1 : 0,
        );
        if (!rewrite.ok) {
          unparseable.set(candidate.classId, (unparseable.get(candidate.classId) ?? 0) + 1);
          return;
        }
        if (rewrite.frontMatterSkipped) {
          badFrontMatter.set(candidate.classId, (badFrontMatter.get(candidate.classId) ?? 0) + 1);
        }
        if (rewrite.count === 0) return;
        const location = documentLabel(candidate);
        tally.add(rewrite.count, rewrite.excerpts.map((excerpt) => ({ location, excerpt })));
      } catch (error) {
        if (error instanceof NotUtf8Error) {
          notUtf8.set(candidate.classId, (notUtf8.get(candidate.classId) ?? 0) + 1);
          return;
        }
        tally.note(`${documentLabel(candidate)} could not be read (${errorText(error)}).`);
        log.warn('Could not read a document for the search-and-replace preview', {
          mountPointId: candidate.store.id,
          relativePath: candidate.relativePath,
          error: errorText(error),
        });
      }
    });

    return ids.map((id) => {
      const tally = tallies.get(id)!;
      if (notUtf8.get(id)) tally.note(NOT_UTF8_NOTE(notUtf8.get(id)!));
      if (unparseable.get(id)) tally.note(UNPARSEABLE_NOTE(unparseable.get(id)!));
      if (badFrontMatter.get(id)) tally.note(FRONT_MATTER_NOTE(badFrontMatter.get(id)!));
      for (const note of listing.notes) tally.note(note);
      return tally.done();
    });
  },

  async apply(run: ReplaceRun, wanted, report: ProgressReporter): Promise<TargetOutcome[]> {
    const ids = wantedIds(wanted);
    const tallies = new Map(ids.map((id) => [id, new OutcomeTally(id)]));
    const unparseable = new Map<StoreDocumentTargetId, number>();
    const badFrontMatter = new Map<StoreDocumentTargetId, number>();
    const notUtf8 = new Map<StoreDocumentTargetId, number>();
    const listing = await listCandidates(wanted);

    // A database store's text came with its listing, so only the documents
    // that hold the term need the trip through the core. A folder store's
    // files are read as they are reached.
    const toVisit: Candidate[] = [];
    await forEachRow(listing.candidates, (candidate) => {
      if (candidate.preloaded !== undefined) {
        const rewrite = rewriteDocumentText(candidate.relativePath, candidate.preloaded, run.matcher);
        if (rewrite.ok && rewrite.count === 0 && !rewrite.frontMatterSkipped) return;
      }
      toVisit.push(candidate);
    });
    // The loop below reads each document afresh, so the listing's copies of
    // every store's text are let go here rather than held to the end (#442).
    for (const candidate of listing.candidates) candidate.preloaded = undefined;

    const done = await forEachRow(untilStopped(toVisit, run.stopRequested), async (candidate, i) => {
      const tally = tallies.get(candidate.classId);
      if (tally) {
        try {
          // Always the store's current text and mtime: the write is refused
          // if the document changed between this read and the write.
          const current = await readThroughCore(candidate);
          if (current) {
            const rewrite = rewriteDocumentText(candidate.relativePath, current.content, run.matcher);
            if (!rewrite.ok) {
              unparseable.set(candidate.classId, (unparseable.get(candidate.classId) ?? 0) + 1);
            } else {
              if (rewrite.frontMatterSkipped) {
                badFrontMatter.set(candidate.classId, (badFrontMatter.get(candidate.classId) ?? 0) + 1);
              }
              if (rewrite.count > 0) {
                await writeDocument(current.resolved, rewrite.text, current.mtime);
                // The write re-chunks the document and queues its embedding,
                // unless its policy forbids embedding (frontmatter
                // `embed: false`, or anything under Disguises/), which is only
                // counted when it will happen (#442).
                const embeds = policyFor(
                  candidate.relativePath,
                  detectNativeText(candidate.relativePath),
                  rewrite.text,
                ).embed;
                tally.changed(rewrite.count, { queued: embeds && candidate.classId !== 'disguises' ? 1 : 0 });
                log.debug('Replaced text in a store document', {
                  mountPointId: candidate.store.id,
                  relativePath: candidate.relativePath,
                  occurrences: rewrite.count,
                });
              }
            }
          }
        } catch (error) {
          if (error instanceof NotUtf8Error) {
            notUtf8.set(candidate.classId, (notUtf8.get(candidate.classId) ?? 0) + 1);
          } else {
            const reason = error instanceof DocumentConflictError
              ? 'it changed while the replace was running and was left as it is'
              : errorText(error);
            tally.fail(`${documentLabel(candidate)}: ${reason}`);
            log.warn('Could not replace text in a store document', {
              mountPointId: candidate.store.id,
              relativePath: candidate.relativePath,
              error: errorText(error),
            });
          }
        }
      }
      report(ids[0], i + 1, toVisit.length);
    });
    if (done < toVisit.length) log.debug('Stopped before the next document', { done, documents: toVisit.length });

    return ids.map((id) => {
      const tally = tallies.get(id)!;
      if (notUtf8.get(id)) tally.note(NOT_UTF8_NOTE(notUtf8.get(id)!));
      if (unparseable.get(id)) tally.note(UNPARSEABLE_NOTE(unparseable.get(id)!));
      if (badFrontMatter.get(id)) tally.note(FRONT_MATTER_NOTE(badFrontMatter.get(id)!));
      for (const note of listing.notes) tally.note(note);
      return tally.done();
    });
  },
};
