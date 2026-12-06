/**
 * @fileoverview Tool definition for `show_image` — attaches a previously kept
 * image to the current outgoing message, so it renders for everyone in the
 * chat alongside the character's prose.
 *
 * This is a *display* verb, not a looking verb and not a filing verb, and the
 * description says so in as many words. Under its old name, `attach_image`,
 * models reached for it when they wanted to know what was in a picture
 * (bug 92) or to file one in their album, and got an error telling them to
 * `keep_image` first. `describe_image` is the looking verb and `keep_image`
 * the filing verb; keep the three clearly separated in any copy you write
 * here. The old name is still understood by the pseudo-tool parsers.
 */

import type { ToolEffectSpec } from './effect-types';
import { z } from 'zod';
import { zodToOpenAISchema } from './zod-to-openai-schema';

/**
 * Zod schema for the attach-image tool's input. The single source of truth for both
 * runtime validation and the derived OpenAI-format `parameters` JSON Schema.
 */
export const showImageToolInputSchema = z.object({
  uuid: z
    .string()
    .min(1)
    .describe('UUID of the kept image (the album link uuid returned by keep_image / list_images, or an image-v2 file uuid).'),
});

/**
 * Input parameters for the attach-image tool
 */
export type ShowImageInput = z.infer<typeof showImageToolInputSchema>;

export const showImageToolDefinition = {
  type: 'function',
  function: {
    name: 'show_image',
    description:
      "Show a picture from your photo album to everyone in the chat by attaching it to your message. Use it when you want the others to see an image, not just hear about it. The picture must already be in your own album: pass the uuid from keep_image or list_images, and keep_image a picture first if it is not there yet. This only displays. It does not save a picture (that is keep_image) and it does not tell you what a picture shows (that is describe_image). A participant whose model cannot see images gets the picture's saved prompt and caption instead.",
    parameters: zodToOpenAISchema(showImageToolInputSchema),
  },
};

export function validateShowImageInput(input: unknown): ShowImageInput | null {
  const parsed = showImageToolInputSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/**
 * Descriptor matching the shape `processToolCalls` accepts at
 * `lib/services/chat-message/tool-execution.service.ts:63-77`. Returned as
 * the lone element of `result: [descriptor]` so the image-generation
 * collector picks it up.
 */
export interface AttachedImageDescriptor {
  id: string;
  filename: string;
  filepath: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  sha256: string;
}

/** What this tool does to the world: changes stored state. */
export const showImageToolEffect: ToolEffectSpec = 'write';
