/**
 * Document Editing Tool Handler
 *
 * Consolidated dispatcher for all doc_* editing tools. Dispatches by tool
 * name to the appropriate operation. The individual operations live in the
 * `doc-edit/` directory, grouped by responsibility:
 *
 *   - shared.ts                   — context type, logging, cross-cutting helpers
 *   - text-handlers.ts            — read/write/str_replace/insert/grep/list
 *   - markdown-handlers.ts        — frontmatter + heading operations
 *   - file-management-handlers.ts — move/copy/delete files and folders
 *   - document-ui-handlers.ts     — open/close/focus document UI
 *   - blob-handlers.ts            — database-backed + universal blob layer
 *   - photo-handlers.ts           — keep_image / list_images / show_image
 *
 * Scriptorium Phase 3.3
 *
 * @module tools/handlers/doc-edit-handler
 */

import type { z } from 'zod';

import { PathResolutionError } from '@/lib/doc-edit';
import { FileOpError, storeShutForCharacter } from '@/lib/mount-index/file-op-error';
import { DatabaseStoreError } from '@/lib/mount-index/database-store-error';

import { logger, type DocEditToolContext } from './doc-edit/shared';
import {
  handleReadFile,
  handleWriteFile,
  handleStrReplace,
  handleInsertText,
  handleGrep,
  handleListFiles,
} from './doc-edit/text-handlers';
import {
  handleReadFrontmatter,
  handleUpdateFrontmatter,
  handleReadHeading,
  handleUpdateHeading,
} from './doc-edit/markdown-handlers';
import {
  handleMoveFile,
  handleCopyFile,
  handleDeleteFile,
  handleCreateFolder,
  handleDeleteFolder,
  handleMoveFolder,
} from './doc-edit/file-management-handlers';
import {
  handleOpenDocument,
  handleDocFocus,
} from './doc-edit/document-ui-handlers';
import {
  handleWriteBlob,
  handleReadBlob,
  handleListBlobs,
  handleDeleteBlob,
} from './doc-edit/blob-handlers';
import {
  handleKeepImage,
  handleListImages,
  handleShowImage,
  handleDescribeImage,
} from './doc-edit/photo-handlers';

import { docReadFileToolInputSchema } from '../doc-read-file-tool';
import { docWriteFileToolInputSchema } from '../doc-write-file-tool';
import { docStrReplaceToolInputSchema } from '../doc-str-replace-tool';
import { docInsertTextToolInputSchema } from '../doc-insert-text-tool';
import { docGrepToolInputSchema } from '../doc-grep-tool';
import { docListFilesToolInputSchema } from '../doc-list-files-tool';
import { docReadFrontmatterToolInputSchema } from '../doc-read-frontmatter-tool';
import { docUpdateFrontmatterToolInputSchema } from '../doc-update-frontmatter-tool';
import { docReadHeadingToolInputSchema } from '../doc-read-heading-tool';
import { docUpdateHeadingToolInputSchema } from '../doc-update-heading-tool';
import { docMoveFileToolInputSchema } from '../doc-move-file-tool';
import { docCopyFileToolInputSchema } from '../doc-copy-file-tool';
import { docDeleteFileToolInputSchema } from '../doc-delete-file-tool';
import { docCreateFolderToolInputSchema } from '../doc-create-folder-tool';
import { docDeleteFolderToolInputSchema } from '../doc-delete-folder-tool';
import { docMoveFolderToolInputSchema } from '../doc-move-folder-tool';
import { docOpenDocumentToolInputSchema } from '../doc-open-document-tool';
import { docFocusToolInputSchema } from '../doc-focus-tool';
import { docWriteBlobToolInputSchema } from '../doc-write-blob-tool';
import { docReadBlobToolInputSchema } from '../doc-read-blob-tool';
import { docListBlobsToolInputSchema } from '../doc-list-blobs-tool';
import { docDeleteBlobToolInputSchema } from '../doc-delete-blob-tool';
import { keepImageToolInputSchema } from '../keep-image-tool';
import { listImagesToolInputSchema } from '../list-images-tool';
import { showImageToolInputSchema } from '../show-image-tool';
import { describeImageToolInputSchema } from '../describe-image-tool';
import { parseToolInput } from '../parse-tool-input';
import { adviceOf } from '../tool-hint';
import { FrontmatterUnreadableError } from '@/lib/doc-edit/markdown-parser';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

