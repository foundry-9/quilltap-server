/**
 * Text file tool handlers: doc_read_file, doc_write_file, doc_str_replace,
 * doc_insert_text, doc_grep, and doc_list_files.
 *
 * Extracted from doc-edit-handler.ts as part of the doc-edit handler split.
 *
 * @module tools/handlers/doc-edit/text-handlers
 */

import path from 'path';
import fs from 'fs/promises';
import { projectRosterAdmits } from '@/lib/projects/roster-access';
import {
  resolveDocEditPath,
  getAccessibleMountPoints,
  resolveMountPointRef,
  isTextFile,
  findUniqueMatch,
  findAllMatches,
  parseQtapUri,
  type DocEditScope,
  type ResolvedPath,
} from '@/lib/doc-edit';
import { postLibrarianWriteAnnouncement, contentHiddenFromCharacters } from '@/lib/services/librarian-notifications/writer';
import {
  detectMimeFromExtension,
  isJsonFamily,
  isJsonlMime,
  parseContent,
  serializeContent,
  validateJson,
  type JsonlLineResult,
} from '@/lib/doc-edit/mime-registry';

import type { DocReadFileInput, DocReadFileOutput } from '../../doc-read-file-tool';
import type { DocWriteFileInput, DocWriteFileOutput } from '../../doc-write-file-tool';
import type { DocStrReplaceInput, DocStrReplaceOutput } from '../../doc-str-replace-tool';
import type { DocInsertTextInput, DocInsertTextOutput } from '../../doc-insert-text-tool';
import type { DocGrepInput, DocGrepOutput, DocGrepMatch } from '../../doc-grep-tool';
import type { DocListFilesInput, DocListFilesOutput, DocFileInfo } from '../../doc-list-files-tool';
import { isAutomaticImagePath, isOsCruftName } from '@/lib/files/folder-utils';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories } from '@/lib/repositories/factory';
import { findStoreByRef } from '@/lib/mount-index/store-ref';
import { projectStoreRefusal, resolveProjectStore } from '@/lib/mount-index/reach';
import { listDatabaseFiles, listDatabaseBlobTexts } from '@/lib/mount-index/database-store';
import { createDocument, pathTaken, pictureWithoutText, readDocument, readDocumentForEdit, statDocument, takenByOtherSpelling, uploadedFileAt, writeDocument, type DocumentRead } from '@/lib/documents/core';
import { BINARY_CONTENT_FILE_TYPES, detectNativeText, svgFitsAsTextDocument } from '@/lib/mount-index/path-utils';
import { diskPathOf, indexedEntryPathAt, indexedPlaceOf, openFolder, type IndexedPlace } from '@/lib/mount-index/indexed-place';
import { foldDiskPath } from '@/lib/mount-index/same-disk-file';
import { foldStorePath, isInsideStoreFolder, sameStorePath } from '@/lib/mount-index/store-path-fold';
import { noteFileText, type GivenFile } from '@/lib/mount-index/closed-file-text';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { compilePathGlob } from '@/lib/doc-edit/path-glob';
// Imported from the module, not the barrel: the canonical-path rule is the
// resolver's own, and the handler tests that mock the barrel must still get it.
import { canonicaliseDocEditPath, isCharacterCaller, isHiddenFromCharacterCaller, PathResolutionError } from '@/lib/doc-edit/path-resolver';
import { resolveInside, isPathOutsideBaseError } from '@/lib/paths/resolve-inside';
import { compileSafeRegex } from '@/lib/utils/safe-regex';
import { resolveGroupMountPointIdsForCharacter } from '@/lib/mount-index/tiered-mount-pool';
import {
  logger,
  type DocEditToolContext,
  applyQtapUriToInput,
  collectPeerCharacterIdsForReads,
  actingCharacterIsOpaqueToVaults,
  ownVaultEntryFilter,
  buildReadResolutionContext,
  buildWriteResolutionContext,
  buildDocStoreUriResolver,
  resolveActorOrigin,
  resolveGeneralStoreMount,
  type OfficialProjectMount,
  uriForResolvedPath,
  assertCharacterMayRead,
  assertCharacterMayWrite,
  assertCharacterMayCreateAt,
  resolvePathToCreate,
  managedFieldNoteFor,
  characterReadRuleFor,
  type CharacterReadRule,
  publishedMountPoint,
  answerFileNotFound,
  assertSomethingAt,
  isNothingThere,
  readOrNotFound,
  noteTextShown,
} from './shared';
import { mayBeToldOfEither, UnreadPlaces, type DiskLook, type MayBeTold } from './unread-places';
import { truncateText } from '@/lib/utils/truncate-text';
import { insertAtEdge } from '@/lib/doc-edit/markdown-parser';
import { getErrorMessage } from '@/lib/error-utils';
import { isUnreadableError } from '@/lib/database/repository-errors';
import { toolFailureText } from '@/lib/tool-failure';
import { toolHint } from '../../tool-hint';
import { glyphHiddenUnifiedDiff, hideGlyphSvg, restoreHiddenGlyphSvg } from '@/lib/doc-edit/glyph-redaction';

/**
 * Get the line number for a character offset in content.
 */
function getLineNumber(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === '\n') line++;
  }
  return line;
}

// --- uploads a folder-backed store keeps in the database ---

/** The folders along a store path, outermost first, the path itself left out. */
function foldersAlong(relativePath: string): string[] {
  const names = relativePath.split('/').slice(0, -1);
  return names.map((_, i) => names.slice(0, i + 1).join('/'));
}

/**
 * What is left of a store path after the file or folder `at` that it is, or is in,
 * by the rule of the store's index: `''` for that file itself. Null when it is
 * neither. `at` is canonical, and `''` is the whole store.
 */
function pathWithin(relativePath: string, at: string): string | null {
  if (at === '') return relativePath;
  if (sameStorePath(relativePath, at)) return '';
  return isInsideStoreFolder(relativePath, at) ? relativePath.slice(at.length + 1) : null;
}

/** Whether following a path met symbolic links that go round in a circle. */
function isLinkLoop(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ELOOP';
}

/** The refusal for a path or folder, named with its store, that is such a link. */
function linkLoopRefusal(at: string, storeName: string | undefined, notDone: 'searched' | 'listed'): PathResolutionError {
  return new PathResolutionError(
    `"${at}" in ${storeName ? `the document store "${storeName}"` : 'the files'} is a symbolic link that goes round in a circle; nothing was ${notDone}.`,
    'NOT_FOUND',
  );
}

/** Why an upload cannot be shown: the disk did not say whether a file of its path hides it. */
interface UploadTrouble {
  reason: 'file-unreadable' | 'links-in-a-circle';
  error: unknown;
  /** Whether the disk said where the path leads, so that it is known not to be a place to hide. */
  placeKnown: boolean;
}

/** An upload the store keeps in the database, and where its path leads on disk; null for one in trouble. */
type HeldUploadEntry =
  | { link: DocMountFileLinkWithContent; place: IndexedPlace; trouble?: undefined }
  | { link: DocMountFileLinkWithContent; place: null; trouble: UploadTrouble };

/** Whether the disk says that nothing is at a path. It throws when it cannot say. */
async function isAbsentOnDisk(absolutePath: string): Promise<boolean> {
  try {
    await fs.stat(absolutePath);
    return false;
  } catch (error) {
    if (isNothingThere(error)) return true;
    throw error;
  }
}

/**
 * The uploads a folder-backed store keeps in the database that this caller may
 * know of (#1140). Nothing on disk shows them, so a walk of the store's folder
 * is followed by a look here. One whose path has a file on disk is left out: a
 * read opens that file, and the walk has already dealt with it. `isLeftOut` is
 * the walk's own rule for what to hide; it is asked about the upload's path, the
 * place that path leads to through a linked folder, and every folder above them.
 *
 * One whose place on disk could not be followed or looked at comes back with its
 * `trouble`: the caller says that it was not read, if it is among what was asked for.
 */
async function heldUploadsFor(
  store: { id: string; mountType: OfficialProjectMount['mountType']; basePath: string },
  isLeftOut: (relativePath: string, kind: 'file' | 'folder') => boolean,
): Promise<HeldUploadEntry[]> {
  if (store.mountType === 'database') return [];
  const links = (await getRepositories().docMountFileLinks.findByMountPointId(store.id))
    .filter((link) => link.source === 'database' && BINARY_CONTENT_FILE_TYPES.includes(link.fileType));
  if (links.length === 0) return [];

  const isHidden = (relativePath: string): boolean =>
    isLeftOut(relativePath, 'file') || foldersAlong(relativePath).some((folder) => isLeftOut(folder, 'folder'));

  const uploads: HeldUploadEntry[] = [];
  // The caller has the store from a list of those that may be read.
  const folder = { ...openFolder(store.basePath), id: store.id, mountType: store.mountType };
  for (const link of links) {
    if (isHidden(link.relativePath)) continue;
    try {
      const place = await indexedPlaceOf(folder, link.relativePath);
      const entryPath = await indexedEntryPathAt(folder, link.relativePath);
      if (isHidden(place.relativePath) || isHidden(entryPath)) continue;
      if (await isAbsentOnDisk(place.absolutePath)) uploads.push({ link, place });
    } catch (error) {
      // A folder on disk now leads out of the store there: a read is refused too.
      if (isPathOutsideBaseError(error)) {
        logger.debug('Left out an upload whose path leads out of its store', { mountPointId: store.id, relativePath: link.relativePath });
        continue;
      }
      // One such path must not cost the answer every other file in it.
      const loop = isLinkLoop(error);
      let placeKnown = loop;
      if (!loop) {
        try {
          // The look above may have missed a link that this one finds.
          if (isHidden(await diskPathOf(folder, link.relativePath, { strict: true }))) continue;
          placeKnown = true;
        } catch (unknownPlace) {
          logger.debug('The disk does not say where the path of an upload leads', {
            mountPointId: store.id, relativePath: link.relativePath, error: getErrorMessage(unknownPlace),
          });
        }
      }
      uploads.push({ link, place: null, trouble: { reason: loop ? 'links-in-a-circle' : 'file-unreadable', error, placeKnown } });
    }
  }
  logger.debug('Found the uploads a folder-backed store keeps in the database', {
    mountPointId: store.id, held: links.length, shown: uploads.length,
  });
  return uploads;
}

