/**
 * @fileoverview Tool definition for the research kit's `lookup_pictures`
 * (#660) — the operator's picture lookup: one picture by id (owner, where it
 * lives, when it was made and kept, caption, tags, subjects, the chat it was
 * made in, a prompt excerpt), or a list by owner, place, date window and
 * text. Logic in `lib/research/pictures.ts`. Operator surface only.
 *
 * Per the tool chokepoint rule (docs/developer/rules/tools-and-consoles.md),
 * the Zod schema is the single source of truth: `parameters` is derived via
 * `zodToOpenAISchema(...)` and the validator is a one-line
 * `safeParse(...).success` delegate.
 */

import type { ToolEffectSpec } from './effect-types';
import { z } from 'zod';
import { zodToOpenAISchema } from './zod-to-openai-schema';
import { PICTURE_PLACES } from '@/lib/research/picture-places';

export const lookupPicturesToolInputSchema = z.object({
  picture: z
    .string()
    .min(1)
    .optional()
    .describe('One picture by its id (any picture id you were given, old ones included). Every other argument is ignored.'),
  owner: z
    .string()
    .min(1)
    .optional()
    .describe('Whose pictures: a character\'s name (or `character:Name`) for their album and Avatar Rolls, or "operator" for My Photos. Omit for everyone\'s.'),
  place: z
    .enum(PICTURE_PLACES)
    .optional()
    .describe('Only one place: "album" (a character\'s photo album), "avatar-rolls", "my-photos" (the operator\'s albums), or "chat" (needs `conversation`).'),
  conversation: z
    .string()
    .min(1)
    .optional()
    .describe('Every picture in one conversation (uploads, generated pictures, backgrounds, avatars), by id or exact title.'),
  since: z.string().min(1).optional().describe('Only pictures kept on or after this date (YYYY-MM-DD or an ISO time).'),
  until: z.string().min(1).optional().describe('Only pictures kept on or before this date (YYYY-MM-DD or an ISO time).'),
  query: z.string().min(1).optional().describe('Rank by what the picture is of: its caption, tags and generation prompt.'),
  limit: z.number().int().min(1).max(50).optional().describe('How many to list (default 20, at most 50).'),
  offset: z.number().int().min(0).optional().describe('Skip this many, to page.'),
});

export type LookupPicturesInput = z.infer<typeof lookupPicturesToolInputSchema>;

export function validateLookupPicturesInput(input: unknown): boolean {
  return lookupPicturesToolInputSchema.safeParse(input).success;
}

export const lookupPicturesToolDefinition = {
  type: 'function',
  function: {
    name: 'lookup_pictures',
    description:
      'Look up pictures in ONE call. With `picture` (an id): whose it is, where it lives, when it was made and kept, ' +
      'caption, tags, what it is linked to, the conversation it was made in, and a prompt excerpt. Without it: one line ' +
      'per picture across every album, Avatar Rolls and My Photos, newest first, narrowed by `owner`, `place`, ' +
      '`conversation`, `since`/`until` and `query`. The ids it gives are what describe_image and show_image take.',
    parameters: zodToOpenAISchema(lookupPicturesToolInputSchema),
  },
};

/** Reads, changes nothing. */
export const lookupPicturesToolEffect: ToolEffectSpec = 'read';
