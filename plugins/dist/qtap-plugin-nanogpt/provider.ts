/**
 * NanoGPT Provider Implementation for Quilltap Plugin
 *
 * Extends the SDK's OpenAICompatibleProvider (the lent
 * `@quilltap/plugin-sdk/openai-compatible`) to talk to NanoGPT's
 * OpenAI-compatible Chat Completions API at https://api.nano-gpt.com/api/v1.
 *
 * NanoGPT is a router: one endpoint fronts hundreds of upstream models
 * (OpenAI, Anthropic, Google, open-weight hosts). The base class owns the
 * client, the one stream loop, sendMessage and getAvailableModels. What is
 * NanoGPT's own, through the base class's hooks:
 *
 *   - Forward function tools and tool_choice
 *   - Forward response_format (JSON mode / JSON Schema)
 *   - Surface reasoning deltas from the many reasoning models NanoGPT
 *     routes — the main endpoint carries them in `delta.reasoning` /
 *     `message.reasoning`, with `reasoning_content` kept as a fallback for
 *     upstreams that speak the legacy dialect — display-only
 *   - Suppress the gateway's occasional verbatim echo of the answer down
 *     the reasoning channel (routing-dependent; would repeat the reply
 *     under a thinking fold)
 *   - Accumulate streamed tool-call fragments
 *   - Opt into NanoGPT's explicit prompt caching (the body-level
 *     `promptCaching` helper; Anthropic-routed models) when the profile
 *     enables it, and normalize cache usage from both dialects NanoGPT
 *     reports (Anthropic-style `cache_read_input_tokens` /
 *     `cache_creation_input_tokens`, OpenAI-style
 *     `prompt_tokens_details.cached_tokens` from implicit caching) —
 *     cache reads are excluded from prompt/total per the house rule
 *   - Ask for NanoGPT's own web search (the body-level `web_search` object)
 *     when the profile has native web search switched on, with the search
 *     engine and depth the profile names
 *
 * A mid-stream failure arrives as a chunk carrying a top-level `error`
 * object; the OpenAI SDK's stream reader already throws on that, so the
 * turn fails with NanoGPT's own message rather than ending quietly.
 */

import type { AttachmentResults, LLMMessage, LLMParams } from '@quilltap/plugin-sdk';
import {
  OpenAICompatibleProvider,
  type ChatCompletionUsage,
  type ChatContentPart,
  type OpenAICompatibleProviderConfig,
  type OpenAICompatibleRequest,
} from '@quilltap/plugin-sdk/openai-compatible';
import { NANOGPT_BASE_URL, STATIC_IMAGE_MODEL_IDS } from './models';
import { validateNanoGPTApiKey } from './api-key';

/**
 * Image MIME types NanoGPT will forward to a routed vision model. This is the
 * single source of truth: `index.ts` imports it for
 * `attachmentSupport.supportedMimeTypes`, so the declaration the plugin
 * registry reads cannot drift from what the wire actually carries.
 */
export const NANOGPT_SUPPORTED_IMAGE_MIME_TYPES: string[] = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
];

// NanoGPT-specific profile parameters forwarded verbatim into the request
// body. Allow-listed so a misconfigured profile cannot override model,
// messages, stream, etc. These are the sampling controls NanoGPT documents
// for its chat route, plus `reasoning_effort`; a route that has no use for
// one ignores it.
const NANOGPT_PROFILE_PARAM_ALLOWLIST = [
  'frequency_penalty',
  'presence_penalty',
  'repetition_penalty',
  'top_k',
  'min_p',
  'seed',
  'logprobs',
  'top_logprobs',
  'reasoning_effort',
] as const;

/**
 * The search engines the profile editor offers for NanoGPT's web search.
 * `native` is the routed model's own search (GPT-5 and later, Claude 4 and
 * later, Gemini 3 and later, Grok 4.20 and later); the rest are engines
 * NanoGPT runs on the model's behalf. Blank leaves the choice to NanoGPT.
 */
export const NANOGPT_WEB_SEARCH_PROVIDERS = [
  'native',
  'linkup',
  'tavily',
  'brave',
  'exa',
  'kagi',
  'perplexity',
] as const;

/** The engines that take `depth: "deep"`; the others have a single depth. */
const DEEP_SEARCH_PROVIDERS: readonly string[] = ['linkup', 'tavily', 'brave'];