/**
 * An upload's own bytes as text, as `doc_read_file` answers them, for one with no
 * extracted text on record: an `.svg` never has any. Null when it has no text of
 * its own. Throws when it cannot be read.
 */
async function ownTextOfUpload(mountPointId: string, relativePath: string): Promise<string | null> {
  if (!detectNativeText(relativePath)) return null;
  // The caller has already left out what it may not read.
  const resolved = await resolveDocEditPath('document_store', relativePath, { mountPoint: mountPointId, operatorOverride: true });
  const read = await readDocument(resolved);
  logger.debug('doc_grep: read an upload by its own bytes', { mountPointId, relativePath, source: read.source });
  return read.source === 'blob-bytes' ? read.content : null;
}

// --- doc_read_file ---

/**
 * Whether a path without a text extension is an upload whose extracted text can
 * be asked for: any in a database-backed store, and in a folder-backed one an
 * upload kept in the database. A file on disk is not, and is not opened to find
 * out.
 */
async function mayHaveExtractedText(resolved: ResolvedPath): Promise<boolean> {
  if (!resolved.mountPointId) return false;
  if (resolved.mountType === 'database') return true;
  if ((await statDocument(resolved)) !== null) return false;
  return (await uploadedFileAt(resolved)) !== null;
}

/**
 * The answer for a file read by its derived text (`source: 'blob-text'`): a
 * PDF's or a Word file's extracted text, or the record or description of an
 * `.svg` kept as a picture. Labeled, so it is not taken for the file's own
 * content; `pictureText` says which of the two a picture's text is, when known.
 */
function derivedTextResult(
  input: { path?: string; offset?: number; limit?: number },
  uri: string,
  blob: DocumentRead,
  pictureText = 'record or description',
): { success: true; result: DocReadFileOutput; formattedText: string } {
  const filePath = input.path as string;
  const lines = blob.content.split('\n');
  const totalLines = lines.length;

  let outputLines = lines;
  let truncated = false;
  if (input.offset || input.limit) {
    const startLine = (input.offset || 1) - 1;
    const endLine = input.limit ? startLine + input.limit : lines.length;
    outputLines = lines.slice(startLine, endLine);
    truncated = endLine < lines.length;
  }

  const lineStart = input.offset || 1;
  const numberedLines = outputLines
    .map((line, i) => `[L${lineStart + i}] ${line}`)
    .join('\n');
  const storedMimeType = blob.storedMimeType ?? 'application/octet-stream';
  // A text name with derived text is an SVG kept as a picture (#1006).
  const keptAsPicture = isTextFile(filePath);
  const header = keptAsPicture
    ? `File: ${filePath} (kept as a picture, ${storedMimeType}, ${blob.size} original bytes). The ${totalLines} lines below are the picture's ${pictureText}, not its SVG code. This file cannot be edited as text.`
    : `File: ${filePath} (extracted text from ${storedMimeType}, ${totalLines} lines, ${blob.size} original bytes)`;
  logger.debug('doc_read_file answered with derived text', { path: filePath, storedMimeType, keptAsPicture });
  const truncMsg = truncated
    ? `\n[Truncated — showing lines ${lineStart}-${lineStart + outputLines.length - 1} of ${totalLines}]`
    : '';

  return {
    success: true,
    result: {
      content: outputLines.join('\n'),
      mimeType: storedMimeType,
      path: filePath,
      uri,
      mtime: blob.mtime,
      totalLines,
      truncated,
      derivedFromBlob: true,
    },
    formattedText: `${header}${truncMsg}\n\n${numberedLines}`,
  };
}

export async function handleReadFile(
  rawInput: DocReadFileInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocReadFileOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;
  const readContext = await buildReadResolutionContext(input, context);
  const resolved = await resolveDocEditPath(scope, input.path, readContext);
  // character_read:false → not-found for characters (operator unaffected).
  await assertCharacterMayRead(resolved, context);
  const uri = await uriForResolvedPath(resolved);

  // An uploaded non-text file (pdf/docx/arbitrary binary) may still be
  // readable if the blob has an extractedText representation.
  // Return that derived text with derivedFromBlob=true so callers know the
  // original bytes aren't what they're seeing.
  if (!isTextFile(resolved.relativePath)) {
    if (await mayHaveExtractedText(resolved)) {
      const blob = await readDocument(resolved).catch((error: NodeJS.ErrnoException) => {
        if (isNothingThere(error)) return null;
        throw error;
      });
      if (blob?.source === 'blob-text') {
        await noteTextShown(resolved, 'doc_read_file');
        return derivedTextResult(input, uri, blob);
      }
    }
    await assertSomethingAt(resolved);
    return { success: false, error: `File is not a supported text format: ${input.path}` };
  }

  // A path with no document may hold an upload — every chat upload is a
  // blob, .md and .txt included; the core reads it as the editor does (bug
  // 260, #134).
  let read: DocumentRead;
  try {
    read = await readDocument(resolved);
  } catch (error) {
    if (!isNothingThere(error)) throw error;
    // "Nothing to read" is not "nothing there": an .svg kept as a picture may
    // have only a typed caption, or no text at all (#1096).
    const picture = await pictureWithoutText(resolved);
    if (!picture) return answerFileNotFound(resolved);
    const { description, ...facts } = picture;
    if (description !== null) {
      await noteTextShown(resolved, 'doc_read_file');
      return derivedTextResult(input, uri, { ...facts, content: description, source: 'blob-text' }, 'description');
    }
    logger.info('doc_read_file: the file is kept as a picture and has no text to read', { path: input.path, scope });
    return {
      success: false,
      error:
        `${input.path} exists, but it is kept as a picture (${picture.storedMimeType}, ${picture.size} bytes) ` +
        `and has no text to read: no SVG code, record or description can be shown for it. It cannot be edited as text.`,
    };
  }
  await noteTextShown(resolved, 'doc_read_file', ...(read.source === 'blob-text' ? [] : [read.content]));
  // An .svg kept as a picture has no readable code, only its record.
  if (read.source === 'blob-text') return derivedTextResult(input, uri, read);
  const { mtime, size } = read;
  // An item file's glyph SVG never reaches a model (line for line, so the
  // line numbers below are the file's own).
  const rawContent = hideGlyphSvg(resolved.relativePath, read.content);
  const mime = detectMimeFromExtension(resolved.relativePath);

  let content: string | unknown = rawContent;
  let parsed = false;
  let parseError: { message: string; line?: number } | undefined;
  let formattedText: string;

  // For JSON/JSONL, parse the content
  if (isJsonFamily(mime)) {
    const parseResult = parseContent(rawContent, mime!);
    if (parseResult.ok) {
      content = parseResult.value;
      parsed = true;

      if (isJsonlMime(mime)) {
        const lines = parseResult.value as JsonlLineResult[];
        parsed = lines.some(l => !l.error);

        // Format JSONL for display
        const lines_formatted = lines.map(
          (l) => `[L${l.line}] ${l.error ? `PARSE ERROR: ${l.error}` : JSON.stringify(l.value)}`
        );
        formattedText = `File: ${input.path} (JSONL, ${lines.length} entries)\n\n${lines_formatted.join('\n')}`;
      } else {
        // Format JSON for display
        const formatted = JSON.stringify(content, null, 2);
        formattedText = `File: ${input.path} (JSON)\n\n${formatted}`;
      }
    } else {
      content = rawContent;
      parsed = false;
      parseError = { message: parseResult.error, line: parseResult.line };
      formattedText = `File: ${input.path} — Parse Error: ${parseResult.error}`;
    }
  } else {
    // Non-JSON: format with line numbers as before
    const lines = rawContent.split('\n');
    const totalLines = lines.length;

    let outputLines = lines;
    let truncated = false;

    if (input.offset || input.limit) {
      const startLine = (input.offset || 1) - 1;
      const endLine = input.limit ? startLine + input.limit : lines.length;
      outputLines = lines.slice(startLine, endLine);
      truncated = endLine < lines.length;
    }

    content = outputLines.join('\n');
    const lineStart = input.offset || 1;
    const numberedLines = outputLines.map((line, i) => `[L${lineStart + i}] ${line}`).join('\n');
    const header = `File: ${input.path} (${totalLines} lines, ${size} bytes)`;
    const truncMsg = truncated ? `\n[Truncated — showing lines ${lineStart}-${lineStart + outputLines.length - 1} of ${totalLines}]` : '';
    formattedText = `${header}${truncMsg}\n\n${numberedLines}`;
  }

  const lines = rawContent.split('\n');
  const result: DocReadFileOutput = {
    content,
    rawContent: isJsonFamily(mime) ? rawContent : undefined,
    parsed: isJsonFamily(mime) ? parsed : undefined,
    parseError: isJsonFamily(mime) ? parseError : undefined,
    mimeType: mime || undefined,
    path: input.path,
    uri,
    mtime,
    totalLines: lines.length,
    truncated: false,
  };

  return {
    success: true,
    result,
    formattedText: formattedText + (await managedFieldNoteFor(resolved, context, 'read')),
  };
}

