/**
 * @fileoverview Tool definition for inserting text at specific positions in files.
 * Position can be before or after unique anchor text, or at the start/end of a file,
 * where the text is put on lines of its own (`insertAtEdge` in `lib/doc-edit/markdown-parser.ts`).
 * The anchor text must be unique within the file if used.
 */

import type { ToolEffectSpec } from './effect-types';
import { z } from 'zod';
import { zodToOpenAISchema } from './zod-to-openai-schema';

/**
 * Position specification for doc_insert_text
 */
const docInsertTextPositionSchema = z
  .object({
    before: z
      .string()
      .describe('Insert text before this anchor text (must be unique in file).')
      .optional(),
    after: z
      .string()
      .describe('Insert text after this anchor text (must be unique in file).')
      .optional(),
    at: z
      .enum(['start', 'end'])
      .describe('Insert at the start (in Markdown, below any front matter) or end of the file.')
      .optional(),
  })
  .refine(
    (obj) => {
      // An empty anchor marks no place: models fill in the two they are not using.
      const givenKeys = Object.keys(obj).filter((k) => Boolean(obj[k as keyof typeof obj]));
      return givenKeys.length === 1;
    },
    'Must specify exactly one of: before, after, or at'
  );

/**
 * Zod schema for the doc_insert_text tool's input.
 */
export const docInsertTextToolInputSchema = z.object({
  uri: z
    .string()
    .describe('A qtap:// URI addressing the target, e.g. "qtap://self/Notes/today.md". When provided, it supersedes scope/mount_point/path.')
    .optional(),
  scope: z
    .enum(['document_store', 'project', 'general'])
    .default('document_store')
    .describe(
      'The file source scope. "document_store" operates on mounted document stores, "project" on project files, "general" on the Quilltap General store.'
    )
    .optional(),
  mount_point: z
    .string()
    .describe('Mount point name. Required when scope is "document_store". The reserved value "self" addresses your own character vault.')
    .optional(),
  path: z
    .string()
    .describe('Relative path to the file within the selected scope.')
    .optional(),
  position: docInsertTextPositionSchema.describe(
    'Exactly one of: before, after, or at.'
  ),
  content: z.string().describe('Text to insert at the specified position.'),
  normalize_diacritics: z
    .boolean()
    .default(true)
    .describe(
      'Normalize Unicode diacritics when matching anchor text (e.g., "Nimue" matches "Nimuë"). Default is true.'
    )
    .optional(),
}).refine((d) => Boolean(d.uri || d.path), 'Provide either a `uri` or a `path`.');

/**
 * Input parameters for the doc_insert_text tool
 */
export type DocInsertTextInput = z.infer<typeof docInsertTextToolInputSchema>;

/**
 * Validates input for doc_insert_text tool.
 */
export function validateDocInsertTextInput(input: unknown): DocInsertTextInput | null {
  const parsed = docInsertTextToolInputSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export const docInsertTextToolDefinition = {
  type: 'function',
  function: {
    name: 'doc_insert_text',
    description:
      'Insert text in a file: exactly beside a unique anchor text, or at the start or end of the file, on lines of its own. To continue the last line, use an `after` anchor.',
    parameters: zodToOpenAISchema(docInsertTextToolInputSchema),
  },
};

export interface DocInsertTextOutput {
  success: boolean;
  path: string;
  /** Canonical qtap:// URI for the edited file. */
  uri?: string;
  mtime: number;
  line_number: number;
}

/** What this tool does to the world: changes stored state. */
export const docInsertTextToolEffect: ToolEffectSpec = 'write';
