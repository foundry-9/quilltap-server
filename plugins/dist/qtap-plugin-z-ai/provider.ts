/**
 * Z.AI Provider Implementation for Quilltap Plugin
 *
 * Provides chat completion functionality using Z.AI's OpenAI-compatible
 * Chat Completions API at https://api.z.ai/api/paas/v4.
 * Supports the GLM family of models including text, vision, tool use,
 * and native web search via Z.AI's web_search tool.
 */

import type { AttachmentResults, LLMMessage, LLMParams } from '@quilltap/plugin-sdk';
import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';
import {
  OpenAICompatibleProvider,
  type ChatContentPart,
  type OpenAICompatibleRequest,
} from '@quilltap/plugin-sdk/openai-compatible';
import { STATIC_CHAT_MODEL_IDS, IMAGE_GEN_MODEL_PATTERN } from './models';
import manifest from './manifest.json';

const logger = createPluginLogger('qtap-plugin-z-ai');

/**
 * The most `max_tokens` Z.AI's API accepts on any model — it answers 400
 * "The max_tokens parameter is illegal" above this. Declared once, in the
 * manifest (`providerConfig.maxOutputTokens`), where the host's startup check
 * reads it too.
 */
const MAX_OUTPUT_TOKENS: number = manifest.providerConfig.maxOutputTokens;

/** Clamp a requested output budget to what Z.AI accepts. */
export function clampMaxTokens(requested: number | undefined, model: string): number {
  const wanted = requested ?? 4096;
  if (wanted <= MAX_OUTPUT_TOKENS) return wanted;
  logger.debug('Clamped max_tokens to the Z.AI ceiling', {
    context: 'ZAIProvider.clampMaxTokens',
    model,
    requested: wanted,
    ceiling: MAX_OUTPUT_TOKENS,
  });
  return MAX_OUTPUT_TOKENS;
}

const Z_AI_SUPPORTED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
];

// Keys in LLMParams.profileParameters that are forwarded verbatim to the Z.AI
// request body. Allow-listed so a misconfigured profile can't override model,
// messages, stream, etc. See https://docs.z.ai — `thinking` toggles reasoning
// on GLM-4.6V / GLM-4.5 family; `do_sample` disables sampling entirely;
// `reasoning_effort` dials back thinking effort on glm-5.2-and-newer (gated
// in normalizeProfileParam — Z.AI only honors it on those models).
const Z_AI_PROFILE_PARAM_ALLOWLIST = ['thinking', 'do_sample', 'reasoning_effort'] as const;

// reasoning_effort is a GLM-5.2-and-newer capability. Parse the
// major[.minor] generation from the model id and compare against 5.2.
// Accepts glm-5.2, glm-5.3, glm-6, glm-5.2-0626, etc.; rejects glm-5.1,
// glm-5, glm-5-turbo, glm-4.x, and the glm-Nv vision family. Parsing the
// numeric generation (rather than matching a fixed id) survives Z.AI
// revisioning the id or shipping a newer generation without a code change.
export function supportsReasoningEffort(model: string): boolean {
  const m = /^glm-(\d+)(?:\.(\d+))?/i.exec(model.trim().toLowerCase());
  if (!m) return false;
  // Exclude the vision family (e.g. glm-5v-turbo): a 'v' immediately
  // follows the major number with no decimal point.
  if (/^glm-\d+v/i.test(model.trim())) return false;
  const major = Number(m[1]);
  const minor = m[2] !== undefined ? Number(m[2]) : 0;
  if (major > 5) return true;          // glm-6+, glm-7, …
  if (major < 5) return false;         // glm-4.x and below
  return minor >= 2;                   // glm-5.2, glm-5.3, … (not 5.1, 5, 5-turbo)
}

/**
 * Models that always think and refuse to be told otherwise. Z.AI answers 400
 * "This model always engages in thinking and cannot be disabled; please use
 * low, high, or max" to `thinking: { type: 'disabled' }` or
 * `reasoning_effort: 'minimal'` on these. Since 2026-12-18 that includes
 * glm-5.3-flash (dated revisions too), which a profile set to Disabled or
 * Minimal had been calling without trouble. Every cheap-LLM task through such
 * a profile failed, so the plugin sends what the model accepts instead of
 * failing the call: no `thinking` override, and `low` for `minimal`.
 */
const ALWAYS_THINKING_MODEL_PATTERN = /^glm-5\.3-flash(?:-|$)/i;

export function alwaysThinks(model: string): boolean {
  return ALWAYS_THINKING_MODEL_PATTERN.test(model.trim());
}

