/**
 * @fileoverview Tool definition for replacing content under specific headings in markdown files.
 * By default preserves subheadings; can optionally replace entire section including subheadings.
 * Supports disambiguation by heading level when heading text appears multiple times.
 */

import type { ToolEffectSpec } from './effect-types';
import { z } from 'zod';
import { zodToOpenAISchema } from './zod-to-openai-schema';
import { llmNumber, zeroAsLeftOut } from './llm-number';

/**
 * Zod schema for the doc-update-heading tool's input.
 */
export const docUpdateHeadingToolInputSchema = z.object({
  uri: z
    .string()
    .describe('A qtap:// URI addressing the target, e.g. "qtap://self/Notes/today.md". When provided, it supersedes scope/mount_point/path.')
    .optional(),
  scope: z
    .enum(['document_store', 'project', 'general'])
    .default('document_store')
    .describe('The file source scope. "document_store" operates on mounted document stores, "project" on project files, "general" on the Quilltap General store.')
    .optional(),
  mount_point: z
    .string()
    .describe('Mount point name. Required when scope is "document_store". The reserved value "self" addresses your own character vault.')
    .optional(),
  path: z
    .string()
    .describe('Relative path to the markdown file within the selected scope.')
    .optional(),
  heading: z
    .string()
    .describe('Heading text without # markers. For example, "Character Backstory" for the heading "## Character Backstory".')
    .optional(),
  content: z
    .string()
    .describe('New content to place under the heading. Can be empty to clear the section.'),
  level: zeroAsLeftOut(
    llmNumber(
      z
        .number()
        .int()
        .min(1)
        .max(6)
        .describe('Heading level (1-6) if the heading text is ambiguous. Use this to disambiguate when the same heading text appears at different levels.')
    ).optional()
  )
    .optional(),
  preserve_subheadings: z
    .boolean()
    .default(true)
    .describe('If true (default), only replace content before the first subheading. If false, replace the entire section including subheadings.')
    .optional(),
}).refine((d) => Boolean(d.uri || d.path), 'Provide either a `uri` or a `path`.');

/**
 * Input parameters for the doc-update-heading tool
 */
export type DocUpdateHeadingInput = z.infer<typeof docUpdateHeadingToolInputSchema>;

export const docUpdateHeadingToolDefinition = {
  type: 'function',
  function: {
    name: 'doc_update_heading',
    description:
      'Rewrite everything under one heading of a markdown file, without having to quote the old text as doc_str_replace requires. Use it to replace a whole section at once. The heading must match the file exactly, so read the file (or the section, with doc_read_heading) first if you have not seen it this turn. By default subheadings are kept and only the text before the first subheading is replaced; set preserve_subheadings to false to replace the entire section, subheadings included.',
    parameters: zodToOpenAISchema(docUpdateHeadingToolInputSchema),
  },
};

/**
 * Validates input for doc_update_heading tool.
 */
export function validateDocUpdateHeadingInput(input: unknown): DocUpdateHeadingInput | null {
  const parsed = docUpdateHeadingToolInputSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}


export interface DocUpdateHeadingOutput {
  success: boolean;
  path: string;
  /** Canonical qtap:// URI for the file. */
  uri?: string;
  mtime: number;
}

/** What this tool does to the world: changes stored state. */
export const docUpdateHeadingToolEffect: ToolEffectSpec = 'write';
