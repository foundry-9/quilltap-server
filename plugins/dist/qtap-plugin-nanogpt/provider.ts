/**
 * NanoGPT Provider Implementation for Quilltap Plugin
 *
 * Extends the shared OpenAICompatibleProvider base class from
 * @quilltap/plugin-utils to talk to NanoGPT's OpenAI-compatible
 * Chat Completions API at https://api.nano-gpt.com/api/v1.
 *
 * NanoGPT is a router: one endpoint fronts hundreds of upstream models
 * (OpenAI, Anthropic, Google, open-weight hosts). The base class already
 * handles message normalization, the OpenAI SDK client, validateApiKey, and
 * getAvailableModels. We override sendMessage / streamMessage to:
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

import OpenAI from 'openai';
import {
  OpenAICompatibleProvider,
  type OpenAICompatibleProviderConfig,
} from '@quilltap/plugin-utils/openai-compatible';
import type {
  LLMParams,
  LLMResponse,
  StreamChunk,
  LLMMessage,
  FileAttachment,
} from './types';
import { NANOGPT_BASE_URL } from './models';
import { validateNanoGPTApiKey } from './api-key';

/** One part of an OpenAI-style multimodal `content` array. */
type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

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

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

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
 * Usage as NanoGPT actually reports it. The gateway normalizes most routes
 * to the OpenAI shape (`prompt_tokens_details.cached_tokens` on implicit
 * cache hits), but Anthropic-routed explicit caching surfaces the
 * Anthropic-style counters alongside the standard fields.
 */