/**
 * Remove the requests an always-thinking model refuses (see `alwaysThinks`):
 * a disabled `thinking` is dropped and a `minimal` effort becomes `low`, the
 * lowest it accepts. Runs on the normalized body, after the profile params.
 */
export function coerceAlwaysThinking(body: Record<string, unknown>, model: string): void {
  if (!alwaysThinks(model)) return;
  const thinking = body.thinking as { type?: string } | undefined;
  if (thinking?.type === 'disabled') {
    delete body.thinking;
    logger.debug('Dropped thinking: disabled for a model that always thinks', {
      context: 'ZAIProvider.coerceAlwaysThinking',
      model,
    });
  }
  if (body.reasoning_effort === 'minimal') {
    body.reasoning_effort = 'low';
    logger.debug('Raised reasoning_effort minimal to low for a model that always thinks', {
      context: 'ZAIProvider.coerceAlwaysThinking',
      model,
    });
  }
}

/**
 * Z.AI's end-user identifier is `user_id` (6–128 characters), not OpenAI's
 * `user` — until 1.1.35 the plugin sent `user`, which Z.AI's schema does not
 * list, so the per-character cache key never reached the provider. A key
 * outside the documented length is omitted rather than risking a 400.
 * See https://docs.z.ai/api-reference/llm/chat-completion.
 */
export function zaiUserId(cacheKey: string | undefined): string | undefined {
  if (typeof cacheKey !== 'string') return undefined;
  if (cacheKey.length < 6 || cacheKey.length > 128) return undefined;
  return cacheKey;
}

/**
 * The Z.AI web_search tool. Z.AI-specific: it rides in the tools array beside
 * ordinary function tools. See https://docs.z.ai/guides/tools/web-search
 */
function webSearchTool(): Record<string, unknown> {
  return {
    type: 'web_search',
    web_search: {
      enable: 'True',
      search_engine: 'search-prime',
      search_result: 'True',
    },
  };
}

/**
 * Z.AI's chat provider, on the SDK's OpenAICompatibleProvider: the base
 * class owns the client, the one stream loop, sendMessage and the key check.
 * What is Z.AI's own is the request body (the max-token ceiling, the web
 * search tool, `user_id`, the thinking and reasoning-effort params), image
 * attachments, `reasoning_content` streamed as thinking and sent back on a
 * tool-call turn, and a model list that unions the static catalog.
 */
export class ZAIProvider extends OpenAICompatibleProvider {
  override readonly supportsFileAttachments = true;
  override readonly supportedMimeTypes = Z_AI_SUPPORTED_MIME_TYPES;
  override readonly supportsWebSearch = true;

  constructor() {
    super({
      baseUrl: 'https://api.z.ai/api/paas/v4',
      providerName: 'Z.AI',
      requireApiKey: true,
      attachmentErrorMessage: `Z.AI accepts image attachments only (${Z_AI_SUPPORTED_MIME_TYPES.join(', ')})`,
    });
  }

  /**
   * GLM reasoning streams as `reasoning_content` (the same field name as
   * DeepSeek) when thinking is on. The host treats it as DISPLAY-ONLY.
   */
  protected override readonly reasoningFields = ['reasoning_content'];

  /**
   * The final stream chunk always carries usage, the raw usage and a raw
   * response with the finish reason, as this plugin's own loop did.
   */
  protected override readonly completeFinalChunk = true;

  protected override readonly profileParamAllowlist = Z_AI_PROFILE_PARAM_ALLOWLIST;

  protected override normalizeProfileParam(key: string, value: unknown, params: LLMParams): unknown | undefined {
    // `reasoning_effort` is only honored by glm-5.2-and-newer; never
    // forward it to a model that ignores it (or worse, errors on it).
    if (key === 'reasoning_effort' && !supportsReasoningEffort(params.model)) {
      return undefined;
    }
    // The schema-driven editor stores `thinking` as a flat string
    // ("enabled" / "disabled"); Z.AI's wire shape is `{ type: ... }`
    // (https://docs.z.ai/guides/llm/glm-4.6). Pre-existing profiles that
    // already stored the object form continue to work unchanged.
    if (key === 'thinking' && typeof value === 'string') {
      return { type: value };
    }
    return value;
  }

  /**
   * GLM thinking-mode parity with DeepSeek: when an assistant turn carries
   * tool calls, echo the model's own current-turn `reasoning_content` back so
   * the continuation call keeps a coherent chain. Harmless when thinking is
   * off (the field is simply absent).
   */
  protected override assistantWireMessage(msg: LLMMessage, wire: Record<string, unknown>): Record<string, unknown> {
    return msg.reasoningContent ? { ...wire, reasoning_content: msg.reasoningContent } : wire;
  }

