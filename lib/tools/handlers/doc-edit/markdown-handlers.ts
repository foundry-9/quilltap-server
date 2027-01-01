/**
 * Markdown-specific doc-edit tool handlers: frontmatter and heading operations.
 *
 * Handles doc_read_frontmatter, doc_update_frontmatter, doc_read_heading, and
 * doc_update_heading.
 *
 * @module tools/handlers/doc-edit/markdown-handlers
 */

import path from 'path';
import { isDiagramFilePath } from '@/lib/markdown/diagrams';
import {
  resolveDocEditPath,
  isTextFile,
  readFrontmatter,
  isBrokenFrontmatter,
  describeBrokenFrontmatter,
  updateFrontmatterInContent,
  findHeadingSection,
  readHeadingContent,
  replaceHeadingContent,
  type DocEditScope,
} from '@/lib/doc-edit';
import { postLibrarianWriteAnnouncement, contentHiddenFromCharacters } from '@/lib/services/librarian-notifications/writer';
import { readDocument, readDocumentForEdit, writeDocument } from '@/lib/documents/core';

import type { DocReadFrontmatterInput, DocReadFrontmatterOutput } from '../../doc-read-frontmatter-tool';
import type { DocUpdateFrontmatterInput, DocUpdateFrontmatterOutput } from '../../doc-update-frontmatter-tool';
import type { DocReadHeadingInput, DocReadHeadingOutput } from '../../doc-read-heading-tool';
import type { DocUpdateHeadingInput, DocUpdateHeadingOutput } from '../../doc-update-heading-tool';

import {
  type DocEditToolContext,
  logger,
  applyQtapUriToInput,
  buildReadResolutionContext,
  buildWriteResolutionContext,
  resolveActorOrigin,
  uriForResolvedPath,
  assertCharacterMayRead,
  assertCharacterMayWrite,
  managedFieldNoteFor,
  publishedMountPoint,
  readOrNotFound,
  noteTextShown,
} from './shared';
import { toolFailureText } from '@/lib/tool-failure';
import { toolHint } from '../../tool-hint';
import { glyphHiddenUnifiedDiff, hideGlyphSvg, restoreHiddenGlyphSvg } from '@/lib/doc-edit/glyph-redaction';

/**
 * A diagram file (`.svg`, `.mmd`, `.dot`, …) is a text document but not
 * Markdown: it has no front matter and no headings, so these tools refuse it
 * and point at the text tools the caller has (#768).
 */
function diagramNotMarkdownError(filePath: string, { offer }: DocEditToolContext): string {
  return `${filePath} is a diagram file, not Markdown: it has no front matter or headings.` +
    toolHint(offer, 'doc_read_file', ' Read its source with doc_read_file.') +
    toolHint(offer, 'doc_str_replace', ' Change part of it with doc_str_replace.') +
    toolHint(offer, 'doc_insert_text', ' Add to it with doc_insert_text.');
}

// --- doc_read_frontmatter ---

export async function handleReadFrontmatter(
  rawInput: DocReadFrontmatterInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocReadFrontmatterOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;
  const resolved = await resolveDocEditPath(scope, input.path, await buildReadResolutionContext(input, context));
  if (!isTextFile(resolved.relativePath)) {
    return { success: false, error: `File is not a supported text format: ${input.path}` };
  }
  if (isDiagramFilePath(resolved.relativePath)) {
    return { success: false, error: diagramNotMarkdownError(input.path, context) };
  }
  await assertCharacterMayRead(resolved, context);

  const uri = await uriForResolvedPath(resolved);
  const { content } = await readOrNotFound(resolved, readDocument(resolved));
  await noteTextShown(resolved, 'doc_read_frontmatter', content);
  // An Atlas entry's glyph SVG never reaches a model.
  const read = readFrontmatter(hideGlyphSvg(resolved.relativePath, content));

  if (isBrokenFrontmatter(read)) {
    // Never "no frontmatter found": that invites an update, which is refused.
    const problem = describeBrokenFrontmatter(read);
    logger.debug('doc_read_frontmatter: the block cannot be read', { mountPointId: resolved.mountPointId, path: resolved.relativePath, problem });
    return {
      success: false,
      error: `${input.path} has front matter that cannot be read. ${problem}. Read the file itself to see it.`,
    };
  }

  if (read.kind === 'none') {
    return {
      success: true,
      result: { frontmatter: null, path: input.path, uri },
      formattedText: `No frontmatter found in ${input.path}`,
    };
  }

  // Filter to specific keys if requested
  let frontmatter = read.data;
  if (input.keys && input.keys.length > 0) {
    const filtered: Record<string, unknown> = {};
    for (const key of input.keys) {
      if (key in frontmatter) {
        filtered[key] = frontmatter[key];
      }
    }
    frontmatter = filtered;
  }

  const result: DocReadFrontmatterOutput = {
    frontmatter,
    path: input.path,
    uri,
  };

  return {
    success: true,
    result,
    formattedText: `Frontmatter from ${input.path}:\n\n${JSON.stringify(frontmatter, null, 2)}` + (await managedFieldNoteFor(resolved, context, 'read')),
  };
}

// --- doc_update_frontmatter ---