// --- doc_write_file ---

/**
 * The doc_write_file shrink guard's thresholds (#655): an overwrite is refused
 * when it loses more than this share of the old bytes AND more than this many
 * lines. Both must hold, so a short file may be rewritten freely and a long
 * file may lose many lines as long as most of it survives.
 */
const SHRINK_GUARD_MAX_BYTE_LOSS_RATIO = 0.5;
const SHRINK_GUARD_MAX_LINE_LOSS = 20;

/** Lines in a text, not counting the empty piece after a final newline. */
function countLines(text: string): number {
  if (text.length === 0) return 0;
  const pieces = text.split(/\r?\n/).length;
  return /\r?\n$/.test(text) ? pieces - 1 : pieces;
}

/** Compares an existing file's text with the text about to replace it. */
function measureShrink(oldText: string, newText: string) {
  const oldBytes = Buffer.byteLength(oldText, 'utf8');
  const newBytes = Buffer.byteLength(newText, 'utf8');
  const oldLines = countLines(oldText);
  const newLines = countLines(newText);
  const refused =
    oldBytes - newBytes > oldBytes * SHRINK_GUARD_MAX_BYTE_LOSS_RATIO &&
    oldLines - newLines > SHRINK_GUARD_MAX_LINE_LOSS;
  return { refused, oldBytes, newBytes, oldLines, newLines };
}

export async function handleWriteFile(
  rawInput: DocWriteFileInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocWriteFileOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;
  const resolved = await resolvePathToCreate(scope, input.path, await buildWriteResolutionContext(input, context));
  if (!isTextFile(resolved.relativePath)) {
    return { success: false, error: `File is not a supported text format: ${input.path}` };
  }

  const mime = detectMimeFromExtension(resolved.relativePath);
  let contentToWrite: string;

  // Handle JSON/JSONL inputs
  if (isJsonFamily(mime)) {
    if (typeof input.content === 'string') {
      // String input: validate it as JSON
      const validation = validateJson(input.content, mime!);
      if (!validation.ok) {
        const errorMsg = isJsonlMime(mime)
          ? `Invalid JSONL: ${validation.error}`
          : `Invalid JSON: ${validation.error}`;
        logger.info('JSON validation failed on write', { path: input.path, error: validation.error });
        return { success: false, error: errorMsg };
      }
      contentToWrite = input.content;
    } else {
      // Native value input: serialize it
      const serialization = serializeContent(input.content, mime!, { pretty: true });
      if (!serialization.ok) {
        const errorMsg = `Cannot serialize content: ${serialization.error}`;
        logger.info('JSON serialization failed on write', { path: input.path, error: serialization.error });
        return { success: false, error: errorMsg };
      }
      contentToWrite = serialization.value;
    }
  } else {
    // Non-JSON: content must be string
    if (typeof input.content !== 'string') {
      return { success: false, error: `Non-JSON files require string content; got ${typeof input.content}` };
    }
    contentToWrite = input.content;
  }

  // character_write:false (or character_read:false) → blocked for characters.
  // After the content is checked: a call that could write nothing anywhere must
  // not tell what is at the path.
  await assertCharacterMayCreateAt(resolved, context);

  // Capture the pre-image before writing so the Librarian announcement can
  // show a diff (existing file) or report the new contents (creation).
  // Best-effort — an unreadable/absent pre-image means this is a creation.
  let existing: DocumentRead | null = null;
  try {
    existing = await readDocument(resolved);
  } catch {
    existing = null;
  }

  // An .svg kept as a picture reads as its record, not its code (#1006). Only
  // new SVG code may replace it: anything else is most likely that record,
  // written back over the picture. A picture with no record or automatic
  // description fails that read, and is no more a free path than one with.
  const unreadPicture = existing === null ? await pictureWithoutText(resolved) : null;
  const replacesPicture = existing?.source === 'blob-text' || unreadPicture !== null;
  if (replacesPicture && !svgFitsAsTextDocument(Buffer.from(contentToWrite, 'utf-8'))) {
    logger.info('doc_write_file refused to write text that is not SVG code over a picture', {
      path: input.path,
      scope,
      storedMimeType: existing?.storedMimeType,
    });
    return {
      success: false,
      error:
        `Refused: ${input.path} is kept as a picture` +
        (unreadPicture ? '' : ', and the text read from it is its record or description, not the file itself') +
        `. Nothing was written. Only complete SVG code of up to 1 MB can replace it.`,
    };
  }
  // The record is not the picture's old text: it is neither measured against
  // the new code nor shown as deleted, and the store keeps it.
  const previousContent = replacesPicture ? '' : existing?.content ?? null;
  // A glyph SVG the character was shown as a placeholder is written back as it was.
  contentToWrite = restoreHiddenGlyphSvg(resolved.relativePath, contentToWrite, previousContent);

  // #655: a whole-file overwrite that drops most of an existing file is far
  // more often a model retyping a long text and stopping partway than a
  // deliberate rewrite. Refuse it unless the call says the shrink is meant.
  if (typeof previousContent === 'string') {
    const shrink = measureShrink(previousContent, contentToWrite);
    if (shrink.refused && input.allow_shrink === true) {
      logger.debug('doc_write_file shrinking an existing file with allow_shrink', {
        path: input.path,
        scope,
        oldLines: shrink.oldLines,
        newLines: shrink.newLines,
      });
    } else if (shrink.refused) {
      logger.info('doc_write_file refused an overwrite that would truncate an existing file', {
        path: input.path,
        scope,
        oldBytes: shrink.oldBytes,
        newBytes: shrink.newBytes,
        oldLines: shrink.oldLines,
        newLines: shrink.newLines,
      });
      return {
        success: false,
        error:
          `Refused: ${input.path} already exists with ${shrink.oldLines} lines (${shrink.oldBytes} bytes), ` +
          `and this write would replace it with ${shrink.newLines} lines (${shrink.newBytes} bytes), ` +
          `deleting most of the file. Nothing was written. doc_write_file replaces the whole file, so ` +
          `anything left out of \`content\` is lost.` +
          toolHint(context.offer, 'doc_str_replace', ' To change part of the file, use doc_str_replace.') +
          toolHint(context.offer, 'doc_insert_text', ' To add to the file, use doc_insert_text.') +
          ` If you really mean to replace the file with this much shorter text, call ` +
          `doc_write_file again with allow_shrink: true.`,
      };
    }
  }

  // The core writes, then re-indexes whenever the path lands in a store.
  // An overwrite always carries a modification time: the model's, from its own
  // earlier read, or the one read above. Without it a write only buffered here
  // replaced whatever was saved before the parent applied it (#1005). A
  // whole-file replacement is never merged into a changed document;
  // `mergeBase: null` has the refusal told instead.
  // Where nothing was found there is no time to carry, nor any earlier file for
  // the model's own to describe: the write is a create, and lands only if the
  // path is still free (#1090). The new file is announced below even when it is
  // empty, so a create the parent refuses later is told then too (#1111).
  const ownRead = existing ?? unreadPicture;
  const expectedMtime = input.expected_mtime ?? ownRead?.mtime;
  const replacesFile = ownRead !== null
    || (input.expected_mtime !== undefined && await pathTaken(resolved));
  logger.debug('doc_write_file writing', {
    path: input.path,
    scope,
    replacesFile,
    precondition: !replacesFile ? 'create-only' : input.expected_mtime !== undefined ? 'model' : 'own-read',
  });
  let mtime: number;
  if (replacesFile) {
    ({ mtime } = await writeDocument(resolved, contentToWrite, expectedMtime, { mergeBase: null }));
  } else {
    const made = await createDocument(resolved, contentToWrite, { announced: true });
    if (!made.created) {
      logger.info('doc_write_file refused to create a file where one now exists', { path: input.path, scope });
      return {
        success: false,
        error: (await takenByOtherSpelling(resolved)) ??
          `Refused: ${input.path} did not exist when this call began, but something is there now. ` +
          `Nothing was written, and what is there was not changed.` +
          toolHint(context.offer, 'doc_read_file', ' Read it with doc_read_file before deciding whether to change it.') +
          ` To keep both, write to a different path.`,
      };
    }
    mtime = made.mtime;
  }

  const writtenUri = await uriForResolvedPath(resolved);
  // The Librarian's note shows the new text, or what changed in the old one.
  await noteTextShown(resolved, 'doc_write_file', contentToWrite, ...(previousContent === null ? [] : [previousContent]));

  const announceScope = scope as 'project' | 'document_store' | 'general';
  const displayTitle = path.basename(input.path);
  const origin = await resolveActorOrigin(context);
  // Derived from the content just written — a character_read:false document
  // (including a brand-new one) must not be announced to characters.
  const hiddenFromCharacters = contentHiddenFromCharacters(contentToWrite, resolved.relativePath, resolved.diskRelativePath, resolved.entryRelativePath);
  if (previousContent === null) {
    await postLibrarianWriteAnnouncement({
      chatId: context.chatId,
      displayTitle,
      uri: writtenUri,
      scope: announceScope,
      mountPoint: publishedMountPoint(resolved, input.mount_point),
      origin,
      change: { kind: 'created', body: contentToWrite },
      hiddenFromCharacters,
    });
  } else {
    await postLibrarianWriteAnnouncement({
      chatId: context.chatId,
      displayTitle,
      uri: writtenUri,
      scope: announceScope,
      mountPoint: publishedMountPoint(resolved, input.mount_point),
      origin,
      change: { kind: 'edited', diff: glyphHiddenUnifiedDiff(resolved.relativePath, previousContent, contentToWrite, displayTitle) },
      hiddenFromCharacters,
    });
  }

  const result: DocWriteFileOutput = {
    success: true,
    path: input.path,
    uri: writtenUri,
    mtime,
  };

  return {
    success: true,
    result,
    formattedText: `File written: ${input.path} (${contentToWrite.length} bytes, mtime: ${mtime})` + (await managedFieldNoteFor(resolved, context, 'write')),
  };
}