  /**
   * A user message's content with any image attachments.
   *
   * The plugin deliberately does NOT keep its own list of which GLM models
   * read pictures. It kept one until 1.1.24, matching only ids with a `v`
   * immediately after the generation (`glm-4.6v`, `glm-5v`) — and `glm-5.3-flash`
   * reads images without one, so every attachment sent to it was dropped with
   * "does not support image input" while the host had already asserted the
   * opposite. That is bug 91's shape exactly, and the fix is bug 91's fix: one
   * question, one answer. The host has already made the call — a connection
   * profile only carries image attachments this far when its
   * `supportsImageUpload` flag is set, and when it isn't, the describe-fallback
   * has replaced the bytes with text long before the request is built. So an
   * attachment arriving here means the operator has asserted this model reads
   * images, and the plugin's job is to send it. The bytes win over a URL, and
   * only an absolute http(s) URL is sent (bug 174).
   */
  protected override userWireContent(msg: LLMMessage, results: AttachmentResults): string | ChatContentPart[] {
    return this.imageContentParts(
      msg,
      results,
      this.supportedMimeTypes,
      (mimeType) => `Unsupported file type: ${mimeType}. Z.AI supports: ${this.supportedMimeTypes.join(', ')}`
    );
  }

  /** The request body, streaming or not, and what became of the attachments. */
  protected override buildRequest(params: LLMParams, stream: boolean): OpenAICompatibleRequest {
    const attachmentResults: AttachmentResults = { sent: [], failed: [] };
    const body: Record<string, unknown> = {
      model: params.model,
      messages: this.wireMessages(params.messages, attachmentResults),
      temperature: params.temperature ?? 0.7,
      max_tokens: clampMaxTokens(params.maxTokens, params.model),
      top_p: params.topP ?? 1,
      stream,
    };
    if (stream) body.stream_options = { include_usage: true };

    if (params.stop) {
      body.stop = params.stop;
    }

    const tools: unknown[] = [];
    if (params.webSearchEnabled) {
      tools.push(webSearchTool());
    }
    if (params.tools && params.tools.length > 0) {
      tools.push(...params.tools);
    }
    if (tools.length > 0) {
      body.tools = tools;
      if (params.toolChoice) body.tool_choice = params.toolChoice;
    }

    this.applyResponseFormat(body, params);

    const userId = zaiUserId(params.cacheKey);
    if (userId) body.user_id = userId;

    this.applyProfileParams(body, params);
    coerceAlwaysThinking(body, params.model);

    // Default to `high` reasoning effort on glm-5.2-and-newer unless thinking
    // is explicitly disabled and no explicit effort was set. GLM-5.2 thinks
    // compulsorily — the `thinking` field defaults to enabled server-side, so
    // a profile left at "(model default)" still thinks, and that is exactly
    // the config that burns output tokens at the API's `max` default. We
    // therefore apply `high` whenever thinking is NOT explicitly disabled
    // (not only when it is explicitly enabled). Read `body.thinking` AFTER the
    // profile params so we see the normalized `{ type }` shape.
    if (supportsReasoningEffort(params.model) && body.reasoning_effort === undefined) {
      const thinkingDisabled = (body.thinking as { type?: string } | undefined)?.type === 'disabled';
      if (!thinkingDisabled) {
        body.reasoning_effort = 'high';
      }
    }

    logger.debug('Z.AI request body built', {
      context: 'ZAIProvider.buildRequest',
      model: params.model,
      stream,
      webSearch: params.webSearchEnabled === true,
      reasoningEffort: body.reasoning_effort,
    });
    return { body, attachmentResults };
  }

  /**
   * Z.AI's /models endpoint doesn't always list vision-capable models
   * (e.g. glm-4.5v, glm-4.6v family). Union the API list with our static
   * chat-model catalog, filtering image-generation IDs, which are owned by
   * the image provider.
   *
   * The base class answers `[]` when the list cannot be fetched, and so does
   * this: the host saves a list as all that Z.AI offers, so the catalog alone
   * would remove the saved models it does not name (#1086).
   */
  override async getAvailableModels(apiKey: string): Promise<string[]> {
    const listed = await super.getAvailableModels(apiKey);
    if (listed.length === 0) {
      logger.debug('Z.AI listed no models; static catalog not added', {
        context: 'ZAIProvider.getAvailableModels',
      });
      return [];
    }
    const merged = new Set<string>(listed.filter((id) => !IMAGE_GEN_MODEL_PATTERN.test(id)));
    for (const id of STATIC_CHAT_MODEL_IDS) merged.add(id);
    return Array.from(merged).sort();
  }
}
