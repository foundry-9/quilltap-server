/**
 * @fileoverview Tool definition for opening a document in the split-panel Document Mode editor.
 * This is a UI tool — it opens a document alongside the chat for collaborative editing.
 * Scriptorium Phase 3.5.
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
    .describe('Relative path to the file to open. Omit to create a new blank document.')
    .optional(),
  title: z
    .string()
    .describe('Display title for new blank documents. Ignored if path is provided.')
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
      'Open a document in the split-panel Document Mode editor alongside the chat. Creates a new blank document if no path is provided, or opens an existing file. The user will see the document in an editor pane next to the chat.',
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
 * names a non-empty path — is a read; anything else may create a new blank
 * document, which is a write.
 */
export const docOpenDocumentToolEffect: ToolEffectSpec = computedToolEffect({
  schema: docOpenDocumentToolInputSchema,
  resolve: (input) => (docOpenDocumentTargetPath(input) !== null ? 'read' : 'write'),
  maxEffect: 'write',
  notes: {
    read: 'This turn allows only opening an existing file (pass `path` or `uri`); creating a blank document will be refused.',
  },
});