export type { DocEditToolContext } from './doc-edit/shared';

// ============================================================================
// Tool registry and dispatch
// ============================================================================

/** The shape every doc-edit handler answers with. */
export interface DocEditToolResult {
  success: boolean;
  result?: unknown;
  error?: string;
  formattedText?: string;
}

/**
 * One registered doc-edit tool: parse the call's raw arguments, then run the
 * handler on the parsed input, or refuse the call.
 */
type DocEditTool = (
  toolName: string,
  rawInput: unknown,
  context: DocEditToolContext,
) => Promise<DocEditToolResult>;

/**
 * Pair a tool's input schema with its handler, checking that the handler takes
 * what the schema gives. The handler is reachable only through the parse.
 */
function defineDocEditTool<S extends z.ZodType>(
  schema: S,
  handle: (input: z.output<S>, context: DocEditToolContext) => Promise<DocEditToolResult>,
): DocEditTool {
  return async (toolName, rawInput, context) => {
    const parsed = parseToolInput(schema, toolName, rawInput);
    if (parsed.kind === 'refused') {
      return { success: false, error: parsed.reason, formattedText: `Error: ${parsed.reason}` };
    }
    return handle(parsed.input, context);
  };
}

/**
 * Every doc-edit tool, keyed by the name the model calls it by. This is the
 * single source of truth for both {@link DOC_EDIT_TOOL_NAMES} and dispatch.
 */
const DOC_EDIT_TOOLS: Record<string, DocEditTool> = {
  doc_read_file: defineDocEditTool(docReadFileToolInputSchema, handleReadFile),
  doc_write_file: defineDocEditTool(docWriteFileToolInputSchema, handleWriteFile),
  doc_str_replace: defineDocEditTool(docStrReplaceToolInputSchema, handleStrReplace),
  doc_insert_text: defineDocEditTool(docInsertTextToolInputSchema, handleInsertText),
  doc_grep: defineDocEditTool(docGrepToolInputSchema, handleGrep),
  doc_list_files: defineDocEditTool(docListFilesToolInputSchema, handleListFiles),
  doc_read_frontmatter: defineDocEditTool(docReadFrontmatterToolInputSchema, handleReadFrontmatter),
  doc_update_frontmatter: defineDocEditTool(docUpdateFrontmatterToolInputSchema, handleUpdateFrontmatter),
  doc_read_heading: defineDocEditTool(docReadHeadingToolInputSchema, handleReadHeading),
  doc_update_heading: defineDocEditTool(docUpdateHeadingToolInputSchema, handleUpdateHeading),
  doc_move_file: defineDocEditTool(docMoveFileToolInputSchema, handleMoveFile),
  doc_copy_file: defineDocEditTool(docCopyFileToolInputSchema, handleCopyFile),
  doc_delete_file: defineDocEditTool(docDeleteFileToolInputSchema, handleDeleteFile),
  doc_create_folder: defineDocEditTool(docCreateFolderToolInputSchema, handleCreateFolder),
  doc_delete_folder: defineDocEditTool(docDeleteFolderToolInputSchema, handleDeleteFolder),
  doc_move_folder: defineDocEditTool(docMoveFolderToolInputSchema, handleMoveFolder),
  doc_open_document: defineDocEditTool(docOpenDocumentToolInputSchema, handleOpenDocument),
  doc_focus: defineDocEditTool(docFocusToolInputSchema, handleDocFocus),
  doc_write_blob: defineDocEditTool(docWriteBlobToolInputSchema, handleWriteBlob),
  doc_read_blob: defineDocEditTool(docReadBlobToolInputSchema, handleReadBlob),
  doc_list_blobs: defineDocEditTool(docListBlobsToolInputSchema, handleListBlobs),
  doc_delete_blob: defineDocEditTool(docDeleteBlobToolInputSchema, handleDeleteBlob),
  keep_image: defineDocEditTool(keepImageToolInputSchema, handleKeepImage),
  list_images: defineDocEditTool(listImagesToolInputSchema, handleListImages),
  show_image: defineDocEditTool(showImageToolInputSchema, handleShowImage),
  describe_image: defineDocEditTool(describeImageToolInputSchema, handleDescribeImage),
};