// --- doc_str_replace ---

export async function handleStrReplace(
  rawInput: DocStrReplaceInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocStrReplaceOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }

  // An empty needle fits the schema and matches nothing, which the matcher
  // would report as "text not found": the model would take its text for stale,
  // read again and repeat the same call. Say what is wrong instead (bug 108).
  if (input.find.length === 0) {
    return {
      success: false,
      error: `The \`find\` argument was empty. doc_str_replace needs \`find\` (the exact existing text) and \`replace\` (what to put in its place); nothing in ${input.path} was changed. This is a problem with the call, not with the file — re-issue it with both arguments.`,
    };
  }

  const scope = (input.scope || 'document_store') as DocEditScope;
  const resolved = await resolveDocEditPath(scope, input.path, await buildWriteResolutionContext(input, context));
  if (!isTextFile(resolved.relativePath)) {
    return { success: false, error: `File is not a supported text format: ${input.path}` };
  }
  await assertCharacterMayWrite(resolved, context);

  const { content, mtime: readMtime } = await readOrNotFound(resolved, readDocumentForEdit(resolved));

  const matchResult = findUniqueMatch(content, input.find, {
    caseSensitive: input.case_sensitive !== false,
    normalizeDiacritics: input.normalize_diacritics !== false,
    // Curly quotes, dashes and ellipses in the file — written there by a model
    // in the first place — are matched by their ASCII spellings on a total
    // miss, never in preference to an exact hit (bug 109).
    foldTypography: true,
  });

  if (!matchResult.found) {
    if (matchResult.count === 0) {
      return {
        success: false,
        error: `Text not found in file. The exact text to find was not present in ${input.path}. Make sure you are using the exact text from your most recent read of this file.`,
        formattedText: `Error: Text not found in ${input.path}. No matches for the find text. Re-read the file and use the exact text.`,
      };
    }
    const nearly = matchResult.tier === 'typographic'
      ? ' (no passage matches your find text exactly; these differ from it only in punctuation — curly quotes, dashes or an ellipsis)'
      : '';
    return {
      success: false,
      error: `Multiple matches (${matchResult.count}) found in file${nearly}. Include more surrounding context in the find text to make it unique.`,
      formattedText: `Error: ${matchResult.count} matches found in ${input.path}${nearly}. Include more surrounding context to make the match unique.`,
    };
  }

  if (matchResult.tier === 'typographic') {
    logger.debug('str_replace matched only after folding typographic variants', {
      path: input.path,
      index: matchResult.index,
      length: matchResult.length,
    });
  }

  // Perform the replacement. The replacement text is spliced over the ORIGINAL
  // span, so a typographic-tier match rewrites the file's punctuation in that
  // span to whatever the caller supplied — which is what str_replace means:
  // the caller dictates the new bytes of the passage it named.
  // A glyph placeholder in the replacement is written as the glyph it stood for.
  const newContent = restoreHiddenGlyphSvg(
    resolved.relativePath,
    content.substring(0, matchResult.index) +
      input.replace +
      content.substring(matchResult.index + matchResult.length),
    content,
  );

  const { mtime } = await writeDocument(resolved, newContent, readMtime, { mergeBase: content });
  await noteTextShown(resolved, 'doc_str_replace', content, newContent);

  const lineNumber = getLineNumber(content, matchResult.index);

  const editedUri = await uriForResolvedPath(resolved);
  const displayTitle = path.basename(input.path);
  await postLibrarianWriteAnnouncement({
    chatId: context.chatId,
    displayTitle,
    uri: editedUri,
    scope: scope as 'project' | 'document_store' | 'general',
    mountPoint: publishedMountPoint(resolved, input.mount_point),
    origin: await resolveActorOrigin(context),
    change: { kind: 'edited', diff: glyphHiddenUnifiedDiff(resolved.relativePath, content, newContent, displayTitle) },
    hiddenFromCharacters: contentHiddenFromCharacters(newContent, resolved.relativePath, resolved.diskRelativePath, resolved.entryRelativePath),
  });

  const result: DocStrReplaceOutput = {
    success: true,
    path: input.path,
    uri: editedUri,
    mtime,
    line_number: lineNumber,
  };

  const typographyNote = matchResult.tier === 'typographic'
    ? ' Your find text matched only once punctuation was set aside: the file spells some of it with curly quotes, a dash character or an ellipsis where you used the plain ASCII form. The passage now reads exactly as you wrote it.'
    : '';

  return {
    success: true,
    result,
    formattedText: `Replaced text at line ${lineNumber} in ${input.path} (mtime: ${mtime}).${typographyNote} Note: your previous read of this file is now stale — re-read before making further edits.` + (await managedFieldNoteFor(resolved, context, 'write')),
  };
}

// --- doc_insert_text ---

export async function handleInsertText(
  rawInput: DocInsertTextInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocInsertTextOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }

  const scope = (input.scope || 'document_store') as DocEditScope;
  const resolved = await resolveDocEditPath(scope, input.path, await buildWriteResolutionContext(input, context));
  if (!isTextFile(resolved.relativePath)) {
    return { success: false, error: `File is not a supported text format: ${input.path}` };
  }
  await assertCharacterMayWrite(resolved, context);

  const { content, mtime: readMtime } = await readOrNotFound(resolved, readDocumentForEdit(resolved));

  let insertOffset: number;
  let inserted: string;
  let description: string;

  if (input.position.at) {
    const edge = input.position.at;
    const hasFrontmatter = detectNativeText(resolved.relativePath) === 'markdown';
    const added = insertAtEdge(content, input.content, edge, { hasFrontmatter });
    insertOffset = added.offset;
    inserted = added.content;
    description = added.belowFrontmatter ? 'start of file, below its front matter' : `${edge} of file`;
    logger.debug('doc_insert_text at an edge of the file', {
      path: resolved.relativePath, edge, belowFrontmatter: added.belowFrontmatter,
    });
  } else {
    // Anchor-based positioning
    const anchor = input.position.before || input.position.after;
    if (!anchor) {
      return { success: false, error: 'Position must specify before, after, or at' };
    }

    const matchResult = findUniqueMatch(content, anchor, {
      caseSensitive: true,
      normalizeDiacritics: input.normalize_diacritics !== false,
      // As for doc_str_replace: an anchor whose only difference from the file
      // is a curly quote or a dash still names the passage the caller meant.
      foldTypography: true,
    });

    if (!matchResult.found) {
      if (matchResult.count === 0) {
        return {
          success: false,
          error: `Anchor text not found in file. Make sure you are using exact text from your most recent read.`,
        };
      }
      return {
        success: false,
        error: `Multiple matches (${matchResult.count}) for anchor text. Include more context to make it unique.`,
      };
    }

    if (input.position.before) {
      insertOffset = matchResult.index;
      description = `before "${truncateText(anchor, 40, { ellipsis: '...' })}"`;
    } else {
      insertOffset = matchResult.index + matchResult.length;
      description = `after "${truncateText(anchor, 40, { ellipsis: '...' })}"`;
    }
    // Put exactly there: an anchor may be in the middle of a line.
    inserted = content.substring(0, insertOffset) + input.content + content.substring(insertOffset);
  }

  // A glyph placeholder in the inserted text is written as the glyph it stood for.
  const newContent = restoreHiddenGlyphSvg(
    resolved.relativePath,
    inserted,
    content,
  );

  const { mtime } = await writeDocument(resolved, newContent, readMtime, { mergeBase: content });
  await noteTextShown(resolved, 'doc_insert_text', content, newContent);

  const lineNumber = getLineNumber(newContent, insertOffset);

  const editedUri = await uriForResolvedPath(resolved);
  const displayTitle = path.basename(input.path);
  await postLibrarianWriteAnnouncement({
    chatId: context.chatId,
    displayTitle,
    uri: editedUri,
    scope: scope as 'project' | 'document_store' | 'general',
    mountPoint: publishedMountPoint(resolved, input.mount_point),
    origin: await resolveActorOrigin(context),
    change: { kind: 'edited', diff: glyphHiddenUnifiedDiff(resolved.relativePath, content, newContent, displayTitle) },
    hiddenFromCharacters: contentHiddenFromCharacters(newContent, resolved.relativePath, resolved.diskRelativePath, resolved.entryRelativePath),
  });

  const result: DocInsertTextOutput = {
    success: true,
    path: input.path,
    uri: editedUri,
    mtime,
    line_number: lineNumber,
  };

  return {
    success: true,
    result,
    formattedText: `Inserted text at ${description} (line ${lineNumber}) in ${input.path} (mtime: ${mtime}). Note: your previous read of this file is now stale.` + (await managedFieldNoteFor(resolved, context, 'write')),
  };
}

// --- doc_grep ---

export function handleGrep(
  rawInput: DocGrepInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocGrepOutput; error?: string; formattedText?: string }> {
  return withStrictRepositoryFailures(() => grepDocuments(rawInput, context));
}

