/**
 * Image Generation Tool Definition
 * Provides a standardized tool interface for LLMs to generate images
 * Supports OpenAI and Anthropic format conversions
 */

import type { ImageGenerationFailure } from '@/lib/image-gen/generation-record';
import type { ToolEffectSpec } from './effect-types';
import type { RouteAttempt } from '@/lib/schemas/chat.types';
import { z } from 'zod';
import { zodToOpenAISchema } from './zod-to-openai-schema';
import { llmNumber } from './llm-number';
import { imageQualitySchema, type ImageQuality } from '@/lib/image-gen/quality';

/**
 * Configuration for the image generation tool
 * Controls which features and constraints are available
 */
export interface ImageGenerationToolConfig {
  profileId: string; // The image profile to use
  allowedSizes?: string[]; // Restrict available sizes (e.g., ["1024x1024", "1792x1024"])
  allowedStyles?: string[]; // Restrict available styles (e.g., ["vivid", "natural"])
  allowedAspectRatios?: string[]; // Restrict available aspect ratios (e.g., ["1:1", "16:9"])
  maxImagesPerCall?: number; // Limit images per invocation (1-10)
  defaultQuality?: ImageQuality; // Default quality setting
  defaultStyle?: 'vivid' | 'natural'; // Default style
}

/**
 * Zod schema for the image-generation tool's input. The single source of truth for both
 * runtime validation and the derived OpenAI-format `parameters` JSON Schema.
 */
export const imageGenerationToolInputSchema = z.object({
  prompt: z
    .string()
    .min(1)
    .max(4000)
    .describe(
      'A detailed description of the image to generate. Be specific about style, composition, colors, mood, lighting, and any other visual elements.\n\n**CRITICAL: Always use {{placeholders}} for people - the system expands these with physical descriptions:**\n- {{me}}, {{I}}, or {{char}} = yourself (the character/assistant)\n- {{user}} = the person you are talking to (the user character)\n- {{CharacterName}} = any character by name\n\n**When depicting BOTH yourself AND the user together, you MUST use BOTH placeholders.** Do NOT describe appearances directly - use placeholders so the system can insert the correct descriptions.\n\nGood: "{{me}} and {{user}} sitting together in a cozy café, warm lighting"\nGood: "{{char}} handing a gift to {{user}} in a garden setting"\nBad: "A woman with brown hair sitting with a man" (missing placeholders!)'
    ),
  negativePrompt: z
    .string()
    .max(1000)
    .describe('Optional description of what to avoid in the image. Example: "blurry, low quality, watermark"')
    .optional(),
  orientation: z
    .enum(['portrait', 'landscape', 'square'])
    .describe('PREFERRED way to control image shape. The system maps this onto whatever each provider supports (a concrete size, an aspect ratio, or prompt wording), so it works everywhere. "portrait" = taller than wide, "landscape" = wider than tall, "square" = 1:1. Use this instead of `size`/`aspectRatio` unless you have a specific reason not to.')
    .optional(),
  size: z
    .enum(['1024x1024', '1792x1024', '1024x1792', '1536x1024', '1024x1536'])
    .describe('Advanced, provider-dependent: an exact pixel size honoured only by some providers (e.g. OpenAI). Omit it to use the image profile\'s own setting. Most providers ignore it, and a provider that does not support the exact size falls back to a square. Prefer `orientation`.')
    .optional(),
  style: z
    .enum(['vivid', 'natural'])
    .describe('Image style, honoured only by DALL-E 3. "vivid" for dramatic, hyper-real, detailed images with vibrant colors. "natural" for more realistic, understated, less exaggerated images. Omit it to use the image profile\'s own setting.')
    .optional(),
  quality: imageQualitySchema
    .describe('Optional, provider-dependent: how much effort the model spends. Omit it to use the image profile\'s own setting, which is almost always right. Newer OpenAI models take "auto", "low", "medium" and "high"; the older DALL-E models take "standard" and "hd". "xhigh" and "max" are premium tiers on GPT Image 2.5 only — markedly slower and more expensive, so use them only when the user has actually asked for the best possible quality. A tier the selected model does not offer is ignored.')
    .optional(),
  aspectRatio: z
    .enum(['1:1', '3:4', '4:3', '9:16', '16:9'])
    .describe('Advanced, provider-dependent: an exact aspect ratio honoured only by aspect-ratio providers (e.g. Google, Grok, OpenRouter). Prefer `orientation`.')
    .optional(),
  count: llmNumber(
    z
      .number()
      .int()
      .min(1)
      .max(10)
      .describe('Number of images to generate. Default is 1.')
  )
    .default(1)
    .optional(),
});

/**
 * Input parameters for the image generation tool
 * These are the parameters the LLM can provide when calling the tool
 */
export type ImageGenerationToolInput = z.infer<typeof imageGenerationToolInputSchema>;

/**
 * Result information for a single generated image
 */
export interface GeneratedImageResult {
  id: string; // Image ID in the system
  url: string; // URL to access the image
  filename: string; // Original filename
  revisedPrompt?: string; // Prompt as revised by the provider
  filepath?: string; // Relative path to the image file
  mimeType?: string; // MIME type of the image
  size?: number; // File size in bytes
  width?: number; // Image width in pixels
  height?: number; // Image height in pixels
  sha256?: string; // SHA256 hash of the image file
}

/**
 * Output from the image generation tool
 */
export interface ImageGenerationToolOutput {
  success: boolean;
  images?: GeneratedImageResult[];
  /**
   * On success: how many of the call's pictures are not in `images`, because
   * they came back empty or could not be stored (`storeEachPicture`).
   */
  failed?: number;
  /** On failure: what the model is told went wrong (a code, or a short phrase for the early refusals). */
  error?: string;
  message?: string;
  /**
   * On failure: a stable machine code (`PROFILE_NOT_FOUND`, `NO_API_KEY`,
   * `INVALID_INPUT`, `UNKNOWN_PROVIDER`, an `ImageGenerationError`'s code
   * (`NO_PICTURES` when the provider answered with none), `UNKNOWN_ERROR`). The HTTP routes answer it as the error body's `code`.
   */
  code?: string;
  provider?: string;
  model?: string;
  expandedPrompt?: string;
  /**
   * The Concierge's call sheet when a provider refused on the way: every image
   * profile tried, in order. Absent when the first profile answered. Written
   * onto the TOOL message so the Salon can show it.
   */
  routeTrail?: RouteAttempt[];
  /**
   * On failure: the stage it failed at, what kind of failure it was in plain
   * words, the provider's own message, how long it ran and how many profiles
   * were tried (#595). The generate route answers it beside the sentence.
   */
  failure?: ImageGenerationFailure;
  /** From the start of the call to its end, success or failure. */
  durationMs?: number;
  /** The name of the image profile that answered (or was asked, on failure). */
  profileName?: string;
}

/**
 * Tool definition compatible with OpenAI's tool_calls format
 */
export const imageGenerationToolDefinition = {
  type: 'function',
  function: {
    name: 'generate_image',
    description:
      'Generate an image based on a text description. Use this when the user requests an image, illustration, artwork, visual content, or any visual material. Provide detailed descriptions of style, composition, colors, and mood for best results.',
    parameters: zodToOpenAISchema(imageGenerationToolInputSchema),
  },
};

/**
 * Helper to validate tool input parameters
 */
export function validateImageGenerationInput(
  input: unknown
): ImageGenerationToolInput | null {
  const parsed = imageGenerationToolInputSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

/** What this tool does to the world: changes stored state. */
export const imageGenerationToolEffect: ToolEffectSpec = 'write';
