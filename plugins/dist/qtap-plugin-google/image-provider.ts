/**
 * Google Image Generation Provider Implementation for Quilltap Plugin
 *
 * Offers the Gemini image models, drawn through the :generateContent API
 * (gemini-2.5-flash-image, gemini-3-pro-image-preview).
 *
 * Google has shut Imagen down ("Imagen is shut down and no longer available
 * through the Gemini API", the Gemini API's image generation guide), so the
 * Imagen names are no longer offered (#629). A stored profile that still
 * names one is sent to the :predict API as before and fails with Google's
 * own message; it is never quietly moved to another model.
 */

import type {
  ImageProvider,
  ImageGenParams,
  ImageGenResponse,
} from '@quilltap/plugin-sdk';
import {
  callSignal,
  createPluginLogger,
  ModerationRejectionError,
  toModerationRejection,
} from '@quilltap/plugin-sdk/runtime';

const logger = createPluginLogger('qtap-plugin-google');

/** Gemini finish reasons that mean the image was withheld on safety grounds. */
const GEMINI_IMAGE_SAFETY_FINISH_REASONS = new Set(['IMAGE_SAFETY', 'SAFETY', 'PROHIBITED_CONTENT']);

/**
 * The error for a non-2xx answer from Google's image endpoints: a
 * `ModerationRejectionError` when the message is a safety refusal
 * (Responsible AI / safety filter), else a plain error with the message.
 * Deliberately not a bare "safety": a malformed `safety_settings` value is a
 * 400 about *our* request, and must not be read as a refusal.
 */
function googleImageError(message: string, status: number, reason: string | undefined): Error {
  const rejection = toModerationRejection(
    { message, status, code: reason },
    {
      pluginName: 'qtap-plugin-google',
      providerName: 'Google',
      phrases: ['responsible ai'],
      patterns: [/safety (filter|system|reasons?|policy)/i, /blocked\b.*\bsafety|\bsafety\b.*\bblocked/i],
    },
  );
  return rejection instanceof Error ? rejection : new Error(message);
}

/**
 * Models that use the Gemini generateContent API for image generation
 * These models require responseModalities: ["TEXT", "IMAGE"]
 */
const GEMINI_IMAGE_MODELS = [
  'gemini-2.5-flash-image',
  'gemini-3-pro-image-preview',
];

/**
 * The model a request that names none draws with: the first Gemini image
 * model of a key's live list (#629).
 */
const DEFAULT_IMAGE_MODEL = 'gemini-2.5-flash-image';

/**
 * Map the retired Imagen names a stored profile may still hold to the API
 * model IDs they were sent as, so such a profile fails with Google's answer
 * for that model.
 */
const IMAGEN_MODEL_MAP: Record<string, string> = {
  'imagen-4': 'imagen-4.0-generate-001',
  'imagen-4-fast': 'imagen-4.0-fast-generate-001',
};

export class GoogleImagenProvider implements ImageProvider {
  readonly provider = 'GOOGLE';
  readonly supportedModels = [...GEMINI_IMAGE_MODELS];

  /**
   * Check if a model uses the Gemini generateContent API.
   * Any gemini-* model routes here — live-fetched IDs (e.g.
   * gemini-2.0-flash-preview-image-generation) must not fall through to the
   * Imagen predict endpoint, which only serves imagen-* models.
   */
  private isGeminiImageModel(model: string): boolean {
    return (
      model.startsWith('gemini') ||
      GEMINI_IMAGE_MODELS.some(
        (m) => model === m || model.startsWith(`${m}-`) || model.includes(m)
      )
    );
  }

  async generateImage(
    params: ImageGenParams,
    apiKey: string
  ): Promise<ImageGenResponse> {
    const model = params.model ?? DEFAULT_IMAGE_MODEL;
    logger.debug('Google image generation model chosen', {
      context: 'GoogleImagenProvider.generateImage',
      model,
      named: params.model !== undefined,
    });
    // Route to the appropriate API based on model type
    if (this.isGeminiImageModel(model)) {
      return this.generateWithGemini(params, apiKey, model);
    } else {
      return this.generateWithImagen(params, apiKey, model);
    }
  }