/**
 * NanoGPT's `web_search` request object for a profile, from its
 * `webSearchProvider` and `webSearchDepth` options. A deep search is only
 * asked of an engine that has one (or of NanoGPT's own pick, when no engine
 * is named); a value the editor does not offer is dropped.
 */
export function buildWebSearchOption(
  profileParameters: Record<string, unknown> | undefined
): { enabled: true; provider?: string; depth?: 'deep' } {
  const option: { enabled: true; provider?: string; depth?: 'deep' } = { enabled: true };
  const provider = profileParameters?.webSearchProvider;
  if (typeof provider === 'string' && (NANOGPT_WEB_SEARCH_PROVIDERS as readonly string[]).includes(provider)) {
    option.provider = provider;
  }
  if (
    profileParameters?.webSearchDepth === 'deep' &&
    (option.provider === undefined || DEEP_SEARCH_PROVIDERS.includes(option.provider))
  ) {
    option.depth = 'deep';
  }
  return option;
}

/**
 * The last message index eligible for NanoGPT's automatic cache boundaries:
 * the one before the newest user line (the last `user` message — a
 * multi-character `[Name]` prefill may follow it), which carries the turn's
 * trailing sections and never recurs. None in a tool loop (a tool result
 * after the newest user line, which every later step repeats) or when there
 * is nothing before it. Zero-based over the whole array, system included.
 */
export function promptCacheCutIndex(messages: ReadonlyArray<{ role?: string }>): number | undefined {
  let latestUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') { latestUser = i; break; }
  }
  if (latestUser < 1) return undefined;
  if (messages.slice(latestUser + 1).some((m) => m?.role === 'tool')) return undefined;
  return latestUser - 1;
}

export class NanoGPTProvider extends OpenAICompatibleProvider {
  override readonly supportsWebSearch = true;

  constructor(config?: Partial<OpenAICompatibleProviderConfig>) {
    super({
      baseUrl: config?.baseUrl ?? NANOGPT_BASE_URL,
      providerName: config?.providerName ?? 'NanoGPT',
      requireApiKey: config?.requireApiKey ?? true,
      attachmentErrorMessage:
        config?.attachmentErrorMessage ??
        'NanoGPT forwards images only for image MIME types NanoGPT accepts.',
    });
  }

  /**
   * NanoGPT's model listing answers 200 for any key, so the base class's
   * list-the-models check would pass a typo. Ask a route that reads the key.
   */
  override async validateApiKey(apiKey: string): Promise<boolean> {
    return validateNanoGPTApiKey(apiKey, this.baseUrl);
  }

  /**
   * NanoGPT's main endpoint streams reasoning as `reasoning`;
   * `reasoning_content` is the legacy dialect some routed upstreams still
   * speak. Display only: reasoning is never sent back to NanoGPT.
   */
  protected override readonly reasoningFields = ['reasoning', 'reasoning_content'];

  /**
   * The gateway sometimes (routing-dependent) echoes the whole answer down the
   * reasoning channel after the content; committing that would repeat the
   * reply under a thinking fold.
   */
  protected override readonly dropsReasoningEcho = true;

  /**
   * The final stream chunk always carries usage, the raw usage and a raw
   * response with the finish reason, as this plugin's own loop did.
   */
  protected override readonly completeFinalChunk = true;

  protected override readonly profileParamAllowlist = NANOGPT_PROFILE_PARAM_ALLOWLIST;

  /**
   * Cache reads in both dialects the gateway reports: Anthropic-style
   * `cache_read_input_tokens` from explicit caching, else OpenAI-style
   * `prompt_tokens_details.cached_tokens` from implicit caching. NanoGPT
   * folds them into `prompt_tokens`, OpenAI-style.
   */
  protected override cacheReadsFrom(usage: ChatCompletionUsage): number {
    const read = usage.cache_read_input_tokens;
    return typeof read === 'number' ? read : (usage.prompt_tokens_details?.cached_tokens ?? 0);
  }

  /** Cache writes, Anthropic-style, from explicit caching. */
  protected override cacheWritesFrom(usage: ChatCompletionUsage): number {
    const written = usage.cache_creation_input_tokens;
    return typeof written === 'number' ? written : 0;
  }