async function grepDocuments(
  rawInput: DocGrepInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocGrepOutput; error?: string; formattedText?: string }> {
  // A pre-built mount pool (Scenario Builder) stands in for the project: a
  // General-only scene has no project and must still be able to grep. The
  // operator surface (Brahma Console, the builders) reaches every store.
  if (!context.projectId && !context.mountPool && context.operatorOverride !== true) {
    return { success: false, error: 'Grep requires a project context' };
  }
  const input = applyQtapUriToInput(rawInput);
  // The path is a doc-tool path like any other, and a listing's folder: canonical
  // before a store is asked, an absolute path or a `..` segment refused. The store
  // root (`''`) limits nothing.
  const searchedPath = input.path ? canonicaliseDocEditPath(input.path, { allowRoot: true, scope: 'search' }) : '';
  if (searchedPath) logger.debug('doc_grep: limiting the search to a path', { typed: input.path, path: searchedPath });
  const uriResolver = await buildDocStoreUriResolver();

  const maxResults = Math.min(input.max_results || 100, 500);
  const contextLines = input.context_lines || 0;
  const matches: DocGrepMatch[] = [];
  /** The files a match was found in, which the answer quotes. */
  const quoted: GivenFile[] = [];
  /** The store being searched; undefined in the legacy project directory. */
  let searchedStoreId: string | undefined;
  const unread = new UnreadPlaces('doc_grep', 'searched');

  // Build search pattern
  let searchPattern: RegExp;
  try {
    if (input.is_regex) {
      const compiled = compileSafeRegex(input.query, input.case_sensitive ? 'g' : 'gi');
      if (!compiled.ok) {
        return { success: false, error: `Invalid regex pattern: ${compiled.reason}` };
      }
      searchPattern = compiled.regexp;
    } else {
      // Escape regex special chars for literal matching
      const escaped = input.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      searchPattern = new RegExp(escaped, input.case_sensitive ? 'g' : 'gi');
    }
  } catch (err) {
    return { success: false, error: `Invalid regex pattern: ${toolFailureText(err, 'doc_grep')}` };
  }

  // Helper to search a single file on disk
  const searchFile = async (
    absolutePath: string,
    displayPath: string,
    look: DiskLook,
    mayBeTold: boolean,
    mountPointName?: string,
    makeUri?: (relPath: string) => string,
    storePath: string = displayPath,
  ): Promise<void> => {
    if (matches.length >= maxResults) return;
    if (!isTextFile(absolutePath)) return;
    let text: string;
    try {
      text = await fs.readFile(absolutePath, 'utf-8');
    } catch (error) {
      look.note(storePath, 'file-unreadable', error, mayBeTold);
      return;
    }
    searchContent(text, displayPath, mountPointName, makeUri, storePath);
  };

  // The path to search as the disk has it, which is where the search starts. A walk
  // does not enter a linked folder: what is in one is found where it really is,
  // so a path through one is followed there first. Null when it leaves the store,
  // its links go round in a circle or the disk does not say where it leads.
  const searchedPlaceOnDisk = async (
    baseDir: string, look: DiskLook, mayBeTold: MayBeTold, mountPointName?: string,
  ): Promise<string | null> => {
    if (!searchedPath) return '';
    try {
      const onDisk = await diskPathOf(openFolder(baseDir), searchedPath);
      logger.debug('doc_grep: limiting the search to a path on disk', { mountPoint: mountPointName, path: searchedPath, onDisk });
      return onDisk;
    } catch (error) {
      const reason = isLinkLoop(error) ? 'link-loop' : isPathOutsideBaseError(error) ? error.reason : null;
      const told = mayBeToldOfEither(mayBeTold, searchedPath);
      if (reason === null) {
        look.note(searchedPath, 'folder-unreadable', error, told);
        return null;
      }
      logger.warn('doc_grep: a path to search leads nowhere in its store', {
        mountPoint: mountPointName, path: searchedPath, reason,
      });
      // Named with its store, the path is a mistake worth saying; otherwise the
      // other stores may still have it.
      if (!input.mount_point) {
        if (reason === 'link-loop') look.note(searchedPath, 'links-in-a-circle', error, told);
        return null;
      }
      if (reason === 'link-loop') throw linkLoopRefusal(searchedPath, mountPointName, 'searched');
      throw new PathResolutionError(
        `The path "${searchedPath}" is not inside the document store "${mountPointName}"; nothing was searched.`,
        'TRAVERSAL_ATTEMPT'
      );
    }
  };

  // Search the files of a directory: all of them, those in the folder searched, or
  // the one file it names. The search starts at that place and compares no names, as
  // it is for the disk to say what a path leads to. `isBlocked` drops files hidden
  // from characters by character_read:false (keyed by mount-relative path), those the
  // store does not index included. What cannot be read is noted in `look`, and the
  // walk goes on; `mayBeTold` is whether the caller may know of such a place. Answers
  // the place searched, or null when the path leads to none in the store.
  const walkAndSearch = async (
    baseDir: string,
    displayPrefix: string,
    look: DiskLook,
    mayBeTold: MayBeTold,
    mountPointName?: string,
    makeUri?: (relPath: string) => string,
    isBlocked?: (relativePath: string) => Promise<boolean>
  ): Promise<string | null> => {
    const searchedOnDisk = await searchedPlaceOnDisk(baseDir, look, mayBeTold, mountPointName);
    if (searchedOnDisk === null) return null;
    const searchFileAt = async (fullPath: string): Promise<void> => {
      const relativePath = path.relative(baseDir, fullPath);
      if (isBlocked && await isBlocked(relativePath)) return;
      const displayPath = displayPrefix ? `${displayPrefix}/${relativePath}` : relativePath;
      await searchFile(fullPath, displayPath, look, mayBeTold(relativePath, 'file'), mountPointName, makeUri, relativePath);
    };
    const walkRecursive = async (dir: string): Promise<void> => {
      if (matches.length >= maxResults) return;

      const at = path.relative(baseDir, dir);
      for (const entry of await look.entriesOf(fs.readdir(dir, { withFileTypes: true }), at, mayBeTold(at, 'folder'))) {
        if (matches.length >= maxResults) return;

        const fullPath = path.join(dir, entry.name);

        if (entry.isDirectory()) {
          // Skip hidden directories, except one the path itself names or is in
          if (entry.name.startsWith('.')) continue;
          await walkRecursive(fullPath);
        } else if (entry.isFile()) {
          await searchFileAt(fullPath);
        }
      }
    };

    if (searchedOnDisk === '') {
      await walkRecursive(baseDir);
      return searchedOnDisk;
    }
    const start = path.join(baseDir, searchedOnDisk);
    const found = await look.startOf((rel) => fs.lstat(path.join(baseDir, rel)), searchedOnDisk, mayBeTold);
    if (found === null) return searchedOnDisk;
    if (found.isFile()) await searchFileAt(start);
    else await walkRecursive(start);
    return searchedOnDisk;
  };

  // Helper to search a text: a document or an upload the database keeps, or what
  // `searchFile` read.
  const searchContent = (
    rawContent: string,
    displayPath: string,
    mountPointName?: string,
    makeUri?: (relPath: string) => string,
    storePath: string = displayPath,
  ): void => {
    if (matches.length >= maxResults) return;
    // An item file's glyph SVG is never searched or shown (line for line).
    const content = hideGlyphSvg(storePath, rawContent);
    const found = matches.length;
    if (input.normalize_diacritics !== false && !input.is_regex) {
      const normalizedMatches = findAllMatches(content, input.query, {
        caseSensitive: input.case_sensitive ?? false,
        normalizeDiacritics: true,
        // A literal search is a search for the words, not for the file's
        // punctuation: `Veyra-5's` finds `Veyra-5’s` (bug 109). The regex
        // path is deliberately left alone — there the caller is spelling the
        // pattern themselves.
        foldTypography: true,
      });
      const lines = content.split('\n');
      for (const match of normalizedMatches) {
        if (matches.length >= maxResults) break;
        const lineNum = getLineNumber(content, match.index);
        const lineIdx = lineNum - 1;
        const grepMatch: DocGrepMatch = {
          path: displayPath,
          mount_point: mountPointName,
          uri: makeUri?.(displayPath),
          line_number: lineNum,
          match: lines[lineIdx] || '',
        };
        if (contextLines > 0) {
          grepMatch.context_before = lines.slice(Math.max(0, lineIdx - contextLines), lineIdx);
          grepMatch.context_after = lines.slice(lineIdx + 1, lineIdx + 1 + contextLines);
        }
        matches.push(grepMatch);
      }
    } else {
      const lines = content.split('\n');
      for (let i = 0; i < lines.length && matches.length < maxResults; i++) {
        if (searchPattern.test(lines[i])) {
          searchPattern.lastIndex = 0;
          const grepMatch: DocGrepMatch = {
            path: displayPath,
            mount_point: mountPointName,
            uri: makeUri?.(displayPath),
            line_number: i + 1,
            match: lines[i],
          };
          if (contextLines > 0) {
            grepMatch.context_before = lines.slice(Math.max(0, i - contextLines), i);
            grepMatch.context_after = lines.slice(i + 1, i + 1 + contextLines);
          }
          matches.push(grepMatch);
        }
        searchPattern.lastIndex = 0;
      }
    }
    if (matches.length > found) quoted.push({ mountPointId: searchedStoreId, relativePath: storePath, text: content });
  };

  // Search document store mount points. Translate the reserved self-token to
  // the acting character's own vault ID so `mount_point: "self"` filters to it,
  // mirroring the path resolver; any other value passes through unchanged.
  {
    const mountPointFilter = input.mount_point
      ? await resolveMountPointRef(input.mount_point, context.characterId)
      : undefined;
    const peerCharacterIds = await collectPeerCharacterIdsForReads(context);
    // Enumeration honours the same covenant resolution does: an opaque
    // character must not SEE the vaults or core files she would then be
    // refused (bug 153). Derived from the one helper the context builders use.
    const guardOwnVault = await actingCharacterIsOpaqueToVaults(context);
    const unreadStores: string[] = [];
    const mountPoints = await getAccessibleMountPoints({
      projectId: context.projectId,
      characterId: context.characterId,
      extraCharacterIds: guardOwnVault ? undefined : peerCharacterIds,
      guardOwnVault,
      mountPool: context.mountPool,
      operatorOverride: context.operatorOverride,
    }, unreadStores);

    // The one store the filter means, if any (`matchStoreRef`: its name, its
    // id, or a name it used to carry). A filter that names none lists nothing.
    const filteredStore = mountPointFilter ? findStoreByRef(mountPointFilter, mountPoints) : null;
    // One that could not be read may be the store the filter means, unless that was found.
    if (!filteredStore) unread.storesNotRead(unreadStores);
    for (const mp of mountPoints) {
      if (mountPointFilter && mp.id !== filteredStore?.id) {
        continue;
      }
      // Hide character_read:false documents from characters (operator
      // unaffected), and the core of an opaque character's own vault.
      const { isClosed, isClosedOnDisk } = await characterReadRuleFor(mp.id, context);
      const isOwnVaultCore = ownVaultEntryFilter(mp);
      const isBlocked = (rel: string) => isClosed(rel) || isOwnVaultCore(rel, 'file');
      const makeUri = (relPath: string) => uriResolver.uriForMount(mp.name, mp.id, relPath);
      searchedStoreId = mp.id;
      if (mp.mountType === 'database') {
        const repos = getRepositories();
        const documents = await repos.docMountDocuments.findByMountPointId(mp.id);
        const isSearched = (rel: string) => pathWithin(rel, searchedPath) !== null;
        for (const doc of documents) {
          if (matches.length >= maxResults) break;
          if (!isSearched(doc.relativePath)) continue;
          if (isBlocked(doc.relativePath)) continue;
          searchContent(doc.content, doc.relativePath, mp.name, makeUri);
        }
        // Uploads are blobs, not documents; search their extracted text too
        // (bug 260). A path is searched once even if both somehow exist.
        const documentPaths = new Set(documents.map(d => foldStorePath(d.relativePath)));
        const blobTexts = await listDatabaseBlobTexts(mp.id);
        for (const blob of blobTexts) {
          if (matches.length >= maxResults) break;
          if (documentPaths.has(foldStorePath(blob.relativePath))) continue;
          if (!isSearched(blob.relativePath)) continue;
          if (isBlocked(blob.relativePath)) continue;
          searchContent(blob.content, blob.relativePath, mp.name, makeUri);
        }
        continue;
      }
      const look = await unread.lookAtStore(mp, filteredStore !== null);
      if (look === null) continue;
      // By its row and the rules alone: a file that cannot be looked at cannot be asked.
      const mayBeTold: MayBeTold = (rel, kind) =>
        !isHiddenFromCharacterCaller(rel, context) && !isOwnVaultCore(rel, kind) && !(kind === 'file' && isClosed(rel));
      const searchedOnDisk = await walkAndSearch(mp.basePath, '', look, mayBeTold, mp.name, makeUri,
        async (rel) => isBlocked(rel) || isClosedOnDisk(rel));
      if (!(await look.wasThere()) || searchedOnDisk === null || matches.length >= maxResults) continue;
      // Then the uploads the store keeps in the database, which no walk meets.
      const uploads = (await heldUploadsFor(mp, (rel, kind) =>
        isHiddenFromCharacterCaller(rel, context) || (kind === 'file' ? isBlocked(rel) : isOwnVaultCore(rel, kind))
      )).filter(({ link, place }) => {
        const within = pathWithin(link.relativePath, searchedOnDisk) ?? (place && pathWithin(place.relativePath, searchedOnDisk));
        // The walk enters no hidden folder below the place it starts at.
        return within !== null && !foldersAlong(within).some((dir) => path.posix.basename(dir).startsWith('.'));
      });
      if (uploads.length === 0) continue;
      const texts = new Map((await listDatabaseBlobTexts(mp.id)).map((blob) => [blob.relativePath, blob.content]));
      for (const { link, trouble } of uploads) {
        if (matches.length >= maxResults) break;
        if (trouble) {
          look.note(link.relativePath, trouble.reason, trouble.error, trouble.placeKnown || !isCharacterCaller(context));
          continue;
        }
        let text: string | null;
        try {
          text = texts.get(link.relativePath) ?? await ownTextOfUpload(mp.id, link.relativePath);
        } catch (error) {
          look.note(link.relativePath, 'file-unreadable', error, true);
          continue;
        }
        if (text !== null) searchContent(text, link.relativePath, mp.name, makeUri);
      }
    }
  }

  // Search project files
  //
  // The document-store iteration above already covers the project's official
  // mount (it's linked via project_doc_mount_links and surfaces through
  // getAccessibleMountPoints). Falling through to walk the legacy on-disk
  // directory would either duplicate matches or, post-migration, search a
  // stale snapshot. We only walk the legacy fs for projects that haven't
  // been migrated to a database-backed official store yet.
  if (!input.mount_point && context.projectId) {
    // Only a project that names no official store has a legacy directory to
    // search; one whose store is missing has nothing here (#425).
    let hasLegacyDirectory = false;
    try {
      hasLegacyDirectory =
        (await projectRosterAdmits(context.projectId, context.characterId)) &&
        (await resolveProjectStore(context.projectId, { for: 'read', context: 'doc_grep' })).status === 'unset';
    } catch (error) {
      // The other stores have been searched; the answer says what is missing.
      if (!isUnreadableError(error)) throw error;
      unread.projectStoreNotRead();
      logger.warn('doc_grep: the project\'s store could not be looked up; answering with the others', {
        projectId: context.projectId, error: getErrorMessage(error),
      });
    }
    if (hasLegacyDirectory) {
      logger.debug('doc_grep: searching the legacy project directory (the project names no official store)', {
        projectId: context.projectId,
      });
      const { getFilesDir } = await import('@/lib/paths');
      const projectDir = path.join(getFilesDir(), context.projectId);
      searchedStoreId = undefined;
      await walkAndSearch(projectDir, '[project]', unread.lookAtProjectFiles(), (rel) => !isHiddenFromCharacterCaller(rel, context));
    }
  }

  // `Disguises/` is never named to a character: its files are closed by their
  // link flags already, and this drops anything a walk found there too.
  const visibleMatches = matches.filter((m) => !isHiddenFromCharacterCaller(m.path, context));
  if (visibleMatches.length !== matches.length) {
    logger.debug('doc_grep: left Disguises/ matches out for a character', { dropped: matches.length - visibleMatches.length });
    matches.splice(0, matches.length, ...visibleMatches);
  }
  await noteFileText(quoted.filter((file) => !isHiddenFromCharacterCaller(file.relativePath, context)), 'doc_grep');

  const unreadPlaces = unread.result();
  const result: DocGrepOutput = {
    matches,
    total_matches: matches.length,
    ...(unreadPlaces ? { unread: unreadPlaces } : {}),
  };

  // Format for LLM
  const unreadNote = unread.note();
  if (matches.length === 0) {
    return {
      success: true,
      result,
      formattedText: `No matches found for "${input.query}"${unreadPlaces ? ' in what could be read.' : ''}${unreadNote}`,
    };
  }

  const formatted = matches.map(m => {
    const prefix = m.mount_point ? `[${m.mount_point}] ` : '';
    let text = `${prefix}${m.path}:${m.line_number}: ${m.match}`;
    if (m.context_before?.length) {
      text = m.context_before.map(l => `  ${l}`).join('\n') + '\n' + text;
    }
    if (m.context_after?.length) {
      text = text + '\n' + m.context_after.map(l => `  ${l}`).join('\n');
    }
    return text;
  }).join('\n\n');

  return {
    success: true,
    result,
    formattedText: `Found ${matches.length} matches for "${input.query}":\n\n${formatted}${unreadNote}`,
  };
}