export const DOC_EDIT_TOOL_NAMES = new Set(Object.keys(DOC_EDIT_TOOLS));

/**
 * Check if a tool name is a doc-edit tool.
 */
export function isDocEditTool(name: string): boolean {
  return DOC_EDIT_TOOL_NAMES.has(name);
}

/**
 * Execute a doc-edit tool call. A call whose arguments do not fit the tool's
 * schema is refused before its handler runs ({@link parseToolInput}).
 */
export async function executeDocEditTool(
  toolName: string,
  input: Record<string, unknown>,
  context: DocEditToolContext
): Promise<DocEditToolResult> {

  try {
    const tool = Object.prototype.hasOwnProperty.call(DOC_EDIT_TOOLS, toolName)
      ? DOC_EDIT_TOOLS[toolName]
      : undefined;
    if (!tool) {
      return { success: false, error: `Unknown doc-edit tool: ${toolName}` };
    }
    return await tool(toolName, input, context);
  } catch (error) {
    if (error instanceof PathResolutionError) {
      logger.warn('Path resolution error in doc-edit tool', {
        toolName,
        code: error.code,
        message: error.message,
      });
      const told = error.message + adviceOf(error, context.offer);
      return {
        success: false,
        error: told,
        formattedText: `Error: ${told}`,
      };
    }

    // A store that cannot take the write right now (being converted, or
    // frozen), or a move undone because a file was saved over at either end
    // while it was under way (`moveFileOnDisk`), or a path that runs through an
    // uploaded file (#1144) or is another spelling of one's name: an ordinary
    // refusal the model can read, not a fault.
    // So is a path at a folder of a database store, or below a file of one.
    // A refusal for what a hard link reaches names another store and a path in
    // it. That sentence is the owner's; the character gets one without them.
    // Nor does it name the store itself when that one is frozen or being converted:
    // what the character is told is the same whichever store it was (`StoreShutError`).
    const shut = storeShutForCharacter(error);
    if (shut !== null) {
      logger.debug('Doc-edit tool refused: a document store takes no write now', { toolName, message: getErrorMessage(error) });
      return {
        success: false,
        error: shut,
        formattedText: `Error: ${shut}`,
      };
    }

    // A save that left a file with neither text says which copy has the old one.
    if ((error instanceof FileOpError && ['CONFLICT', 'INVALID_PATH', 'DEST_EXISTS', 'VERIFY_FAILED'].includes(error.code))
      || (error instanceof DatabaseStoreError && error.code === 'PATH_TAKEN')) {
      logger.debug('Doc-edit tool refused', { toolName, message: error.message });
      return {
        success: false,
        error: error.message,
        formattedText: `Error: ${error.message}`,
      };
    }

    // Front matter that is there and cannot be read is not written over.
    if (error instanceof FrontmatterUnreadableError) {
      logger.debug('Doc-edit tool refused', { toolName, message: error.message });
      return {
        success: false,
        error: error.message,
        formattedText: `Error: ${error.message}`,
      };
    }

    const errorMsg = publicErrorMessage(error);
    if ((error as { code?: unknown } | null)?.code === 'UNSUPPORTED') {
      // A refusal too: a new name that does not suit the content
      // (`assertNameSuitsContent`), from either kind of store.
      logger.debug('Doc-edit tool refused', { toolName, message: errorMsg });
    } else {
      logger.error('Unexpected error in doc-edit tool', { toolName, error: getErrorMessage(error) });
    }
    return {
      success: false,
      error: errorMsg,
      formattedText: `Error: ${errorMsg}`,
    };
  }
}

/**
 * Format doc-edit tool results for LLM consumption.
 */
export function formatDocEditResults(
  toolName: string,
  result: DocEditToolResult
): string {
  if (result.formattedText) {
    return result.formattedText;
  }
  if (!result.success) {
    return `Error: ${result.error || 'Unknown error'}`;
  }
  return JSON.stringify(result.result, null, 2);
}
