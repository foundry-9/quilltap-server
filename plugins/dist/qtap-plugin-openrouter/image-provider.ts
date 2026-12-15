/**
 * OpenRouter Image Generation Provider Implementation
 *
 * Generates images via OpenRouter's chat completions API at
 * /api/v1/chat/completions with modalities: ["image", "text"] for a model
 * that outputs both, and ["image"] for a model that outputs only images.
 *
 * Response format: OpenRouter returns images in message.images[] as
 * image_url objects with base64 data URIs. The aspect ratio and image
 * size are controlled via the top-level image_config parameter.
 *
 * Model discovery uses the OpenRouter models API filtered to image output
 * (`output_modalities=image`), checking each model's
 * architecture.output_modalities for "image" support (#639).
 */

import type {
  ImageProvider,
  ImageGenParams,
  ImageGenResponse,
} from '@quilltap/plugin-sdk';
import {
  callSignal,
  createPluginLogger,
  downloadImage,
  ModerationRejectionError,
  toModerationRejection,
} from '@quilltap/plugin-sdk/runtime';
import { OPENROUTER_API_BASE, listOpenRouterModels, openRouterHeaders } from './openrouter-api';

const logger = createPluginLogger('qtap-plugin-openrouter');

/**
 * Refusal wording OpenRouter passes through from the routed model's own
 * moderation. Mirrors the host's refusal patterns, deliberately narrow: a
 * bare 400 or "try a different prompt" stays an ordinary error.
 */
const REFUSAL_PATTERNS = [
  'content moderation',
  'content_policy',
  'content policy',
  'safety system',
  'rejected by content',
  'moderation_blocked',
  'responsible ai',
  'declined to generate',
  'blocked by safety',
  'prompt_blocked',
  'image_safety',
];

/** Whether an HTTP error body from OpenRouter states a content refusal. */
export function isOpenRouterRefusalBody(body: string): boolean {
  const lowered = body.toLowerCase();
  return REFUSAL_PATTERNS.some((p) => lowered.includes(p));
}

/**
 * The error for a non-2xx answer: a `ModerationRejectionError` when its body
 * states a content refusal, else a plain error with the same message.
 */
function httpError(status: number, body: string): Error {
  const message = `OpenRouter API error: ${status} - ${body}`;
  const rejection = toModerationRejection(
    { message, status },
    {
      pluginName: 'qtap-plugin-openrouter',
      providerName: 'OpenRouter',
      phrases: REFUSAL_PATTERNS,
      defaultReason: 'content refusal',
    },
  );
  return rejection instanceof Error ? rejection : new Error(message);
}

/**
 * Static fallback list of known image-capable models.
 * Used when API-based discovery is unavailable (no API key, network error, etc.)
 */
const FALLBACK_IMAGE_MODELS = [
  'google/gemini-2.5-flash-preview-native-image',
  'google/gemini-3-pro-image-preview',
  'openai/gpt-5-image',
  'openai/gpt-5-image-mini',
];

/**
 * The `modalities` a chat-completions image request asks for, given the
 * model's listed output types: `['image']` for a model that outputs only
 * images, else `['image', 'text']` (OpenRouter's image-generation guide; a
 * model that cannot output text rejects a request that asks for it).
 */
export function imageRequestModalities(outputModalities: readonly string[] | null | undefined): string[] {
  if (Array.isArray(outputModalities) && outputModalities.includes('image') && !outputModalities.includes('text')) {
    return ['image'];
  }
  return ['image', 'text'];
}

/**
 * Each image model's output types, as this process last learned them: from a
 * listing (Fetch Models) or from an image-only retry that succeeded. Kept at
 * module level, not on the provider, because the plugin builds a new provider
 * for every call (#695): a per-instance map was always empty when a picture
 * was drawn.
 */
const outputsByModel = new Map<string, readonly string[]>();

/** Forget every model's output types (tests only). */
export function clearKnownImageModelOutputs(): void {
  outputsByModel.clear();
}

export class OpenRouterImageProvider implements ImageProvider {
  readonly provider = 'OPENROUTER';
  readonly supportedModels = [...FALLBACK_IMAGE_MODELS];

  /** The image models OpenRouter lists, remembering each one's output types. */
  private async listImageModels(apiKey: string): Promise<Array<{ id: string; outputs: readonly string[] }>> {
    const models = await listOpenRouterModels(apiKey, 'modelList', { outputModalities: 'image' });
    const imageModels: Array<{ id: string; outputs: readonly string[] }> = [];
    for (const model of models) {
      // OpenRouter lists a model's output types in architecture.output_modalities
      // (an array); a model that outputs images includes "image" there (#538).
      const outputModalities = model.architecture?.output_modalities;
      if (Array.isArray(outputModalities) && outputModalities.includes('image')) {
        imageModels.push({ id: model.id, outputs: outputModalities });
        outputsByModel.set(model.id, outputModalities);
      }
    }

    logger.debug('Filtered OpenRouter model list for image output', {
      context: 'OpenRouterImageProvider.listImageModels',
      listed: models.length,
      imageModels: imageModels.length,
      imageOnly: imageModels.filter((m) => !m.outputs.includes('text')).length,
    });
    return imageModels;
  }