  /**
   * A user message's content, as a plain string when there are no
   * attachments and as an OpenAI content-part array when there are.
   *
   * NanoGPT is a router fronting hundreds of upstream models, so the plugin
   * deliberately does NOT keep its own list of which ones read pictures — it
   * would be stale within the week. The host has already made that call: a
   * connection profile only carries image attachments this far when its
   * `supportsImageUpload` flag is set, and when it isn't, the describe-fallback
   * has replaced the bytes with text long before the request is built. So an
   * attachment arriving here means the operator has asserted this model reads
   * images, and the plugin's job is to send it (bug 91: the bytes used to be
   * dropped silently). The bytes win over a URL, and only an absolute http(s)
   * URL is sent (bug 174).
   */
  protected override userWireContent(msg: LLMMessage, results: AttachmentResults): string | ChatContentPart[] {
    return this.imageContentParts(
      msg,
      results,
      NANOGPT_SUPPORTED_IMAGE_MIME_TYPES,
      (mimeType) =>
        `Unsupported file type: ${mimeType}. NanoGPT forwards images only (${NANOGPT_SUPPORTED_IMAGE_MIME_TYPES.join(', ')}).`
    );
  }

  /**
   * The request body and the attachment ledger the message mapping produced,
   * so the response reports what actually went on the wire rather than the
   * base class's blanket "all attachments failed".
   */
  protected override buildRequest(params: LLMParams, stream: boolean): OpenAICompatibleRequest {
    const attachmentResults: AttachmentResults = { sent: [], failed: [] };
    const messages = this.wireMessages(params.messages, attachmentResults);
    const body: Record<string, unknown> = {
      model: params.model,
      messages,
      temperature: params.temperature ?? 0.7,
      max_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stream,
    };

    if (stream) body.stream_options = { include_usage: true };
    if (params.stop) body.stop = params.stop;

    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools;
      body.tool_choice = params.toolChoice ?? 'auto';
    }

    this.applyResponseFormat(body, params);

    if (typeof params.cacheKey === 'string' && params.cacheKey.length > 0) {
      body.user = params.cacheKey;
    }

    // Explicit prompt caching (profile opt-in). NanoGPT's body-level helper
    // auto-places cache_control breakpoints for Anthropic-routed models;
    // other routes ignore it (OpenAI/Gemini upstreams already cache
    // implicitly, no flag needed). The two keys below are consumed here,
    // not allowlisted, so they never leak into the request verbatim.
    //
    // Where NanoGPT puts its automatic boundaries is unspecified, so cap them
    // with `cutAfterMessageIndex` (the last message eligible for one): the
    // message before the newest user line (promptCacheCutIndex). That line
    // is wrapped in the turn's trailing sections, which the next turn never
    // repeats — a breakpoint there is a write nobody reads.
    if (params.profileParameters?.enablePromptCaching === true) {
      const ttl = params.profileParameters.cacheTTL === '1h' ? '1h' : '5m';
      const cutAfterMessageIndex = promptCacheCutIndex(messages as Array<{ role?: string }>);
      body.promptCaching = {
        enabled: true,
        ttl,
        ...(cutAfterMessageIndex !== undefined ? { cutAfterMessageIndex } : {}),
      };
      this.logger.debug('NanoGPT prompt caching requested', {
        context: 'NanoGPTProvider.buildRequest',
        model: params.model,
        ttl,
        cutAfterMessageIndex,
      });
    }

    // NanoGPT's own web search (profile opt-in: "Use provider native web
    // search"). Billed per search on top of the tokens. Like the caching keys
    // above, the two option keys are consumed here and never allowlisted.
    if (params.webSearchEnabled) {
      const webSearch = buildWebSearchOption(params.profileParameters);
      body.web_search = webSearch;
      this.logger.debug('NanoGPT web search requested', {
        context: 'NanoGPTProvider.buildRequest',
        model: params.model,
        provider: webSearch.provider ?? '(NanoGPT default)',
        depth: webSearch.depth ?? 'standard',
      });
    }

    this.applyProfileParams(body, params);
    return { body, attachmentResults };
  }

  /**
   * The live chat-model list, less the curated image models should they ever
   * leak into it. `defineProvider` adds the static chat catalog.
   */
  override async getAvailableModels(apiKey: string): Promise<string[]> {
    const listed = await super.getAvailableModels(apiKey);
    const imageIds = new Set<string>(STATIC_IMAGE_MODEL_IDS);
    return listed.filter((id) => !imageIds.has(id));
  }
}