  /**
   * Generate images using Gemini's generateContent API
   * Used for: gemini-2.5-flash-image, gemini-3-pro-image-preview (Nano Banana Pro)
   */
  private async generateWithGemini(
    params: ImageGenParams,
    apiKey: string,
    model: string
  ): Promise<ImageGenResponse> {
    const baseUrl = 'https://generativelanguage.googleapis.com/v1beta';
    const endpoint = `${baseUrl}/models/${model}:generateContent`;

    // Build request body for Gemini image generation
    const requestBody: Record<string, unknown> = {
      contents: [
        {
          parts: [{ text: params.prompt }],
        },
      ],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
      },
    };

    // Add image configuration if aspect ratio or size specified
    const imageConfig: Record<string, string> = {};
    if (params.aspectRatio) {
      imageConfig.aspectRatio = params.aspectRatio;
    }

    // Extended params for size/resolution
    const extendedParams = params as ImageGenParams & {
      imageSize?: string;
      seed?: number;
    };
    if (extendedParams.imageSize) {
      imageConfig.imageSize = extendedParams.imageSize;
    }

    if (Object.keys(imageConfig).length > 0) {
      (requestBody.generationConfig as Record<string, unknown>).imageConfig =
        imageConfig;
    }
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: callSignal('image'),
    });

    if (!response.ok) {
      const error = await response.json();
      logger.error('Gemini API error', {
        context: 'GoogleImagenProvider.generateWithGemini',
        status: response.status,
        errorMessage: error.error?.message,
      });
      const message = error.error?.message || `Gemini API error: ${response.status}`;
      throw googleImageError(message, response.status, error.error?.status);
    }

    const data = await response.json();

    // Extract images from Gemini response format
    // Response: { candidates: [{ content: { parts: [{ text?, inlineData: { mimeType, data } }] } }] }
    const images: { data: string; mimeType: string }[] = [];
    let textResponse = '';

    const candidate = data.candidates?.[0];
    if (candidate?.content?.parts) {
      for (const part of candidate.content.parts) {
        if (part.inlineData) {
          images.push({
            data: part.inlineData.data,
            mimeType: part.inlineData.mimeType || 'image/png',
          });
        } else if (part.text) {
          textResponse = part.text;
        }
      }
    }
    if (images.length === 0) {
      // A safety stop: the candidate was withheld (`finishReason`), or the
      // prompt itself was blocked before any candidate was made
      // (`promptFeedback.blockReason`). Either is a moderation refusal the
      // host can reroute, not an ordinary failure.
      const finishReason: string | undefined = candidate?.finishReason;
      const blockReason: string | undefined = data.promptFeedback?.blockReason;
      if ((finishReason && GEMINI_IMAGE_SAFETY_FINISH_REASONS.has(finishReason)) || blockReason) {
        const reason = blockReason || finishReason!;
        logger.warn('Gemini withheld the image on safety grounds', {
          context: 'GoogleImagenProvider.generateWithGemini',
          finishReason,
          blockReason,
        });
        throw new ModerationRejectionError(
          `Gemini declined to generate this image (${reason})${textResponse ? `: ${textResponse}` : ''}`,
          undefined,
          reason,
          'qtap-plugin-google',
        );
      }
      throw new Error(
        textResponse || 'No images returned from Gemini API'
      );
    }

    return {
      images,
      raw: data,
    };
  }

  /**
   * Generate images using Imagen's predict API
   * Reached only by a stored profile that names a retired Imagen model
   * (imagen-4, imagen-4-fast) or another non-Gemini name; Google answers it.
   */
  private async generateWithImagen(
    params: ImageGenParams,
    apiKey: string,
    model: string
  ): Promise<ImageGenResponse> {
    const baseUrl = 'https://generativelanguage.googleapis.com/v1beta';
    // Map user-friendly model name to actual API model ID
    const apiModelId = IMAGEN_MODEL_MAP[model] || model;
    const endpoint = `${baseUrl}/models/${apiModelId}:predict`;

    const requestBody: Record<string, unknown> = {
      instances: [
        {
          prompt: params.prompt,
        },
      ],
      parameters: {
        sampleCount: params.n ?? 1,
      },
    };

    // Add optional parameters
    if (params.aspectRatio) {
      (requestBody.parameters as Record<string, unknown>).aspectRatio =
        params.aspectRatio;
    }

    // Seed parameter is provider-specific
    const extendedParams = params as ImageGenParams & { seed?: number };
    if (extendedParams.seed !== undefined) {
      (requestBody.parameters as Record<string, unknown>).seed =
        extendedParams.seed;
    }
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: callSignal('image'),
    });

    if (!response.ok) {
      const error = await response.json();
      logger.error('Google Imagen API error', {
        context: 'GoogleImagenProvider.generateWithImagen',
        status: response.status,
        errorMessage: error.error?.message,
      });
      const message = error.error?.message || `Google Imagen API error: ${response.status}`;
      throw googleImageError(message, response.status, error.error?.status);
    }

    const data = await response.json();
    const predictions = (data.predictions ?? []) as Array<Record<string, any>>;
    const usable = predictions.filter(
      (pred) => typeof pred.bytesBase64Encoded === 'string' && pred.bytesBase64Encoded.length > 0
    );

    // Imagen's :predict API returns HTTP 200 with an empty `predictions`
    // array (or predictions carrying `raiFilteredReason` and no image bytes)
    // when the safety filter rejects the prompt. Surface that as a typed
    // moderation rejection so the host's Concierge can fall back to an
    // uncensored profile instead of bailing silently.
    if (usable.length === 0) {
      const filterReason =
        predictions.find((p) => typeof p.raiFilteredReason === 'string')?.raiFilteredReason
        ?? data.raiFilteredReason
        ?? data.filteredReason
        ?? null;
      logger.warn('Google Imagen returned no usable images (likely safety filter)', {
        context: 'GoogleImagenProvider.generateWithImagen',
        predictionCount: predictions.length,
        filterReason,
      });
      throw new ModerationRejectionError(
        `Google Imagen rejected prompt by content policy${filterReason ? `: ${filterReason}` : ''}`,
        undefined,
        filterReason ?? undefined,
        'qtap-plugin-google',
      );
    }

    return {
      images: usable.map((pred) => ({
        data: pred.bytesBase64Encoded,
        mimeType: pred.mimeType || 'image/png',
      })),
      raw: data,
    };
  }

  async validateApiKey(apiKey: string): Promise<boolean> {
    try {
      // Validate the API key by calling the models list endpoint
      const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
        method: 'GET',
        headers: {
          'x-goog-api-key': apiKey,
        },
        signal: callSignal('keyCheck'),
      });

      const isValid = response.ok;
      return isValid;
    } catch (error) {
      logger.error('Google API key validation failed for image generation', {
        context: 'GoogleImagenProvider.validateApiKey',
      }, error instanceof Error ? error : undefined);
      return false;
    }
  }

  /**
   * List image-generation models.
   *
   * Without an API key this is the curated static list (friendly names).
   * With a key, the Gemini API's models list is paged through and filtered to
   * entries that genuinely produce images: imagen-* models exposing the
   * `predict` method, and gemini models with "image" in their ID exposing
   * `generateContent` (image-output Gemini variants carry it in the name).
   * Video models (veo-*) and text-only models never match. Throws on
   * transport failure or an empty result so the caller can fall back to
   * `supportedModels` and label the list as built-in rather than live.
   */
  async getAvailableModels(apiKey?: string): Promise<string[]> {
    if (!apiKey) {
      return [...this.supportedModels];
    }

    const imageModels: string[] = [];
    let pageToken: string | undefined;
    do {
      const url = new URL('https://generativelanguage.googleapis.com/v1beta/models');
      url.searchParams.set('pageSize', '1000');
      if (pageToken) {
        url.searchParams.set('pageToken', pageToken);
      }
      const response = await fetch(url.toString(), {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
        signal: callSignal('modelList'),
      });
      if (!response.ok) {
        throw new Error(`Google models list failed: HTTP ${response.status}`);
      }
      const data = (await response.json()) as {
        models?: { name?: string; supportedGenerationMethods?: string[] }[];
        nextPageToken?: string;
      };
      for (const model of data.models ?? []) {
        const id = (model.name ?? '').replace(/^models\//, '');
        if (!id) continue;
        const methods = model.supportedGenerationMethods ?? [];
        const isImagen = id.startsWith('imagen-') && methods.includes('predict');
        const isGeminiImage =
          id.startsWith('gemini') && id.includes('image') && methods.includes('generateContent');
        if (isImagen || isGeminiImage) {
          imageModels.push(id);
        }
      }
      pageToken = data.nextPageToken;
    } while (pageToken);

    if (imageModels.length === 0) {
      throw new Error('Google models list contained no image-generation models for this API key');
    }

    imageModels.sort();
    logger.debug('Discovered Google image-generation models', {
      context: 'GoogleImagenProvider.getAvailableModels',
      count: imageModels.length,
    });
    return imageModels;
  }
}
