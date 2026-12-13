/**
 * @fileoverview Tool definition for `describe_image` — the "what is actually
 * in this picture?" verb.
 *
 * Before this existed, a character's entire image vocabulary was custodial:
 * `keep_image` (file it away), `show_image` (show it to the room again) and
 * `list_images` (what have I filed?). None of them answers the question a
 * character actually has when a picture lands in the chat, so models reached
 * for `show_image` — the only one whose name sounds like engagement — and
 * got told to file the image first, which is filing advice in answer to a
 * looking question (bug 92).
 *
 * The description usually costs nothing: Quilltap-generated images carry the
 * prompt that made them, and chat uploads are auto-described on arrival
 * (`lib/photos/auto-describe-attachment.ts`). The handler prefers the prompt,
 * then the stored description, and only spends a vision call when neither
 * exists. The prompt outranks the stored column because that column has held
 * labels rather than descriptions for generated images (bug 132).
 *
 * `look: true` (#661) asks what the picture actually shows: a stored
 * description that is not a label, else a vision call on the bytes, with the
 * generation prompt reported beside it as what was requested.
 */

import type { ToolEffectSpec } from './effect-types';
import { z } from 'zod';
import { zodToOpenAISchema } from './zod-to-openai-schema';

/**
 * Zod schema for the describe-image tool's input. The single source of truth
 * for both runtime validation and the derived OpenAI-format `parameters`.
 */
export const describeImageToolInputSchema = z.object({
  uuid: z
    .string()
    .min(1)
    .describe('UUID of the image to look at: the uuid from a Librarian upload announcement, an image-v2 file uuid, the id returned by generate_image, or an album link uuid from keep_image / list_images.'),
  look: z
    .boolean()
    .optional()
    .describe('Set true to have a vision model actually look at the picture, instead of being told the prompt it was generated from. Costs one vision call the first time a picture is looked at (the result is kept, so looking again is free). Use it when the question is what the picture really shows, or whether it got a detail right that the prompt asked for: image models drift from their prompts. The answer gives what was seen and, beside it, what was requested.'),
});

/**
 * Input parameters for the describe-image tool
 */
export type DescribeImageInput = z.infer<typeof describeImageToolInputSchema>;

export const describeImageToolDefinition = {
  type: 'function',
  function: {
    name: 'describe_image',
    description:
      "Look at an image and get a detailed description of what it contains. Use this whenever you need to know what is IN a picture — one the user just uploaded, one you generated, or one in an album. This is the only tool that tells you what an image depicts; keep_image and show_image are filing and display, and neither shows you anything. Most images are already described, so this is usually instant; otherwise it runs a vision model. If the image was attached to a recent message and you can already see it, you don't need this — use it when you can't, or when you want the detail. For a picture Quilltap generated, the default answer is the prompt that made it — what was asked for, not necessarily what was drawn; pass look: true when you need to know what the picture actually shows.",
    parameters: zodToOpenAISchema(describeImageToolInputSchema),
  },
};

export function validateDescribeImageInput(input: unknown): DescribeImageInput | null {
  const parsed = describeImageToolInputSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export interface DescribeImageOutput {
  /** The stored file's link id: the uuid to hand any other image tool. */
  file_id: string;
  filename: string;
  mime_type: string;
  width?: number;
  height?: number;
  /** The description itself. */
  description: string;
  /**
   * Where the text came from: the prompt that generated the image, a
   * description stored on the file, or a vision call made just now.
   */
  source: 'stored-description' | 'generation-prompt' | 'vision-call';
  /**
   * When the answer is the generation prompt and the file also carries a
   * stored description, that description — so nothing a person or a vision
   * pass wrote is hidden behind the prompt.
   */
  stored_description?: string;
  /**
   * With `look: true`, the prompt that generated the picture — what was
   * requested — kept apart from `description`, which is what was seen.
   */
  generation_prompt?: string;
}

/** What this tool does to the world: reads, changes nothing. */
export const describeImageToolEffect: ToolEffectSpec = 'read';
