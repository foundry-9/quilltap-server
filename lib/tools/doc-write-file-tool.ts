/**
 * @fileoverview Tool definition for writing file contents to document stores, projects, and the Quilltap General store.
 * Replaces entire file contents. A file that changed since the handler read it (or, with
 * expected_mtime, since the model did) is not overwritten, nor is one that appeared at a path
 * where the handler found nothing. Refuses an overwrite that would
 * silently truncate an existing file unless `allow_shrink` is set (#655).
 */

import type { ToolEffectSpec } from './effect-types';
import { z } from 'zod';
import { zodToOpenAISchema } from './zod-to-openai-schema';
import { llmNumber } from './llm-number';

/**
 * Zod schema for the doc-write-file tool's input.
 */
export const docWriteFileToolInputSchema = z.object({
  uri: z
    .string()
    .describe('A qtap:// URI addressing the target, e.g. "qtap://self/Notes/today.md". When provided, it supersedes scope/mount_point/path.')
    .optional(),
  scope: z
    .enum(['document_store', 'project', 'general'])
    .default('document_store')
    .describe('The file destination scope. "document_store" writes to mounted document stores, "project" writes to project files, "general" writes to the Quilltap General store.')
    .optional(),
  mount_point: z
    .string()
    .describe('Mount point name. Required when scope is "document_store". The reserved value "self" addresses your own character vault.')
    .optional(),
  path: z
    .string()
    .describe('Relative path to the file within the selected scope.')
    .optional(),
  content: z
    .unknown()
    .describe('The complete new contents for the file. For JSON/JSONL files, can be a string (validated) or a native object/array (serialized).'),
  mime_type: z
    .string()
    .describe('Optional MIME type hint; extension detection takes precedence if absent.')
    .optional(),
  expected_mtime: llmNumber(
    z
      .number()
      .describe('Modification time from your last read. The write is refused if the file has changed since then.')
  )
    .optional(),
  allow_shrink: z
    .boolean()
    .describe('Set true only for a deliberate full rewrite that makes an existing file much shorter. Without it, a write that drops more than half of an existing file\'s bytes and more than 20 of its lines is refused and nothing is written.')
    .optional(),
}).refine((d) => Boolean(d.uri || d.path), 'Provide either a `uri` or a `path`.')
  // `z.unknown()` accepts a missing key, and any value but that one may be JSON.
  .refine((d) => d.content !== undefined, { path: ['content'], error: 'Required' });

/**
 * Input parameters for the doc-write-file tool
 */
export type DocWriteFileInput = z.infer<typeof docWriteFileToolInputSchema>;

export const docWriteFileToolDefinition = {
  type: 'function',
  function: {
    name: 'doc_write_file',
    description:
      'Write or create a file in a document store, project files, or the Quilltap General store. Replaces the entire file contents with `content`: anything you leave out is deleted. Use it for new files and for full rewrites you have authored yourself, never to save or "file" text you were shown or that someone attached. To change part of an existing file, use doc_str_replace or doc_insert_text instead. A write that would cut an existing file to less than half its size and remove more than 20 lines is refused unless allow_shrink is true. A write is refused if the file changed after the call began or, with expected_mtime, after you read it.',
    parameters: zodToOpenAISchema(docWriteFileToolInputSchema),
  },
};

/**
 * Validates input for doc_write_file tool.
 */
export function validateDocWriteFileInput(input: unknown): DocWriteFileInput | null {
  const parsed = docWriteFileToolInputSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}


export interface DocWriteFileOutput {
  success: boolean;
  path: string;
  /** Canonical qtap:// URI for the written file. */
  uri?: string;
  mtime: number;
}

/** What this tool does to the world: changes stored state. */
export const docWriteFileToolEffect: ToolEffectSpec = 'write';