interface NanoGPTUsage extends OpenAI.CompletionUsage {
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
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
   * The bytes win whenever there are any. A URL is used only when it is one the
   * provider can actually fetch: an absolute http(s) address. Preferring `url`
   * sent the host's server-relative path for a vault image straight to the
   * provider, which answered "messages[0].content[0].file must contain at least
   * one of file_id, file_url, or file_data" and failed the turn (bug 174).
   */
  private attachmentToImageUrl(attachment: FileAttachment): string | null {
    if (attachment.data) return `data:${attachment.mimeType};base64,${attachment.data}`;
    if (attachment.url && /^https?:\/\//i.test(attachment.url)) return attachment.url;
    return null;
  }

  /**
   * Build a user message's content, as a plain string when there are no
   * attachments and as an OpenAI content-part array when there are.
   *
   * NanoGPT is a router fronting hundreds of upstream models, so the plugin
   * deliberately does NOT keep its own list of which ones read pictures — it
   * would be stale within the week. The host has already made that call: a
   * connection profile only carries image attachments this far when its
   * `supportsImageUpload` flag is set, and when it isn't, the describe-fallback
   * has replaced the bytes with text long before the request is built. So an
   * attachment arriving here means the operator has asserted this model reads
   * images, and the plugin's job is to send it.
   *
   * Before this existed the bytes were dropped silently (bug 91): the failure
   * was reported in `attachmentResults`, which nothing displayed, so a genuinely
   * vision-capable routed model answered from the prose alone and invented what
   * it could not see.
   */
  private buildUserContent(
    msg: LLMMessage,
    sent: string[],
    failed: { id: string; error: string }[]
  ): string | ChatContentPart[] {
    const attachments = msg.attachments ?? [];
    if (attachments.length === 0) return msg.content;

    const parts: ChatContentPart[] = [];
    if (msg.content) parts.push({ type: 'text', text: msg.content });

    for (const attachment of attachments) {
      if (!NANOGPT_SUPPORTED_IMAGE_MIME_TYPES.includes(attachment.mimeType)) {
        failed.push({
          id: attachment.id,
          error: `Unsupported file type: ${attachment.mimeType}. NanoGPT forwards images only (${NANOGPT_SUPPORTED_IMAGE_MIME_TYPES.join(', ')}).`,
        });
        continue;
      }
      const url = this.attachmentToImageUrl(attachment);
      if (!url) {
        failed.push({ id: attachment.id, error: 'Attachment missing data or URL' });
        continue;
      }
      parts.push({ type: 'image_url', image_url: { url } });
      sent.push(attachment.id);
    }

    if (parts.length === 0) parts.push({ type: 'text', text: '' });
    return parts;
  }

  /**
   * Map LLMMessages to OpenAI chat-completion format, preserving assistant
   * tool_calls and tool-result messages so multi-turn tool loops survive a
   * round-trip through NanoGPT, and serialising user-message image
   * attachments as `image_url` parts. Reasoning content is never sent back —
   * thinking display is display-only in Quilltap.
   */
  private formatMessages(messages: LLMMessage[]): {
    messages: ChatMessage[];
    attachmentResults: { sent: string[]; failed: { id: string; error: string }[] };
  } {
    const sent: string[] = [];
    const failed: { id: string; error: string }[] = [];
    const out: ChatMessage[] = [];
    for (const msg of messages) {
      if (msg.role === 'tool') {
        if (!msg.toolCallId) continue;
        out.push({
          role: 'tool',
          tool_call_id: msg.toolCallId,
          content: msg.content,
        });
        continue;
      }

      if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        out.push({
          role: 'assistant',
          content: msg.content || null,
          tool_calls: msg.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function' as const,
            function: {
              name: tc.function.name,
              arguments: tc.function.arguments,
            },
          })),
        });
        continue;
      }

      if (msg.role === 'system') {
        out.push({ role: 'system', content: msg.content });
        continue;
      }

      if (msg.role === 'assistant') {
        out.push({ role: 'assistant', content: msg.content });
        continue;
      }

      out.push({
        role: 'user',
        content: this.buildUserContent(msg, sent, failed) as never,
      });
    }
    return { messages: out, attachmentResults: { sent, failed } };
  }

  protected override readonly profileParamAllowlist = NANOGPT_PROFILE_PARAM_ALLOWLIST;

  /**
   * Build the request body and hand back the attachment ledger the mapping
   * produced, so sendMessage / streamMessage report what actually went on the
   * wire rather than the base class's blanket "all attachments failed".
   */
  private buildBody(
    params: LLMParams,
    stream: boolean
  ): {
    body: Record<string, unknown>;
    attachmentResults: { sent: string[]; failed: { id: string; error: string }[] };
  } {
    const formatted = this.formatMessages(params.messages);
    const body: Record<string, unknown> = {
      model: params.model,
      messages: formatted.messages,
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

    if (params.responseFormat) {
      if (params.responseFormat.type === 'json_object') {
        body.response_format = { type: 'json_object' };
      } else if (params.responseFormat.type === 'json_schema' && params.responseFormat.jsonSchema) {
        body.response_format = {
          type: 'json_schema',
          json_schema: params.responseFormat.jsonSchema,
        };
      }
    }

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
      const cutAfterMessageIndex = promptCacheCutIndex(formatted.messages);
      body.promptCaching = {
        enabled: true,
        ttl,
        ...(cutAfterMessageIndex !== undefined ? { cutAfterMessageIndex } : {}),
      };
      this.logger.debug('NanoGPT prompt caching requested', {
        context: 'NanoGPTProvider.buildBody',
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
        context: 'NanoGPTProvider.buildBody',
        model: params.model,
        provider: webSearch.provider ?? '(NanoGPT default)',
        depth: webSearch.depth ?? 'standard',
      });
    }

    this.applyProfileParams(body, params);
    return { body, attachmentResults: formatted.attachmentResults };
  }

  /**
   * Normalize NanoGPT's cache counters into Quilltap's CacheUsage, reading
   * both dialects the gateway emits: Anthropic-style explicit-caching
   * counters and the OpenAI-style `cached_tokens` detail from implicit
   * caching. Returns undefined when the request touched no cache.
   */
  private extractCacheUsage(usage: NanoGPTUsage | null | undefined) {
    if (!usage) return undefined;
    const read = usage.cache_read_input_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
    const written = usage.cache_creation_input_tokens ?? 0;
    if (read <= 0 && written <= 0) return undefined;
    return {
      ...(read > 0 ? { cacheReadInputTokens: read, cachedTokens: read } : {}),
      ...(written > 0 ? { cacheCreationInputTokens: written } : {}),
    };
  }

  override async sendMessage(params: LLMParams, apiKey: string): Promise<LLMResponse> {
    this.validateApiKeyRequirement(apiKey);
    const client = this.createClient(apiKey);
    const { body, attachmentResults } = this.buildBody(params, false);

    try {
      const response = (await client.chat.completions.create(
        body as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
        this.buildRequestOptions(params)
      )) as OpenAI.Chat.Completions.ChatCompletion;

      const choice = response.choices[0];
      const msg = choice.message;
      // NanoGPT's /api/v1 endpoint returns reasoning in `message.reasoning`;
      // `reasoning_content` is its legacy dialect, kept as a fallback. The
      // gateway sometimes (routing-dependent) echoes the answer itself down
      // the reasoning field — drop the echo, keep real thinking.
      const msgWithReasoning = msg as { reasoning?: string; reasoning_content?: string };
      const rawReasoning = msgWithReasoning.reasoning ?? msgWithReasoning.reasoning_content;
      const reasoningContent = rawReasoning === (msg.content ?? '') ? undefined : rawReasoning;
      const toolCalls = this.normalizeToolCalls(msg.tool_calls);
      const cacheUsage = this.extractCacheUsage(response.usage as NanoGPTUsage | undefined);
      const cacheRead = cacheUsage?.cacheReadInputTokens ?? 0;

      return {
        content: msg.content ?? '',
        finishReason: choice.finish_reason,
        usage: {
          // Exclude cache-read tokens from prompt/total so cached input is
          // not charged against budgets or cost; cacheUsage still reports
          // them for display. (NanoGPT folds cached tokens into
          // prompt_tokens, OpenAI-style.)
          promptTokens: Math.max(0, (response.usage?.prompt_tokens ?? 0) - cacheRead),
          completionTokens: response.usage?.completion_tokens ?? 0,
          totalTokens: Math.max(0, (response.usage?.total_tokens ?? 0) - cacheRead),
        },
        raw: response,
        attachmentResults,
        ...(cacheUsage ? { cacheUsage } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(reasoningContent ? { reasoningContent } : {}),
      };
    } catch (error) {
      this.logger.error(
        'NanoGPT API error in sendMessage',
        { context: 'NanoGPTProvider.sendMessage', baseUrl: this.baseUrl },
        error instanceof Error ? error : undefined
      );
      throw error;
    }
  }

  override async *streamMessage(params: LLMParams, apiKey: string): AsyncGenerator<StreamChunk> {
    this.validateApiKeyRequirement(apiKey);
    const client = this.createClient(apiKey);
    const { body, attachmentResults } = this.buildBody(params, true);

    try {
      const stream = (await client.chat.completions.create(
        body as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
        this.buildRequestOptions(params)
      )) as AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>;

      const toolCallAccumulator = new Map<
        number,
        { id: string; name: string; arguments: string }
      >();
      let finishReason: string | null = null;
      let usage: OpenAI.CompletionUsage | null = null;
      let reasoningContent = '';
      let contentSoFar = '';
      // Reasoning held back while it still replays the prose verbatim from
      // its start. NanoGPT's gateway sometimes (routing-dependent) echoes the
      // whole answer down the reasoning channel after the content stream
      // ends; committing that echo would repeat the reply under a thinking
      // fold. A held run that diverges from the prose is real thinking and
      // commits in full; one still mirroring it at stream end is discarded.
      let pendingReasoning = '';

      for await (const chunk of stream) {
        const choice = chunk.choices[0];
        if (!choice) {
          if (chunk.usage) usage = chunk.usage;
          continue;
        }
        const delta = choice.delta;

        if (delta?.content) {
          contentSoFar += delta.content;
          yield { content: delta.content, done: false };
        }

        // `delta.reasoning` on the main endpoint; `reasoning_content` is the
        // legacy dialect some routed upstreams still speak.
        const deltaWithReasoning = delta as { reasoning?: string; reasoning_content?: string } | undefined;
        const deltaReasoning = deltaWithReasoning?.reasoning ?? deltaWithReasoning?.reasoning_content;
        if (deltaReasoning) {
          pendingReasoning += deltaReasoning;
          const looksLikeProseEcho =
            reasoningContent === '' &&
            contentSoFar.length > 0 &&
            contentSoFar.startsWith(pendingReasoning);
          if (!looksLikeProseEcho) {
            reasoningContent += pendingReasoning;
            pendingReasoning = '';
            yield { content: '', done: false, reasoningContent };
          }
        }

        if (delta?.tool_calls) {
          for (const tcDelta of delta.tool_calls) {
            const idx = tcDelta.index;
            const existing = toolCallAccumulator.get(idx) ?? { id: '', name: '', arguments: '' };
            if (tcDelta.id) existing.id = tcDelta.id;
            if (tcDelta.function?.name) existing.name = tcDelta.function.name;
            if (tcDelta.function?.arguments) existing.arguments += tcDelta.function.arguments;
            toolCallAccumulator.set(idx, existing);
          }
        }

        if (choice.finish_reason) finishReason = choice.finish_reason;
        if (chunk.usage) usage = chunk.usage;
      }

      // A run still mirroring the prose at stream end is the gateway echo —
      // discard it. (Anything that diverged was already committed above.)
      if (pendingReasoning && !contentSoFar.startsWith(pendingReasoning)) {
        reasoningContent += pendingReasoning;
      }
      pendingReasoning = '';

      const toolCalls = Array.from(toolCallAccumulator.values()).map((tc) => ({
        id: tc.id,
        type: 'function' as const,
        function: { name: tc.name, arguments: tc.arguments },
      }));

      const rawResponse = {
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: '',
              tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
              ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
            },
            finish_reason: finishReason,
          },
        ],
        usage,
      };

      const cacheUsage = this.extractCacheUsage(usage as NanoGPTUsage | null);
      const cacheRead = cacheUsage?.cacheReadInputTokens ?? 0;

      yield {
        content: '',
        done: true,
        usage: {
          // Cache-read tokens excluded from prompt/total (see sendMessage).
          promptTokens: Math.max(0, (usage?.prompt_tokens ?? 0) - cacheRead),
          completionTokens: usage?.completion_tokens ?? 0,
          totalTokens: Math.max(0, (usage?.total_tokens ?? 0) - cacheRead),
        },
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        attachmentResults,
        rawResponse,
        rawProviderUsage: (usage ?? null) as Record<string, unknown> | null,
        ...(cacheUsage ? { cacheUsage } : {}),
        ...(reasoningContent ? { reasoningContent } : {}),
      };
    } catch (error) {
      this.logger.error(
        'NanoGPT API error in streamMessage',
        { context: 'NanoGPTProvider.streamMessage', baseUrl: this.baseUrl },
        error instanceof Error ? error : undefined
      );
      throw error;
    }
  }
}