// --- doc_list_files ---

export function handleListFiles(
  rawInput: DocListFilesInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocListFilesOutput; error?: string; formattedText?: string }> {
  return withStrictRepositoryFailures(() => listFiles(rawInput, context));
}

async function listFiles(
  rawInput: DocListFilesInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocListFilesOutput; error?: string; formattedText?: string }> {
  // See doc_grep: a pre-built mount pool, or the operator surface, stands in
  // for the project.
  if (!context.projectId && !context.mountPool && context.operatorOverride !== true) {
    return { success: false, error: 'List files requires a project context' };
  }

  // A qtap:// URI may address a store root (qtap://self/) or a folder
  // (qtap://self/Knowledge). Project its parts onto scope/mount_point/folder.
  let input = rawInput;
  if (rawInput.uri) {
    const parts = parseQtapUri(rawInput.uri);
    input = {
      ...rawInput,
      uri: undefined,
      scope: parts.scope,
      mount_point: parts.mountPoint ?? rawInput.mount_point,
      folder: parts.path !== '' ? parts.path : rawInput.folder,
    };
  }

  // The folder is a doc-tool path like any other: canonical before any branch
  // below matches it against the index, the core guard or a directory, with
  // an absolute path or a `..` segment refused (a PathResolutionError, which
  // the dispatcher reports). The store root (`''`) is no folder at all.
  let folder: string | undefined;
  if (input.folder !== undefined && input.folder !== null) {
    folder = canonicaliseDocEditPath(input.folder, { allowRoot: true, scope: 'listing' }) || undefined;
    logger.debug('doc_list_files: listing a folder', { typed: input.folder, folder: folder ?? '' });
  }
  const uriResolver = await buildDocStoreUriResolver();

  const files: DocFileInfo[] = [];
  const unread = new UnreadPlaces('doc_list_files', 'listed');
  const recursive = input.recursive !== false;

  // `pattern` is a real glob over the store-relative path (bug 261): a bare
  // `*.md` or `CHANGELOG.md` matches a file name in any folder, and `**/`
  // spans folders, the root included.
  const matchesPattern = input.pattern ? compilePathGlob(input.pattern) : null;

  /** Whether the answer has a place for this path: OS clutter never, automatic images when they are asked for. */
  const isWanted = (relativePath: string): boolean =>
    !isOsCruftName(path.posix.basename(relativePath)) && (!!input.includeAutomaticImages || !isAutomaticImagePath(relativePath));

  /** The folder as the disk spells it, where `onDisk` is that folder and not one a link leads to. */
  const folderSpelledBy = (onDisk: string): string =>
    folder && foldDiskPath(onDisk) !== foldDiskPath(folder) ? folder : onDisk;

  // Walk directory and collect file info. `readRule` drops files hidden from
  // characters by character_read:false (keyed by mount-relative path). Answers
  // false when the folder asked for is a link that goes round in a circle, or
  // the disk does not say where it leads, so this place has nothing to list and
  // the others still do. What cannot be read is noted in `look`.
  const collectFiles = async (
    baseDir: string,
    look: DiskLook,
    scope: DocFileInfo['scope'],
    mountPointName?: string,
    makeUri?: (relPath: string) => string,
    readRule?: CharacterReadRule,
    isHiddenEntry?: (relativePath: string, kind: 'file' | 'folder') => boolean
  ): Promise<boolean> => {
    const mayBeTold: MayBeTold = (rel, kind) =>
      !isHiddenFromCharacterCaller(rel, context) && !isHiddenEntry?.(rel, kind) && !(kind === 'file' && readRule?.isClosed(rel));
    // The walk starts at the base or at the folder inside it — placed there by
    // the containment rule, symlinks resolved, never by joining the two.
    let startDir = baseDir;
    // Where the walk really is: the rules that hide a file go by its own path,
    // and the folder named may be a link, or run through one.
    let startOnDisk = '';
    if (folder) {
      try {
        startDir = await resolveInside(baseDir, folder, { realpath: true });
        startOnDisk = await diskPathOf(openFolder(baseDir), folder);
        // Listed under the disk's own spelling, as a database store lists its own.
        if (folderSpelledBy(startOnDisk) === startOnDisk) startDir = path.join(baseDir, startOnDisk);
      } catch (error) {
        if (isLinkLoop(error)) {
          logger.warn('doc_list_files: a folder to list is a link that goes round in a circle', {
            scope, mountPoint: mountPointName, folder,
          });
          if (input.mount_point) throw linkLoopRefusal(folder, mountPointName, 'listed');
        }
        if (!isPathOutsideBaseError(error)) {
          look.note(folder, isLinkLoop(error) ? 'links-in-a-circle' : 'folder-unreadable', error, mayBeToldOfEither(mayBeTold, folder));
          return false;
        }
        logger.warn('doc_list_files: refused a folder outside its base directory', {
          scope,
          mountPoint: mountPointName,
          folder,
          reason: error.reason,
        });
        throw new PathResolutionError(
          `The folder "${folder}" is not inside ${mountPointName ? `the document store "${mountPointName}"` : `the ${scope} files`}; nothing was listed.`,
          'TRAVERSAL_ATTEMPT'
        );
      }
    }

    const isLeftOut = async (fullPath: string, kind: 'file' | 'folder'): Promise<boolean> => {
      const onDisk = path.join(startOnDisk, path.relative(startDir, fullPath));
      for (const p of new Set([path.relative(baseDir, fullPath), onDisk])) {
        if (isHiddenFromCharacterCaller(p, context) || isHiddenEntry?.(p, kind)) return true;
        if (kind === 'file' && await readRule?.isClosedOnDisk(p)) return true;
      }
      return false;
    };

    const walkRecursive = async (dir: string, mayBeTold: boolean): Promise<void> => {
      for (const entry of await look.entriesOf(fs.readdir(dir, { withFileTypes: true }), path.relative(baseDir, dir), mayBeTold)) {
        const fullPath = path.join(dir, entry.name);
        const relativePath = path.relative(baseDir, fullPath);

        if (entry.isDirectory()) {
          if (entry.name.startsWith('.')) continue; // Skip hidden dirs
          if (await isLeftOut(fullPath, 'folder')) continue;
          // Add folder entry
          files.push({
            path: relativePath,
            mount_point: mountPointName,
            uri: makeUri?.(relativePath),
            scope,
            size: 0,
            modified: 0,
            kind: 'folder',
          });
          if (recursive) await walkRecursive(fullPath, true);
        } else if (entry.isFile()) {
          if (matchesPattern && !matchesPattern(relativePath)) continue;
          if (await isLeftOut(fullPath, 'file')) continue;

          try {
            const stat = await fs.stat(fullPath);
            files.push({
              path: relativePath,
              mount_point: mountPointName,
              uri: makeUri?.(relativePath),
              scope,
              size: stat.size,
              modified: stat.mtime.getTime(),
              kind: 'file',
            });
          } catch (error) {
            look.note(relativePath, 'file-unreadable', error, isWanted(relativePath));
          }
        }
      }
    };

    if (startOnDisk !== '' && await look.startOf((rel) => fs.lstat(path.join(baseDir, rel)), startOnDisk, mayBeTold) === null) return true;
    await walkRecursive(startDir, !(await isLeftOut(startDir, 'folder')));
    return true;
  };

  // The uploads a folder-backed store keeps in the database, listed after the
  // walk of its folder and by the walk's rules: the same folder, depth and
  // pattern, no hidden folders below the one listed. A folder that only such an
  // upload has is listed too, or nothing would lead to it; one on disk has been.
  const collectHeldUploads = async (
    store: Pick<OfficialProjectMount, 'id' | 'name' | 'mountType' | 'basePath'>,
    look: DiskLook,
    scope: DocFileInfo['scope'],
    makeUri: (relPath: string) => string,
    isBlocked?: (relativePath: string) => boolean,
    isHiddenEntry?: (relativePath: string, kind: 'file' | 'folder') => boolean
  ): Promise<void> => {
    const isLeftOut = (rel: string, kind: 'file' | 'folder'): boolean =>
      isHiddenFromCharacterCaller(rel, context) || (kind === 'file' && !!isBlocked?.(rel)) || !!isHiddenEntry?.(rel, kind);
    const uploads = await heldUploadsFor(store, isLeftOut);
    if (uploads.length === 0) return;

    // An upload is filed under its own path; the folder named may lead there
    // through a link. Null when it is not in the folder.
    const folderOnDisk = folder ? await diskPathOf({ ...openFolder(store.basePath), mountType: store.mountType }, folder) : '';
    const shownFolder = folderSpelledBy(folderOnDisk);
    const inFolder = (rel: string): { shownIn: string; below: string } | null => {
      if (!folder) return { shownIn: '', below: rel };
      const own = [shownFolder, folder].find((named) => isInsideStoreFolder(rel, named));
      if (own !== undefined) return { shownIn: rel.slice(0, own.length), below: rel.slice(own.length + 1) };
      const below = pathWithin(rel, folderOnDisk);
      return below ? { shownIn: shownFolder, below } : null;
    };

    const foldersSeen = new Set<string>();
    for (const { link, trouble } of uploads) {
      const at = inFolder(link.relativePath);
      if (at === null) continue;
      const { shownIn, below } = at;
      const shownAs = (rest: string): string => (shownIn ? `${shownIn}/${rest}` : rest);
      const foldersBelow = foldersAlong(below);
      if (foldersBelow.some((dir) => path.posix.basename(dir).startsWith('.'))) continue;
      const relativePath = shownAs(below);
      if (trouble) {
        if ((!recursive && foldersBelow.length > 0) || (matchesPattern && !matchesPattern(relativePath))) continue;
        const told = isWanted(relativePath) && (trouble.placeKnown || !isCharacterCaller(context));
        look.note(relativePath, trouble.reason, trouble.error, told);
        continue;
      }

      for (const [depth, dir] of foldersBelow.entries()) {
        if (!recursive && depth > 0) break;
        const folderPath = shownAs(dir);
        if (foldersSeen.has(foldStorePath(folderPath))) continue;
        foldersSeen.add(foldStorePath(folderPath));
        if (isLeftOut(folderPath, 'folder')) continue;
        const ownNames = link.relativePath.split('/');
        const ownPath = ownNames.slice(0, ownNames.length - foldersBelow.length + depth).join('/');
        try {
          // One on disk has been listed by the walk.
          if (!(await isAbsentOnDisk(await resolveInside(store.basePath, ownPath, { realpath: true })))) continue;
        } catch (error) {
          // The place of the upload itself was looked at, so this is its folder's own failure.
          look.note(folderPath, 'folder-unreadable', error, true);
          continue;
        }
        files.push({
          path: folderPath, mount_point: store.name, uri: makeUri(folderPath), scope, size: 0, modified: 0, kind: 'folder',
        });
      }

      if (!recursive && foldersBelow.length > 0) continue;
      if (matchesPattern && !matchesPattern(relativePath)) continue;
      files.push({
        path: relativePath,
        mount_point: store.name,
        uri: makeUri(relativePath),
        scope,
        size: link.fileSizeBytes,
        modified: new Date(link.lastModified).getTime(),
        kind: 'file',
      });
    }
  };

  const shouldIncludeDocStore = !input.scope || input.scope === 'document_store' || input.scope === 'group';
  const shouldIncludeProject = !input.scope || input.scope === 'project';

  // Resolve group mount IDs once so per-mount tagging is O(1). A pre-built
  // pool already carries the whole cast's group tier.
  const groupMountIds = new Set(
    context.mountPool
      ? context.mountPool.groupMountPointIds
      : (await resolveGroupMountPointIdsForCharacter(context.characterId)).mountPointIds
  );

  // List document store files. Translate the reserved self-token to the acting
  // character's own vault ID so `mount_point: "self"` filters to it, mirroring
  // the path resolver; any other value passes through unchanged.
  if (shouldIncludeDocStore) {
    const mountPointFilter = input.mount_point
      ? await resolveMountPointRef(input.mount_point, context.characterId)
      : undefined;
    const peerCharacterIds = await collectPeerCharacterIdsForReads(context);
    // See doc_grep: the listing must not advertise what resolution will refuse
    // (bug 153).
    const guardOwnVault = await actingCharacterIsOpaqueToVaults(context);
    const unreadStores: string[] = [];
    const mountPoints = await getAccessibleMountPoints({
      projectId: context.projectId,
      characterId: context.characterId,
      extraCharacterIds: guardOwnVault ? undefined : peerCharacterIds,
      guardOwnVault,
      mountPool: context.mountPool,
      operatorOverride: context.operatorOverride,
    }, unreadStores);
    // The one store the filter means, if any (`matchStoreRef`: its name, its
    // id, or a name it used to carry). A filter that names none lists nothing.
    const filteredStore = mountPointFilter ? findStoreByRef(mountPointFilter, mountPoints) : null;
    // One that could not be read may be the store the filter means, unless that was found.
    if (!filteredStore) unread.storesNotRead(unreadStores);
    for (const mp of mountPoints) {
      if (mountPointFilter && mp.id !== filteredStore?.id) {
        continue;
      }
      // When scope is 'group', skip any mount that is not a group store
      if (input.scope === 'group' && !groupMountIds.has(mp.id)) {
        continue;
      }
      const mpScope = groupMountIds.has(mp.id) ? 'group' : 'document_store';
      // Hide character_read:false documents from characters (operator unaffected).
      const readRule = await characterReadRuleFor(mp.id, context);
      const { isClosed } = readRule;
      // The core of an opaque character's own vault: root files, core folders
      // and their contents are left out of the listing entirely.
      const isOwnVaultCore = ownVaultEntryFilter(mp);
      if (mp.ownVaultGuarded && folder && isOwnVaultCore(folder, 'folder')) {
        logger.debug('doc_list_files: skipped a core folder of the own vault', {
          mountPointId: mp.id,
          folder,
        });
        continue;
      }
      const makeUri = (relPath: string) => uriResolver.uriForMount(mp.name, mp.id, relPath);
      if (mp.mountType === 'database') {
        // Bytes live in doc_mount_documents; list from the mirror doc_mount_files rows.
        const dbEntries = await listDatabaseFiles(mp.id, { folder, recursive });
        for (const entry of dbEntries) {
          if (matchesPattern && !matchesPattern(entry.relativePath)) continue;
          if (entry.kind !== 'folder' && isClosed(entry.relativePath)) continue;
          if (isOwnVaultCore(entry.relativePath, entry.kind === 'folder' ? 'folder' : 'file')) continue;
          files.push({
            path: entry.relativePath,
            mount_point: mp.name,
            uri: makeUri(entry.relativePath),
            scope: mpScope,
            size: entry.fileSizeBytes,
            modified: new Date(entry.lastModified).getTime(),
            kind: entry.kind as 'file' | 'folder' | undefined,
          });
        }
        continue;
      }
      const look = await unread.lookAtStore(mp, filteredStore !== null);
      if (look === null) continue;
      const listed = await collectFiles(mp.basePath, look, mpScope, mp.name, makeUri, readRule, isOwnVaultCore);
      if (!(await look.wasThere()) || !listed) continue;
      await collectHeldUploads(mp, look, mpScope, makeUri, isClosed, isOwnVaultCore);
    }
  }

  // List one store under the name of the scope that means it (`project` for
  // the project's official store, `general` for Quilltap General), with that
  // scope's URIs. Only when the caller asked for the scope: a listing of every
  // scope has already emitted the store in the document-store branch above.
  const listScopeStore = async (mount: OfficialProjectMount, scope: 'project' | 'general'): Promise<void> => {
    const makeScopeUri = (relPath: string) => uriResolver.uriForScope(scope, relPath);
    const readRule = await characterReadRuleFor(mount.id, context);
    const { isClosed } = readRule;
    logger.debug('doc_list_files: listing a store under its scope', { scope, mountPointId: mount.id, folder: folder ?? '' });
    if (mount.mountType === 'database') {
      const dbEntries = await listDatabaseFiles(mount.id, { folder, recursive });
      for (const entry of dbEntries) {
        if (matchesPattern && !matchesPattern(entry.relativePath)) continue;
        if (entry.kind !== 'folder' && isClosed(entry.relativePath)) continue;
        files.push({
          path: entry.relativePath,
          mount_point: mount.name,
          uri: makeScopeUri(entry.relativePath),
          scope,
          size: entry.fileSizeBytes,
          modified: new Date(entry.lastModified).getTime(),
          kind: entry.kind as 'file' | 'folder' | undefined,
        });
      }
    } else {
      const look = await unread.lookAtStore(mount, true);
      if (look === null) return;
      const listed = await collectFiles(mount.basePath, look, scope, mount.name, makeScopeUri, readRule);
      if (!(await look.wasThere()) || !listed) return;
      await collectHeldUploads(mount, look, scope, makeScopeUri, isClosed);
    }
  };

  // List project files
  //
  // Once a project has been migrated to a database-backed official store,
  // `scope: 'project'` is an alias for that mount (matches what Prospero
  // advertises and what resolveProjectPath dispatches to). To avoid reading
  // a stale on-disk directory from before the migration — or duplicating
  // entries the document-store branch already emitted — we route through
  // the official mount when one exists.
  // Roster-gated: a character off the project roster lists no project files.
  if (shouldIncludeProject && context.projectId) {
    let projectStore: Awaited<ReturnType<typeof resolveProjectStore>> | null = null;
    try {
      if (await projectRosterAdmits(context.projectId, context.characterId)) {
        projectStore = await resolveProjectStore(context.projectId, { for: 'read', context: 'doc_list_files' });
      }
    } catch (error) {
      // Asked for by its scope, it is the answer. Otherwise the other stores
      // have been listed, and one named by `mount_point` needs nothing of it.
      if (input.scope === 'project' || !isUnreadableError(error)) throw error;
      if (!input.mount_point) unread.projectStoreNotRead();
      logger.warn('doc_list_files: the project\'s store could not be looked up; listing the others', {
        projectId: context.projectId, mountPoint: input.mount_point, error: getErrorMessage(error),
      });
    }
    if (projectStore?.store) {
      if (input.scope === 'project') await listScopeStore(projectStore.store, 'project');
    } else if (projectStore && projectStoreRefusal(projectStore)) {
      // The project's store is missing or may not be read. Asked for by name, say so;
      // in an all-scopes listing the other stores are still listed.
      logger.warn('doc_list_files: the project official store cannot be used', {
        projectId: context.projectId,
        status: projectStore.status,
        mountPointId: projectStore.mountPointId,
      });
      if (input.scope === 'project') {
        throw new PathResolutionError(
          `${projectStoreRefusal(projectStore)}; nothing was listed.`,
          projectStore.status === 'out-of-sight' ? 'ACCESS_DENIED' : 'NOT_FOUND'
        );
      }
    } else if (projectStore?.status === 'unset') {
      // Only a project that names no official store has a legacy directory.
      logger.debug('doc_list_files: listing the legacy project directory (the project names no official store)', {
        projectId: context.projectId,
      });
      const { getFilesDir } = await import('@/lib/paths');
      const projectDir = path.join(getFilesDir(), context.projectId);
      await collectFiles(projectDir, unread.lookAtProjectFiles(), 'project', undefined, (relPath) =>
        uriResolver.uriForScope('project', relPath)
      );
    }
  }

  // List general files: `scope: 'general'` is the Quilltap General store
  // (#402), never the legacy `_general` directory on disk.
  if (input.scope === 'general') {
    const generalMount = await resolveGeneralStoreMount();
    if (generalMount) await listScopeStore(generalMount, 'general');
  }

  // Post-collection filter: always strip OS cruft; strip auto-images unless opted in.
  const filteredFiles = files.filter(entry => {
    // `Disguises/` is never named to a character, not even as a folder.
    if (isHiddenFromCharacterCaller(entry.path, context)) {
      return false;
    }
    return isWanted(entry.path);
  });

  const unreadNote = unread.note();
  const unreadPlaces = unread.result();
  const result: DocListFilesOutput = {
    files: filteredFiles,
    total: filteredFiles.length,
    ...(unreadPlaces ? { incomplete: true as const, unread: unreadPlaces } : {}),
  };

  // Format for LLM
  if (filteredFiles.length === 0) {
    return {
      success: true,
      result,
      formattedText: `No files found${unreadPlaces ? ' in what could be read' : ''}.${unreadNote}`,
    };
  }

  const formatted = filteredFiles.map(f => {
    const prefix = f.mount_point ? `[${f.mount_point}] ` : `[${f.scope}] `;
    if (f.kind === 'folder') {
      return `${prefix}[folder] ${f.path}`;
    }
    const sizeStr = f.size < 1024 ? `${f.size}B` : f.size < 1048576 ? `${(f.size / 1024).toFixed(1)}KB` : `${(f.size / 1048576).toFixed(1)}MB`;
    return `${prefix}${f.path}  (${sizeStr})`;
  }).join('\n');

  return {
    success: true,
    result,
    formattedText: `${filteredFiles.length} files:\n\n${formatted}${unreadNote}`,
  };
}
