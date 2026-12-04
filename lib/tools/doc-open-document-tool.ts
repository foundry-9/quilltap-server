/**
 * @fileoverview Tool definition for opening a document in the split-panel Document Mode editor.
 * This is a UI tool — it puts a document up beside the chat where everyone in
 * it, the operator included, can see and edit it. Scriptorium Phase 3.5.
 *
 * Three calls: an existing file by `path` / `uri` (a read); a new document at
 * a path the caller names, with `create: true` (a write, guarded as
 * `doc_write_file` is); a blank document the system names and places, with no
 * path at all (a write). `create` is an explicit flag, never inferred from a
 * missing file: the call's effect must be known from its input alone, and a
 * mistyped path must not quietly make an empty document.
 */

import { computedToolEffect, type ToolEffectSpec } from './effect-types';
import { z } from 'zod';
import { zodToOpenAISchema } from './zod-to-openai-schema';
import { parseQtapUri } from '@/lib/doc-edit/qtap-uri';

/**
 * Zod schema for the doc-open-document tool's input.
 */
export const docOpenDocumentToolInputSchema = z.object({
  uri: z
    .string()
    .describe('A qtap:// URI addressing the target, e.g. "qtap://self/Notes/today.md". When provided, it supersedes scope/mount_point/path.')
    .optional(),
  path: z
    .string()
    .describe('Relative path to the file to open, or (with `create: true`) the path a new document should have. Omit both `path` and `uri` for a new blank document that is named and placed for you.')
    .optional(),
  create: z
    .boolean()
    .describe('Set true to start a new, empty document at `path` when no file is there yet. A file already at that path is opened as it is. Leave it out to open an existing file.')
    .optional(),
  title: z
    .string()
    .describe('Display title for the pane. Defaults to the file name, or "Untitled document" for a new blank one.')
    .optional(),
  scope: z
    .enum(['document_store', 'project', 'general'])
    .default('document_store')
    .describe('The file source scope, as for doc_read_file. "document_store" opens from the store named by mount_point, "project" from the project\'s files, "general" from the Quilltap General store. Only used when path is provided.')
    .optional(),
  mount_point: z
    .string()
    .describe('Mount point name. Required when scope is "document_store", the default. The reserved value "self" addresses your own character vault.')
    .optional(),
  mode: z
    .enum(['split', 'focus'])
    .default('split')
    .describe('Layout mode. "split" shows chat and document side by side, "focus" maximizes the document editor.')
    .optional(),
});

/**
 * Input parameters for the doc-open-document tool
 */
export type DocOpenDocumentInput = z.infer<typeof docOpenDocumentToolInputSchema>;

export const docOpenDocumentToolDefinition = {
  type: 'function',
  function: {
    name: 'doc_open_document',
    description:
      'Put a document up beside the conversation, where everyone in the chat, the user included, can see it and edit it. Use it when you want to show someone a document or work on it together; doc_read_file only reads a document to you, and nobody else sees it. Give `path` (or `uri`) to open an existing file. To start a new document, either pass `create: true` with the path it should have, or give no path at all for a blank one that is named and placed for you.',
    parameters: zodToOpenAISchema(docOpenDocumentToolInputSchema),
  },
};

/**
 * Validates input for doc_open_document tool.
 */
export function validateDocOpenDocumentInput(input: unknown): DocOpenDocumentInput | null {
  const parsed = docOpenDocumentToolInputSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}


export interface DocOpenDocumentOutput {
  success: boolean;
  filePath: string;
  /** Canonical qtap:// URI for the opened document. */
  uri?: string;
  scope: string;
  mountPoint?: string;
  displayTitle: string;
  mode: 'split' | 'focus';
  isNew: boolean;
  mtime?: number;
}

/**
 * The file path a call names, after its `uri` (which supersedes `path`) is
 * parsed: null when it names none — a path-less URI such as `qtap://general`,
 * an absent or blank `path` — or when the URI does not parse.
 */
export function docOpenDocumentTargetPath(input: Pick<DocOpenDocumentInput, 'uri' | 'path'>): string | null {
  let raw: string | undefined;
  if (input.uri) {
    try {
      raw = parseQtapUri(input.uri).path;
    } catch {
      return null;
    }
  } else {
    raw = input.path;
  }
  const trimmed = (raw ?? '').trim().replace(/^\/+|\/+$/g, '');
  return trimmed === '' ? null : trimmed;
}

/**
 * What this tool does to the world: opening an existing file — a call that
 * names a non-empty path and does not ask to `create` — is a read; anything
 * else may make a new document, which is a write.
 */
export const docOpenDocumentToolEffect: ToolEffectSpec = computedToolEffect({
  schema: docOpenDocumentToolInputSchema,
  resolve: (input) => (docOpenDocumentTargetPath(input) !== null && input.create !== true ? 'read' : 'write'),
  maxEffect: 'write',
  notes: {
    read: 'This turn allows only opening an existing file (pass `path` or `uri`, without `create`); making a new document will be refused.',
  },
});