export async function handleUpdateFrontmatter(
  rawInput: DocUpdateFrontmatterInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocUpdateFrontmatterOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;
  const resolved = await resolveDocEditPath(scope, input.path, await buildWriteResolutionContext(input, context));
  if (!isTextFile(resolved.relativePath)) {
    return { success: false, error: `File is not a supported text format: ${input.path}` };
  }
  if (isDiagramFilePath(resolved.relativePath)) {
    return { success: false, error: diagramNotMarkdownError(input.path, context) };
  }
  await assertCharacterMayWrite(resolved, context);

  const { content, mtime: readMtime } = await readOrNotFound(resolved, readDocumentForEdit(resolved));

  // A glyph SVG the character was shown as a placeholder (doc_read_frontmatter)
  // and handed back is written as it was, not as the placeholder.
  const newContent = restoreHiddenGlyphSvg(
    resolved.relativePath,
    updateFrontmatterInContent(content, input.updates, input.replace_all ?? false),
    content,
  );

  const { mtime } = await writeDocument(resolved, newContent, readMtime, { mergeBase: content });
  await noteTextShown(resolved, 'doc_update_frontmatter', content, newContent);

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

  const result: DocUpdateFrontmatterOutput = {
    success: true,
    path: input.path,
    uri: editedUri,
    mtime,
  };

  const action = input.replace_all ? 'Replaced' : 'Updated';
  const keyCount = Object.keys(input.updates).length;

  return {
    success: true,
    result,
    formattedText: `${action} frontmatter in ${input.path} (${keyCount} keys, mtime: ${mtime})` + (await managedFieldNoteFor(resolved, context, 'write')),
  };
}

// --- doc_read_heading ---

export async function handleReadHeading(
  rawInput: DocReadHeadingInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocReadHeadingOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }
  // An explicit `heading`/`level` overrides a heading carried by the URI fragment.
  const headingArg = input.heading ?? input.uriHeading;
  const levelArg = input.level ?? input.uriLevel;
  if (typeof headingArg !== 'string') {
    return { success: false, error: 'A `heading` is required (pass it directly or as a qtap:// fragment, e.g. "...#Childhood").' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;
  const resolved = await resolveDocEditPath(scope, input.path, await buildReadResolutionContext(input, context));
  if (!isTextFile(resolved.relativePath)) {
    return { success: false, error: `File is not a supported text format: ${input.path}` };
  }
  if (isDiagramFilePath(resolved.relativePath)) {
    return { success: false, error: diagramNotMarkdownError(input.path, context) };
  }
  await assertCharacterMayRead(resolved, context);

  const uri = await uriForResolvedPath(resolved);
  const { content } = await readOrNotFound(resolved, readDocument(resolved));
  await noteTextShown(resolved, 'doc_read_heading', content);

  try {
    const heading = findHeadingSection(content, headingArg, levelArg);
    const sectionContent = readHeadingContent(content, heading);

    const result: DocReadHeadingOutput = {
      content: sectionContent,
      heading: heading.text,
      level: heading.level,
      path: input.path,
      uri,
    };

    return {
      success: true,
      result,
      formattedText: `Content under "${'#'.repeat(heading.level)} ${heading.text}" in ${input.path}:\n\n${sectionContent}` + (await managedFieldNoteFor(resolved, context, 'read')),
    };
  } catch (error) {
    return {
      success: false,
      error: toolFailureText(error, 'handleReadHeading'),
    };
  }
}

// --- doc_update_heading ---

export async function handleUpdateHeading(
  rawInput: DocUpdateHeadingInput,
  context: DocEditToolContext
): Promise<{ success: boolean; result?: DocUpdateHeadingOutput; error?: string; formattedText?: string }> {
  const input = applyQtapUriToInput(rawInput);
  if (typeof input.path !== 'string') {
    return { success: false, error: 'A `path` or a `uri` is required.' };
  }
  // An explicit `heading`/`level` overrides a heading carried by the URI fragment.
  const headingArg = input.heading ?? input.uriHeading;
  const levelArg = input.level ?? input.uriLevel;
  if (typeof headingArg !== 'string') {
    return { success: false, error: 'A `heading` is required (pass it directly or as a qtap:// fragment, e.g. "...#Childhood").' };
  }
  const scope = (input.scope || 'document_store') as DocEditScope;
  const resolved = await resolveDocEditPath(scope, input.path, await buildWriteResolutionContext(input, context));
  if (!isTextFile(resolved.relativePath)) {
    return { success: false, error: `File is not a supported text format: ${input.path}` };
  }
  if (isDiagramFilePath(resolved.relativePath)) {
    return { success: false, error: diagramNotMarkdownError(input.path, context) };
  }
  await assertCharacterMayWrite(resolved, context);

  const { content, mtime: readMtime } = await readOrNotFound(resolved, readDocumentForEdit(resolved));

  try {
    const heading = findHeadingSection(content, headingArg, levelArg);
    const newContent = replaceHeadingContent(
      content,
      heading,
      input.content,
      input.preserve_subheadings !== false
    );

    const { mtime } = await writeDocument(resolved, newContent, readMtime, { mergeBase: content });
    await noteTextShown(resolved, 'doc_update_heading', content, newContent);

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

    const result: DocUpdateHeadingOutput = {
      success: true,
      path: input.path,
      uri: editedUri,
      mtime,
    };

    return {
      success: true,
      result,
      formattedText: `Updated content under "${'#'.repeat(heading.level)} ${heading.text}" in ${input.path} (mtime: ${mtime}). Note: your previous read of this file is now stale.` + (await managedFieldNoteFor(resolved, context, 'write')),
    };
  } catch (error) {
    return {
      success: false,
      error: toolFailureText(error, 'handleUpdateHeading'),
    };
  }
}