  async generateImage(
    params: ImageGenParams,
    apiKey: string,
  ): Promise<ImageGenResponse> {
    if (!apiKey) {
      throw new Error('OpenRouter provider requires an API key');
    }

    const model = params.model ?? FALLBACK_IMAGE_MODELS[0];

    logger.debug('Generating image via OpenRouter', {
      context: 'OpenRouterImageProvider.generateImage',
      model,
      hasAspectRatio: !!params.aspectRatio,
      hasNegativePrompt: !!params.negativePrompt,
    });

    // Build the prompt — keep it clean, use image_config for structured params
    let prompt = params.prompt;
    if (params.negativePrompt) {
      prompt += `\n\nAvoid the following in the image: ${params.negativePrompt}`;
    }
    if (params.style) {
      prompt += `\n\nUse a ${params.style} artistic style.`;
    }

    // OpenRouter image generation uses the chat completions endpoint with
    // modalities ["image", "text"], or ["image"] for a model that outputs only
    // images (#639), and image_config for settings. What a model outputs is
    // known when this process has listed the image models (Fetch Models);
    // otherwise the request asks for both and, if OpenRouter answers a 4xx
    // that is not a refusal, asks once more for the image alone.
    const known = outputsByModel.get(model);
    const modalities = imageRequestModalities(known);
    logger.debug('Chose OpenRouter image request modalities', {
      context: 'OpenRouterImageProvider.generateImage',
      model,
      modalities,
      outputsKnown: known !== undefined,
    });
    const body: Record<string, unknown> = {
      model,
      messages: [
        { role: 'user', content: prompt },
      ],
      modalities,
    };

    // Build image_config for aspect ratio and quality/size settings
    const imageConfig: Record<string, string> = {};
    if (params.aspectRatio) {
      imageConfig.aspect_ratio = params.aspectRatio;
    }
    if (params.quality === 'hd') {
      imageConfig.image_size = '4K';
    }
    if (Object.keys(imageConfig).length > 0) {
      body.image_config = imageConfig;
    }

    const post = (requestBody: Record<string, unknown>) => fetch(`${OPENROUTER_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: openRouterHeaders(apiKey),
      body: JSON.stringify(requestBody),
      signal: callSignal('image'),
    });

    try {
      let response = await post(body);

      if (!response.ok) {
        const errorText = await response.text();
        const firstStatus = response.status;
        const mayBeImageOnly = known === undefined && modalities.length === 2
          && response.status >= 400 && response.status < 500 && response.status !== 401 && response.status !== 429
          && !isOpenRouterRefusalBody(errorText);
        if (!mayBeImageOnly) {
          logger.error('OpenRouter image generation API error', {
            context: 'OpenRouterImageProvider.generateImage',
            status: response.status,
            error: errorText,
            model,
            modalities,
          });
          throw httpError(response.status, errorText);
        }

        // Expected for a model whose outputs this process has not learned yet:
        // an image-only model rejects a request for text too. Not an error.
        logger.debug('Retrying OpenRouter image generation with image output only', {
          context: 'OpenRouterImageProvider.generateImage',
          model,
          firstStatus,
          firstError: errorText,
        });
        response = await post({ ...body, modalities: ['image'] });
        if (!response.ok) {
          const retryText = await response.text();
          logger.error('OpenRouter image generation API error (image output only)', {
            context: 'OpenRouterImageProvider.generateImage',
            status: response.status,
            error: retryText,
            model,
          });
          // The first answer explains the failure better unless the retry was refused.
          throw isOpenRouterRefusalBody(retryText) ? httpError(response.status, retryText) : httpError(firstStatus, errorText);
        }
        outputsByModel.set(model, ['image']);
        logger.debug('Remembered OpenRouter model as image-only', {
          context: 'OpenRouterImageProvider.generateImage',
          model,
        });
      }

      const data = await response.json();

      logger.debug('OpenRouter image generation raw response structure', {
        context: 'OpenRouterImageProvider.generateImage',
        model,
        choiceCount: data.choices?.length,
        hasImages: !!data.choices?.[0]?.message?.images,
        imageCount: data.choices?.[0]?.message?.images?.length,
        contentType: typeof data.choices?.[0]?.message?.content,
        contentIsArray: Array.isArray(data.choices?.[0]?.message?.content),
      });

      return await this.parseImageResponse(data);
    } catch (error) {
      logger.error('Failed to generate image via OpenRouter', {
        context: 'OpenRouterImageProvider.generateImage',
        model,
      }, error instanceof Error ? error : undefined);
      throw error;
    }
  }

  /**
   * Parse the OpenRouter chat completion response to extract images.
   *
   * OpenRouter returns images in the message.images[] array:
   *   message.images: [{ type: "image_url", image_url: { url: "data:image/png;base64,..." } }]
   *
   * Also handles fallback formats:
   * - Images in content array (multipart content)
   * - Inline data format (Gemini native passthrough)
   */
  private async parseImageResponse(data: any): Promise<ImageGenResponse> {
    const images: { data?: string; url?: string; mimeType?: string }[] = [];
    let textContent = '';

    const choices = data.choices || [];
    for (const choice of choices) {
      const message = choice.message;
      if (!message) continue;

      // Primary format: message.images[] array (OpenRouter documented format)
      if (Array.isArray(message.images)) {
        for (const img of message.images) {
          const url = img.image_url?.url || img.url;
          if (url) {
            this.extractImageFromUrl(url, images);
          }
        }
      }

      // Check for explicit refusal (e.g., OpenAI content policy)
      if (message.refusal) {
        textContent = message.refusal;
      }

      // Capture text content
      if (typeof message.content === 'string' && message.content) {
        textContent = message.content;
      }

      // Fallback: images embedded in content array
      if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part.type === 'image_url' && part.image_url?.url) {
            this.extractImageFromUrl(part.image_url.url, images);
          } else if (part.type === 'text' && part.text) {
            textContent = part.text;
          }
          // Handle inline_data format (Gemini native passthrough)
          const inlineData = part.inline_data || part.inlineData;
          if (inlineData?.data) {
            images.push({
              data: inlineData.data,
              mimeType: inlineData.mimeType || inlineData.mime_type || 'image/png',
            });
          }
        }
      }
    }

    if (images.length === 0) {
      logger.error('No images in OpenRouter response', {
        context: 'OpenRouterImageProvider.parseImageResponse',
        textContent: textContent.slice(0, 500),
        choiceCount: choices.length,
        messageKeys: choices[0]?.message ? Object.keys(choices[0].message) : [],
      });
      // Provide a concise error message; the model's full text goes to the log.
      // An image model that answers in words instead of a picture — an explicit
      // `refusal`, or prose with no image — has declined the commission: that
      // is a moderation refusal the host can reroute, not a transport failure.
      if (textContent) {
        const summary = textContent.length > 200
          ? textContent.slice(0, 200) + '...'
          : textContent;
        throw new ModerationRejectionError(
          `Model declined to generate an image: ${summary}`,
          undefined,
          summary,
          'qtap-plugin-openrouter',
        );
      }
      throw new Error('No images returned from OpenRouter API');
    }

    // An image answered by URL alone is downloaded: every consumer reads base64.
    for (const image of images) {
      if (!image.data && image.url) {
        const downloaded = await downloadImage(image.url, { label: 'OpenRouter' });
        image.data = downloaded.data;
        image.mimeType = downloaded.mimeType;
        delete image.url;
      }
    }

    logger.debug('Successfully parsed image response', {
      context: 'OpenRouterImageProvider.parseImageResponse',
      imageCount: images.length,
    });

    return {
      images,
      raw: data,
    };
  }

  /**
   * Extract image data from a URL (data URI or external URL)
   */
  private extractImageFromUrl(
    url: string,
    images: { data?: string; url?: string; mimeType?: string }[]
  ): void {
    const dataUriMatch = url.match(/^data:(image\/[^;]+);base64,(.+)$/);
    if (dataUriMatch) {
      images.push({
        data: dataUriMatch[2],
        mimeType: dataUriMatch[1],
      });
    } else {
      images.push({ url, mimeType: 'image/png' });
    }
  }

  async validateApiKey(apiKey: string): Promise<boolean> {
    try {
      await listOpenRouterModels(apiKey, 'keyCheck');
      return true;
    } catch (error) {
      logger.error('OpenRouter API key validation failed for image generation', {
        context: 'OpenRouterImageProvider.validateApiKey',
      }, error instanceof Error ? error : undefined);
      return false;
    }
  }

  /**
   * Get available image generation models.
   * Dynamically discovers models via the OpenRouter models API, asked for
   * image-output models (image-only ones included, #639), by checking each
   * model's architecture.output_modalities for "image" support.
   * Returns the static list if no API key is provided; with a key, throws on
   * transport failure or an empty result so the caller can fall back to
   * `supportedModels` and label the list as built-in rather than live.
   */
  async getAvailableModels(apiKey?: string): Promise<string[]> {
    if (!apiKey) {
      logger.debug('No API key provided, returning fallback image models', {
        context: 'OpenRouterImageProvider.getAvailableModels',
      });
      return [...FALLBACK_IMAGE_MODELS];
    }

    const imageModels = (await this.listImageModels(apiKey)).map((m) => m.id);

    if (imageModels.length === 0) {
      throw new Error('OpenRouter listed no image-output models for this API key');
    }

    logger.info('Discovered image generation models from OpenRouter API', {
      context: 'OpenRouterImageProvider.getAvailableModels',
      count: imageModels.length,
      models: imageModels.slice(0, 10),
    });
    return imageModels;
  }
}
