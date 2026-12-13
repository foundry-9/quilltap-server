/**
 * OpenAI-Compatible Provider Base Class, and the one OpenAI client
 *
 * A reusable base class for building LLM providers that use OpenAI-compatible
 * Chat Completions APIs: local servers (LM Studio, vLLM, llama-server, Text
 * Generation Web UI) and hosted services (DeepSeek, NanoGPT, Z.AI, Together,
 * Fireworks, …). It holds the one Chat Completions stream loop and the one
 * `sendMessage`; a subclass says what is its own through hooks — the request
 * body, the reasoning fields its server streams, where its cache counters
 * live — and never re-implements the loop.
 *
 * {@link openAIClient} is the one `new OpenAI(` for plugins on the SDK: every
 * such plugin that talks to an OpenAI-style API gets its client here, with
 * the call's budget, the retries that budget allows and the Quilltap
 * User-Agent. Those plugins import `openai` for types only, so none of them
 * bundles it; the host lends this entry, and the one copy of the SDK with it.
 *
 * **This module is its own entry point, `@quilltap/plugin-sdk/openai-compatible`,
 * and nothing else in the package may import it.** It is the one file that
 * imports a third-party SDK at run time. A bundler keeps an import whose
 * package does not declare itself side-effect free, so re-exporting this class
 * from the root or from `/providers` put the whole OpenAI SDK — about a
 * megabyte — into every plugin that imported so much as the logger.
 *
 * External plugins can extend this class to create custom providers with minimal code:
 *
 * @example
 * ```typescript
 * import { OpenAICompatibleProvider } from '@quilltap/plugin-sdk/openai-compatible';
 *
 * export class MyCustomProvider extends OpenAICompatibleProvider {
 *   constructor() {
 *     super({
 *       baseUrl: 'https://api.my-service.com/v1',
 *       providerName: 'MyService',
 *       requireApiKey: true,
 *       attachmentErrorMessage: 'MyService does not support file attachments',
 *     });
 *   }
 * }
 * ```
 *
 * @packageDocumentation
 */

import OpenAI from 'openai';
import {
  PLUGIN_ERROR_CODES,
  type AttachmentResults,
  type FileAttachment,
  type LLMMessage,
  type LLMParams,
  type LLMResponse,
  type PluginErrorCode,
  type PluginLogger,
  type StreamChunk,
  type TextProvider,
  type ToolCall,
} from '@quilltap/plugin-sdk';
import {
  applyProfileParameters,
  buildSdkClientOptions,
  collapseLeadingSystemMessages,
  createPluginLogger,
  errorCodeForStatus,
  getQuilltapUserAgent,
  normalizeCacheUsage,
  pluginError,
  retryAfterMsFrom,
  sdkCallOptions,
  type CallKind,
} from '@quilltap/plugin-sdk/runtime';

// ============================================================================
// The one OpenAI client
// ============================================================================

/**
 * What an OpenAI client is for: a non-chat call by its kind in the
 * call-budget table, or a chat turn with its own budget
 * (`LLMParams.requestTimeoutMs`, which may be absent).
 */
export type OpenAIClientCall = CallKind | { requestTimeoutMs?: number };

/** Options for {@link openAIClient}. */
export interface OpenAIClientOptions {
  /** The API key the client sends. */
  apiKey: string;
  /** The API root; the SDK's default (OpenAI's) when absent. */
  baseURL?: string;
  /** What the client is for; decides its budget and retries. */
  call: OpenAIClientCall;
  /** Headers every request carries besides the Quilltap User-Agent. */
  headers?: Record<string, string>;
}

/**
 * An OpenAI SDK client for one call: the one `new OpenAI(` for plugins on the
 * SDK (`openai-client-guard.test.ts` holds it so).
 *
 * A non-chat call (`keyCheck`, `modelList`, `image`, …) takes its budget from
 * the call-budget table and never retries, since the budget is a ceiling for
 * the whole call. A chat turn takes `requestTimeoutMs` as a ceiling with no
 * retries when the caller set one, and otherwise five minutes with the SDK's
 * two retries.
 *
 * @param options - The key, the API root, what the client is for, and extra headers
 * @returns A configured client
 */
export function openAIClient(options: OpenAIClientOptions): OpenAI {
  const budget = typeof options.call === 'string' ? sdkCallOptions(options.call) : buildSdkClientOptions(options.call);
  return new OpenAI({
    apiKey: options.apiKey,
    ...(options.baseURL !== undefined ? { baseURL: options.baseURL } : {}),
    defaultHeaders: { 'User-Agent': getQuilltapUserAgent(), ...(options.headers ?? {}) },
    ...budget,
  });
}

// ============================================================================
// Error codes
// ============================================================================

/**
 * The contract's code for a failed OpenAI SDK call, or undefined when it has
 * none: a connection failure or a timeout is `NETWORK`; an HTTP refusal takes
 * the code its status means (`errorCodeForStatus`: 401 and 403 `AUTH`, 404
 * `MODEL_NOT_FOUND`, 429 `RATE_LIMIT`). A call the caller aborted, and any
 * other status, has none.
 */
function contractCodeFor(error: unknown): PluginErrorCode | undefined {
  if (isA(error, OpenAI.APIUserAbortError)) return undefined;
  if (isA(error, OpenAI.APIConnectionError)) return PLUGIN_ERROR_CODES.NETWORK;
  if (isA(error, OpenAI.APIError)) {
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? errorCodeForStatus(status) : undefined;
  }
  return undefined;
}

/** `value instanceof ctor`, false (not a throw) when `ctor` is not a class, as under a stand-in `openai`. */
function isA(value: unknown, ctor: unknown): boolean {
  return typeof ctor === 'function' && value instanceof ctor;
}

/**
 * Set the contract's code (and, for `RATE_LIMIT`, the server's
 * `retryAfterMs`) on a failed OpenAI SDK call's error, so the host classifies
 * it by code (`PLUGIN_ERROR_CODES`). The error is otherwise the OpenAI SDK's
 * own: its message, status, class and the server's error body (`error.error`,
 * whose `code` keeps the server's own) are unchanged. Returns the same error.
 */
function withContractCode(error: unknown): unknown {
  const code = contractCodeFor(error);
  if (code === undefined || typeof error !== 'object' || error === null) return error;
  try {
    Object.defineProperty(error, 'code', { value: code, writable: true, enumerable: true, configurable: true });
    if (code === PLUGIN_ERROR_CODES.RATE_LIMIT) {
      const retryAfterMs = retryAfterMsFrom((error as { headers?: Headers }).headers);
      if (retryAfterMs !== undefined) {
        Object.defineProperty(error, 'retryAfterMs', { value: retryAfterMs, writable: true, enumerable: true, configurable: true });
      }
    }
  } catch {
    // An error that cannot take the code (frozen) is thrown as it came.
  }
  return error;
}

// ============================================================================
// The base class
// ============================================================================

/**
 * Configuration options for OpenAI-compatible providers.
 *
 * Use this interface when extending OpenAICompatibleProvider to customize
 * the provider's behavior for your specific service.
 */
export interface OpenAICompatibleProviderConfig {
  /**
   * Base URL for the API endpoint.
   * Should include the version path (e.g., 'https://api.example.com/v1')
   */
  baseUrl: string;

  /**
   * Provider name used for logging context.
   * This appears in log messages to identify which provider generated them.
   * @default 'OpenAICompatible'
   */
  providerName?: string;

  /**
   * Whether an API key is required for this provider.
   * If true, requests will fail with an error when no API key is provided.
   * If false, requests will use 'not-needed' as the API key (for local servers).
   * @default false
   */
  requireApiKey?: boolean;

  /**
   * Custom error message shown when file attachments are attempted.
   * @default 'This OpenAI-compatible provider does not accept file attachments'
   */
  attachmentErrorMessage?: string;
}

/** A request body and what became of the request's attachments. */
export interface OpenAICompatibleRequest {
  body: Record<string, unknown>;
  attachmentResults: AttachmentResults;
}

/** One part of an OpenAI-style multimodal `content` array. */
export type ChatContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

/** The usage block a Chat Completions answer carries, with the fields some servers add. */
export type ChatCompletionUsage = OpenAI.Completions.CompletionUsage & Record<string, unknown>;

const DEFAULT_ATTACHMENT_ERROR =
  'This OpenAI-compatible provider does not accept file attachments';

type WireToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };

/**
 * Base provider class for OpenAI-compatible APIs.
 *
 * Implements the whole `TextProvider` interface over the OpenAI SDK: one
 * streaming loop and one `sendMessage` for every subclass, key validation by
 * listing models, and model listing. A subclass changes what is its own
 * through the hooks below and never overrides `sendMessage` or
 * `streamMessage`:
 *
 * - the request: {@link buildRequestBody} (or {@link buildRequest}, when the
 *   message mapping decides what became of the attachments), with
 *   {@link wireMessages}, {@link assistantWireMessage},
 *   {@link userWireContent}, {@link applyResponseFormat} and the
 *   profile-parameter allow-list to build it from;
 * - reasoning: {@link reasoningFields} (which delta and message fields carry
 *   it) and {@link dropsReasoningEcho};
 * - usage: {@link cacheReadsFrom} and {@link cacheWritesFrom};
 * - the final stream chunk: {@link completeFinalChunk}.
 *
 * A streamed or answered tool call with no function name cannot be executed,
 * so it is dropped, with a debug log.
 *
 * A failed chat call (`sendMessage`, `streamMessage`) throws the OpenAI SDK's
 * own error with the contract's code set on it, so the host classifies it by
 * code: 401 and 403 `AUTH`, 404 `MODEL_NOT_FOUND`, 429 `RATE_LIMIT` (with the
 * server's `retry-after` as `retryAfterMs`), a connection failure or timeout
 * `NETWORK`. Its message, status and body are as the OpenAI SDK made them.
 * From SDK 1.1.0.
 *
 * @remarks
 * File attachments are not supported by default, as support varies across
 * OpenAI-compatible implementations.
 */
export class OpenAICompatibleProvider implements TextProvider {
  /** File attachments are not supported by default */
  readonly supportsFileAttachments: boolean = false;
  /** No MIME types are supported for attachments */
  readonly supportedMimeTypes: string[] = [];
  /** Web search is not supported; a subclass whose endpoint offers it may override */
  readonly supportsWebSearch: boolean = false;

  /** Base URL for the API endpoint */
  protected readonly baseUrl: string;
  /** Provider name for logging */
  protected readonly providerName: string;
  /** Whether API key is required */
  protected readonly requireApiKey: boolean;
  /** Error message for attachment failures */
  protected readonly attachmentErrorMessage: string;
  /** Logger instance */
  protected readonly logger: PluginLogger;

  /**
   * Whether the endpoint tolerates more than one leading `system` message.
   *
   * True for every hosted service — and so the default, which keeps the
   * outbound bytes of every hosted subclass exactly as they were. A subclass
   * that points at a local runtime applying the *model's* chat template sets
   * this false: several template families reject a system message anywhere
   * but index 0, and Quilltap's context builder deliberately emits up to three
   * of them so its cache breakpoints survive. See Bug 82 and
   * {@link collapseLeadingSystemMessages}.
   */
  protected readonly acceptsRepeatedSystemMessages: boolean = true;

  /**
   * The delta and message fields that carry the model's reasoning, read in
   * order (the first that is present wins). **None by default**: a server
   * whose reasoning field this class does not know shows no thinking. Shown
   * in the Salon's thinking fold and never sent back (display only), except
   * through {@link assistantWireMessage} where a server demands it.
   */
  protected readonly reasoningFields: readonly string[] = [];

  /**
   * Whether reasoning that only repeats the reply is dropped. A gateway that
   * sometimes echoes the answer down the reasoning channel after the content
   * (NanoGPT, depending on the route) would otherwise repeat the whole reply
   * under a thinking fold. While streaming, reasoning that arrives after the
   * content has started and still replays it from its start is held back; a
   * held run that diverges is real thinking and is committed in full, one
   * still mirroring the reply at the end is dropped. Without streaming,
   * reasoning equal to the content is dropped. Off by default.
   */
  protected readonly dropsReasoningEcho: boolean = false;

  /**
   * Whether the final stream chunk reports usage on every turn: usage (zero
   * when the server sent none), `rawProviderUsage` (`null` when none), and the
   * usage inside the synthesized `rawResponse`. Off by default, where the
   * final chunk carries usage only when the server sent some, and its
   * `rawResponse` none. Either way the final chunk carries a `rawResponse`
   * with the finish reason (where the host reads it, so a reply cut off at
   * the token limit is flagged; #540), the tool calls and the reasoning.
   */
  protected readonly completeFinalChunk: boolean = false;

  /**
   * Apply {@link acceptsRepeatedSystemMessages} to a mapped wire-message array.
   * Called by every body build so the shapes cannot drift apart.
   */
  protected applySystemMessagePolicy<T extends { role: string; content?: unknown }>(messages: T[]): T[] {
    return this.acceptsRepeatedSystemMessages
      ? messages
      : (collapseLeadingSystemMessages(messages as Array<{ role: string; content?: string | null }>) as unknown as T[]);
  }

  /**
   * Creates a new OpenAI-compatible provider instance.
   *
   * @param config - Configuration object or base URL string (for backward compatibility)
   */
  constructor(config: string | OpenAICompatibleProviderConfig) {
    const options: OpenAICompatibleProviderConfig = typeof config === 'string' ? { baseUrl: config } : config;
    this.baseUrl = options.baseUrl;
    this.providerName = options.providerName ?? 'OpenAICompatible';
    this.requireApiKey = options.requireApiKey ?? false;
    this.attachmentErrorMessage = options.attachmentErrorMessage ?? DEFAULT_ATTACHMENT_ERROR;
    this.logger = createPluginLogger(`${this.providerName}Provider`);
  }

  /**
   * Collects attachment failures for messages with attachments.
   * Since attachments are not supported, all attachments are marked as failed.
   *
   * @param params - LLM parameters containing messages
   * @returns Object with empty sent array and failed attachments
   */
  protected collectAttachmentFailures(params: LLMParams): AttachmentResults {
    const failed: { id: string; error: string }[] = [];
    for (const msg of params.messages) {
      for (const attachment of msg.attachments ?? []) {
        failed.push({ id: attachment.id, error: this.attachmentErrorMessage });
      }
    }
    return { sent: [], failed };
  }

  /**
   * Validates that an API key is provided when required.
   * @throws A `pluginError` with code `AUTH` if an API key is required but
   *   not provided (from SDK 1.2.0; before, an error with no code), so the
   *   host classifies it by its code, not its message
   */
  protected validateApiKeyRequirement(apiKey: string): void {
    if (this.requireApiKey && !apiKey) {
      this.logger.debug(`${this.providerName} call refused: no API key`, {
        context: `${this.providerName}Provider.validateApiKeyRequirement`,
        code: PLUGIN_ERROR_CODES.AUTH,
      });
      throw pluginError(PLUGIN_ERROR_CODES.AUTH, `${this.providerName} provider requires an API key`);
    }
  }

  /**
   * Gets the effective API key to use for requests.
   * Returns 'not-needed' for providers that don't require keys.
   */
  protected getEffectiveApiKey(apiKey: string): string {
    return this.requireApiKey ? apiKey : apiKey || 'not-needed';
  }

  /**
   * An OpenAI client for one call against this provider's base URL, through
   * {@link openAIClient}: the call's budget, its retries and the Quilltap
   * User-Agent.
   *
   * @param apiKey - API key for authentication
   * @param call - What the client is for: a call kind, or a chat turn's budget
   */
  protected createClient(apiKey: string, call: OpenAIClientCall): OpenAI {
    return openAIClient({ apiKey: this.getEffectiveApiKey(apiKey), baseURL: this.baseUrl, call });
  }

  /**
   * Profile-parameter keys this provider forwards from
   * `LLMParams.profileParameters` onto the request body.
   *
   * **Empty by default**, so a subclass that declares nothing sends exactly the
   * bytes it sent before this mechanism existed. Subclasses opt in by
   * overriding with their own allow-list; `model`, `messages`, `stream`,
   * `stream_options` and `tools` must never appear in one.
   */
  protected readonly profileParamAllowlist: readonly string[] = [];

  /**
   * Per-key hook for allow-listed profile parameters. The default forwards the
   * stored value verbatim.
   *
   * Override to reshape a value (the editor stores flat strings where some APIs
   * want objects), to gate a key on the model, or — by writing into `body` and
   * returning `undefined` — to send it under a different key entirely.
   */
  protected normalizeProfileParam(
    _key: string,
    value: unknown,
    _params: LLMParams,
    _body: Record<string, unknown>
  ): unknown | undefined {
    return value;
  }

  /**
   * Apply {@link profileParamAllowlist} to a request body under construction.
   * Called by every body build so the shapes cannot drift apart.
   */
  protected applyProfileParams(body: Record<string, unknown>, params: LLMParams): void {
    applyProfileParameters(
      body,
      params,
      this.profileParamAllowlist,
      (key, value, callParams, target) => this.normalizeProfileParam(key, value, callParams, target)
    );
  }

  /**
   * Add `response_format` for `params.responseFormat`: `json_object`, or
   * `json_schema` with its schema. Nothing for `text` or a schema request
   * without a schema.
   */
  protected applyResponseFormat(body: Record<string, unknown>, params: LLMParams): void {
    const format = params.responseFormat;
    if (!format) return;
    if (format.type === 'json_object') {
      body.response_format = { type: 'json_object' };
    } else if (format.type === 'json_schema' && format.jsonSchema) {
      body.response_format = { type: 'json_schema', json_schema: format.jsonSchema };
    }
  }

  /**
   * Normalize an OpenAI-shaped `tool_calls` array into Quilltap's `ToolCall`
   * shape, tolerating servers that hand back already-parsed argument objects
   * where the OpenAI wire format specifies a JSON string. A call with no
   * function name cannot be executed and is dropped, with a debug log.
   */
  protected normalizeToolCalls(toolCalls: readonly unknown[] | undefined | null): WireToolCall[] {
    if (!toolCalls || toolCalls.length === 0) return [];
    const out: WireToolCall[] = [];
    let nameless = 0;
    for (const raw of toolCalls) {
      const tc = raw as { id?: string; function?: { name?: string; arguments?: unknown } };
      if (!tc?.function?.name) {
        nameless++;
        continue;
      }
      const args = tc.function.arguments;
      out.push({
        id: tc.id ?? '',
        type: 'function',
        function: {
          name: tc.function.name,
          arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
        },
      });
    }
    if (nameless > 0) this.logNamelessToolCalls(nameless, 'normalizeToolCalls');
    return out;
  }

  private logNamelessToolCalls(count: number, where: string): void {
    this.logger.debug(`${this.providerName}: dropped tool calls with no function name`, {
      context: `${this.providerName}Provider.${where}`,
      dropped: count,
    });
  }

  // --------------------------------------------------------------------------
  // The request
  // --------------------------------------------------------------------------

  /**
   * An assistant turn that called tools, as the wire carries it. The default
   * is the OpenAI shape; a server that needs more on that turn (DeepSeek and
   * Z.AI want the turn's own `reasoning_content` back) adds it here.
   *
   * @param msg - The assistant message, with `toolCalls`
   * @param wire - Its OpenAI-shape wire message
   * @returns The wire message to send
   */
  protected assistantWireMessage(_msg: LLMMessage, wire: Record<string, unknown>): Record<string, unknown> {
    return wire;
  }

  /**
   * A user message's wire `content`. The default sends the text and leaves
   * its attachments out (the request's attachment results come from
   * {@link collectAttachmentFailures}); a server that reads images returns
   * {@link imageContentParts} and records what it sent and refused.
   *
   * @param msg - The user message
   * @param _results - Where to record the attachments sent and refused
   */
  protected userWireContent(msg: LLMMessage, _results: AttachmentResults): string | ChatContentPart[] {
    return msg.content;
  }

  /**
   * A user message as text and `image_url` parts, for a server that reads
   * images. The bytes win whenever there are any; a URL is used only when it
   * is one the server can fetch (absolute http or https). An attachment of
   * another type, or with neither, is recorded as refused.
   *
   * @param msg - The user message
   * @param results - Where to record the attachments sent and refused
   * @param supportedMimeTypes - The image types the server takes
   * @param unsupported - The refusal for an attachment of another type
   * @returns The text alone when there are no attachments, else the parts
   */
  protected imageContentParts(
    msg: LLMMessage,
    results: AttachmentResults,
    supportedMimeTypes: readonly string[],
    unsupported: (mimeType: string) => string
  ): string | ChatContentPart[] {
    const attachments = msg.attachments ?? [];
    if (attachments.length === 0) return msg.content;

    const parts: ChatContentPart[] = [];
    if (msg.content) parts.push({ type: 'text', text: msg.content });

    for (const attachment of attachments) {
      if (!supportedMimeTypes.includes(attachment.mimeType)) {
        results.failed.push({ id: attachment.id, error: unsupported(attachment.mimeType) });
        continue;
      }
      const url = imageUrlFor(attachment);
      if (!url) {
        results.failed.push({ id: attachment.id, error: 'Attachment missing data or URL' });
        continue;
      }
      parts.push({ type: 'image_url', image_url: { url } });
      results.sent.push(attachment.id);
    }

    if (parts.length === 0) parts.push({ type: 'text', text: '' });
    return parts;
  }

  /**
   * Quilltap messages as Chat Completions wire messages, keeping a tool loop
   * intact: a tool result goes with its call's id (one with no id is left
   * out), an assistant turn that called tools carries its `tool_calls`
   * (through {@link assistantWireMessage}), and a user message's content
   * comes from {@link userWireContent}. {@link applySystemMessagePolicy} is
   * applied to the result.
   *
   * @param messages - The request's messages
   * @param results - Where {@link userWireContent} records attachments
   */
  protected wireMessages(messages: LLMMessage[], results: AttachmentResults): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (const msg of messages) {
      if (msg.role === 'tool') {
        if (!msg.toolCallId) continue;
        out.push({ role: 'tool', tool_call_id: msg.toolCallId, content: msg.content });
        continue;
      }
      if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        const wire: Record<string, unknown> = {
          role: 'assistant',
          content: msg.content || null,
          tool_calls: msg.toolCalls.map((tc: ToolCall) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.function.name, arguments: tc.function.arguments },
          })),
        };
        out.push(this.assistantWireMessage(msg, wire));
        continue;
      }
      if (msg.role === 'system' || msg.role === 'assistant') {
        out.push({ role: msg.role, content: msg.content });
        continue;
      }
      out.push({ role: 'user', content: this.userWireContent(msg, results) });
    }
    return this.applySystemMessagePolicy(out as Array<{ role: string; content?: unknown }>) as Record<string, unknown>[];
  }

  /**
   * Build the Chat Completions request body — the ONE build both
   * {@link sendMessage} and {@link streamMessage} call (through
   * {@link buildRequest}), so the streaming and non-streaming shapes cannot
   * drift apart. Maps Quilltap messages to the OpenAI wire format (tool
   * results and assistant tool calls included), applies
   * {@link applySystemMessagePolicy}, assembles the body literal, and finishes
   * with {@link applyProfileParams}.
   *
   * Subclasses override this to send their own body.
   *
   * @param params - LLM parameters for the request
   * @param stream - Whether the body is for a streaming request; adds
   *   `stream: true` and `stream_options: { include_usage: true }`
   */
  protected buildRequestBody(params: LLMParams, stream: boolean): Record<string, unknown> {
    // Map messages to OpenAI Chat Completions format, including tool messages
    const mappedMessages = params.messages
      .filter((m) => {
        // Skip tool messages without toolCallId (backward compat)
        if (m.role === 'tool' && !m.toolCallId) return false;
        return true;
      })
      .map((m) => {
        // Tool result messages
        if (m.role === 'tool' && m.toolCallId) {
          return {
            role: 'tool' as const,
            tool_call_id: m.toolCallId as string,
            content: m.content,
          };
        }
        // Assistant messages with tool calls
        if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
          return {
            role: 'assistant' as const,
            content: m.content || null,
            tool_calls: m.toolCalls.map((tc: ToolCall) => ({
              id: tc.id,
              type: tc.type,
              function: tc.function,
            })),
          };
        }
        // Standard messages (strip attachments)
        return {
          role: m.role as 'system' | 'user' | 'assistant',
          content: m.content,
        };
      });

    // Endpoints whose chat template insists the system message be first and
    // singular get the leading run folded into one (Bug 82); everyone else is
    // handed the array untouched.
    const messages = this.applySystemMessagePolicy(mappedMessages);

    // Built as a Record so the allow-list can write non-standard keys the
    // OpenAI SDK's own types don't know about (`chat_template_kwargs`, `top_k`,
    // …). Widening happens once, here, rather than as `as any` at each write.
    const body: Record<string, unknown> = {
      model: params.model,
      messages,
      temperature: params.temperature ?? 0.7,
      max_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stop: params.stop,
      // Spread here — not appended after the literal — so the streaming keys
      // keep their historical position between `stop` and `user` and the
      // serialized body stays byte-identical.
      ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
      ...(params.cacheKey ? { user: params.cacheKey } : {}),
      // Tools arrive only once the runtime gate (the profile's "Allow tool
      // use") has passed, so no separate guard is needed here.
      ...(params.tools && params.tools.length > 0
        ? { tools: params.tools, tool_choice: params.toolChoice ?? 'auto' }
        : {}),
    };
    this.applyProfileParams(body, params);
    return body;
  }

  /**
   * The request body and what became of the request's attachments, for one
   * call. The default is {@link buildRequestBody}, with every attachment
   * refused ({@link collectAttachmentFailures}); a subclass whose message
   * mapping sends attachments overrides this and reports what it sent.
   *
   * @param params - LLM parameters for the request
   * @param stream - Whether the body is for a streaming request
   */
  protected buildRequest(params: LLMParams, stream: boolean): OpenAICompatibleRequest {
    const attachmentResults = this.collectAttachmentFailures(params);
    return { body: this.buildRequestBody(params, stream), attachmentResults };
  }

  // --------------------------------------------------------------------------
  // Usage and reasoning
  // --------------------------------------------------------------------------

  /**
   * Prompt tokens the answer read from the provider's cache. The default is
   * OpenAI's `prompt_tokens_details.cached_tokens`.
   */
  protected cacheReadsFrom(usage: ChatCompletionUsage): number {
    return usage.prompt_tokens_details?.cached_tokens ?? 0;
  }

  /** Prompt tokens the answer wrote to the provider's cache. None by default. */
  protected cacheWritesFrom(_usage: ChatCompletionUsage): number {
    return 0;
  }

  /**
   * Normalizes a Chat Completions `usage` block into Quilltap's shape.
   *
   * OpenAI-compatible endpoints fold prompt-cache hits into `prompt_tokens`.
   * Quilltap's convention is that `promptTokens` / `totalTokens` EXCLUDE
   * cache reads, so cached input never counts against token budgets;
   * `cacheUsage` still carries the cache reads (and writes) for display.
   * Where the provider reports them is {@link cacheReadsFrom} and
   * {@link cacheWritesFrom}; the arithmetic is `normalizeCacheUsage`'s.
   */
  protected normalizeUsage(
    usage: OpenAI.Completions.CompletionUsage | null | undefined
  ): Pick<LLMResponse, 'usage' | 'cacheUsage'> {
    const counted = usage ? (usage as ChatCompletionUsage) : undefined;
    const cacheReads = counted ? this.cacheReadsFrom(counted) : 0;
    const cacheWrites = counted ? this.cacheWritesFrom(counted) : 0;
    if (cacheReads > 0 || cacheWrites > 0) {
      this.logger.debug(`${this.providerName} usage: excluding prompt-cache hits from prompt/total`, {
        context: `${this.providerName}Provider.normalizeUsage`,
        promptTokens: usage?.prompt_tokens ?? 0,
        cacheReads,
        cacheWrites,
      });
    }
    const normalized = normalizeCacheUsage({
      prompt: usage?.prompt_tokens,
      completion: usage?.completion_tokens,
      total: usage?.total_tokens,
      cacheReads,
      cacheWrites,
    });
    return normalized.cacheUsage ? normalized : { usage: normalized.usage };
  }

  /** The first of {@link reasoningFields} the delta or message carries (null and undefined skipped). */
  private reasoningIn(source: unknown): string | undefined {
    if (!source || typeof source !== 'object') return undefined;
    for (const field of this.reasoningFields) {
      const value = (source as Record<string, unknown>)[field];
      if (value !== undefined && value !== null) return typeof value === 'string' ? value : undefined;
    }
    return undefined;
  }

  // --------------------------------------------------------------------------
  // The calls
  // --------------------------------------------------------------------------

  /**
   * Sends a message and returns the complete response.
   *
   * @param params - LLM parameters including messages, model, and settings
   * @param apiKey - API key for authentication
   * @returns Complete LLM response with content and usage statistics
   */
  async sendMessage(params: LLMParams, apiKey: string): Promise<LLMResponse> {
    this.validateApiKeyRequirement(apiKey);
    const { body, attachmentResults } = this.buildRequest(params, false);
    const client = this.createClient(apiKey, { requestTimeoutMs: params.requestTimeoutMs });
    this.logger.debug(`${this.providerName} sendMessage`, {
      context: `${this.providerName}Provider.sendMessage`,
      model: params.model,
      messages: params.messages.length,
    });

    try {
      const response = (await client.chat.completions.create(
        body as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming
      )) as OpenAI.Chat.Completions.ChatCompletion;

      const choice = response.choices[0];
      const message = choice.message;
      const content = message.content ?? '';
      const toolCalls = this.normalizeToolCalls(message.tool_calls);
      const reasoning = this.reasoningIn(message);
      // A gateway that echoes the answer down the reasoning field has given no reasoning.
      const reasoningContent = this.dropsReasoningEcho && reasoning === content ? undefined : reasoning;
      return {
        content,
        finishReason: choice.finish_reason,
        ...this.normalizeUsage(response.usage),
        raw: response,
        attachmentResults,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(reasoningContent ? { reasoningContent } : {}),
      };
    } catch (error) {
      const coded = withContractCode(error);
      this.logger.error(
        `${this.providerName} API error in sendMessage`,
        { context: `${this.providerName}Provider.sendMessage`, baseUrl: this.baseUrl, code: contractCodeFor(error) },
        error instanceof Error ? error : undefined
      );
      throw coded;
    }
  }

  /**
   * Sends a message and streams the response: the one Chat Completions
   * stream loop.
   *
   * Each content delta is yielded as it arrives. Reasoning (from
   * {@link reasoningFields}) is yielded cumulatively, as `reasoningContent`
   * on an empty-content chunk. Tool-call fragments arrive index-keyed, with
   * `arguments` split across deltas as raw string pieces; they are assembled
   * at the end, and a call with no function name is dropped. Usage may come
   * in its own final chunk, with no choices. The final chunk is `done`, and
   * carries the usage, the tool calls, the attachment results and the
   * reasoning (see {@link completeFinalChunk}).
   *
   * @param params - LLM parameters including messages, model, and settings
   * @param apiKey - API key for authentication
   * @yields Stream chunks with content and final usage statistics
   */
  async *streamMessage(params: LLMParams, apiKey: string): AsyncGenerator<StreamChunk> {
    this.validateApiKeyRequirement(apiKey);
    const { body, attachmentResults } = this.buildRequest(params, true);
    const client = this.createClient(apiKey, { requestTimeoutMs: params.requestTimeoutMs });
    this.logger.debug(`${this.providerName} streamMessage`, {
      context: `${this.providerName}Provider.streamMessage`,
      model: params.model,
      messages: params.messages.length,
    });

    try {
      const stream = (await client.chat.completions.create(
        body as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming
      )) as AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>;

      let usage: OpenAI.Completions.CompletionUsage | null = null;
      const toolCallAccumulator = new Map<number, { id: string; name: string; arguments: string }>();
      let finishReason: string | null = null;
      let reasoningContent = '';
      let contentSoFar = '';
      // Reasoning held back while it still replays the reply from its start
      // (only with dropsReasoningEcho).
      let pendingReasoning = '';

      for await (const chunk of stream) {
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta;

        if (delta?.content) {
          contentSoFar += delta.content;
          yield { content: delta.content, done: false };
        }

        const deltaReasoning = this.reasoningIn(delta);
        if (deltaReasoning) {
          pendingReasoning += deltaReasoning;
          const looksLikeEcho =
            this.dropsReasoningEcho &&
            reasoningContent === '' &&
            contentSoFar.length > 0 &&
            contentSoFar.startsWith(pendingReasoning);
          if (!looksLikeEcho) {
            reasoningContent += pendingReasoning;
            pendingReasoning = '';
            yield { content: '', done: false, reasoningContent };
          }
        }

        if (delta?.tool_calls) {
          for (const tcDelta of delta.tool_calls) {
            const idx = tcDelta.index ?? 0;
            const existing = toolCallAccumulator.get(idx) ?? { id: '', name: '', arguments: '' };
            if (tcDelta.id) existing.id = tcDelta.id;
            if (tcDelta.function?.name) existing.name = tcDelta.function.name;
            if (tcDelta.function?.arguments) existing.arguments += tcDelta.function.arguments;
            toolCallAccumulator.set(idx, existing);
          }
        }

        if (choice.finish_reason) finishReason = choice.finish_reason;
      }

      // A held run that diverged from the reply by the end is real thinking;
      // one still mirroring it is the echo, and is dropped.
      if (pendingReasoning && !contentSoFar.startsWith(pendingReasoning)) {
        reasoningContent += pendingReasoning;
      }

      const accumulated = Array.from(toolCallAccumulator.values());
      const toolCalls: WireToolCall[] = accumulated
        .filter((tc) => tc.name)
        .map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } }));
      if (toolCalls.length < accumulated.length) {
        this.logNamelessToolCalls(accumulated.length - toolCalls.length, 'streamMessage');
      }

      yield this.finalStreamChunk({ usage, toolCalls, finishReason, reasoningContent, attachmentResults });
    } catch (error) {
      const coded = withContractCode(error);
      this.logger.error(
        `${this.providerName} API error in streamMessage`,
        { context: `${this.providerName}Provider.streamMessage`, baseUrl: this.baseUrl, code: contractCodeFor(error) },
        error instanceof Error ? error : undefined
      );
      throw coded;
    }
  }

  /** The `done` chunk that ends a stream (see {@link completeFinalChunk}). */
  private finalStreamChunk(end: {
    usage: OpenAI.Completions.CompletionUsage | null;
    toolCalls: WireToolCall[];
    finishReason: string | null;
    reasoningContent: string;
    attachmentResults: AttachmentResults;
  }): StreamChunk {
    const { usage, toolCalls, finishReason, reasoningContent, attachmentResults } = end;
    const complete = this.completeFinalChunk;
    const hasToolCalls = toolCalls.length > 0;
    const reportUsage = complete || usage !== null;
    this.logger.debug(`${this.providerName} stream finished`, {
      context: `${this.providerName}Provider.streamMessage`,
      finishReason,
      toolCalls: toolCalls.length,
      reportedUsage: reportUsage,
    });
    return {
      content: '',
      done: true,
      ...(reportUsage
        ? {
            ...this.normalizeUsage(usage),
            // Kept as the provider sent it, so cache health can be audited from
            // the provider's own numbers on the LLM log.
            rawProviderUsage: (usage ?? null) as unknown as Record<string, unknown> | null,
          }
        : {}),
      attachmentResults,
      ...(hasToolCalls ? { toolCalls } : {}),
      // The host reads tool calls and the finish reason from `rawResponse`,
      // so it is there on every turn, tool calls or not (#540).
      rawResponse: {
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: '',
              ...(hasToolCalls ? { tool_calls: toolCalls } : {}),
              ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
            },
            finish_reason: finishReason,
          },
        ],
        ...(complete ? { usage } : {}),
      },
      ...(reasoningContent ? { reasoningContent } : {}),
    };
  }

  /**
   * Validates an API key by attempting to list models, under the `keyCheck`
   * budget.
   *
   * @param apiKey - API key to validate
   * @returns true if the API key is valid, false otherwise
   */
  async validateApiKey(apiKey: string): Promise<boolean> {
    // For providers that require API key, return false if not provided
    if (this.requireApiKey && !apiKey) {
      return false;
    }

    try {
      const client = this.createClient(apiKey, 'keyCheck');
      await client.models.list();
      this.logger.debug(`${this.providerName} API key accepted`, {
        context: `${this.providerName}Provider.validateApiKey`,
      });
      return true;
    } catch (error) {
      this.logger.error(
        `${this.providerName} API validation failed`,
        { context: `${this.providerName}Provider.validateApiKey`, baseUrl: this.baseUrl },
        error instanceof Error ? error : undefined
      );
      return false;
    }
  }

  /**
   * Fetches available models from the API, under the `modelList` budget.
   *
   * @param apiKey - API key for authentication
   * @returns Sorted array of model IDs, or empty array on failure
   */
  async getAvailableModels(apiKey: string): Promise<string[]> {
    // For providers that require API key, return empty if not provided
    if (this.requireApiKey && !apiKey) {
      this.logger.error(`${this.providerName} provider requires an API key to fetch models`, {
        context: `${this.providerName}Provider.getAvailableModels`,
      });
      return [];
    }

    try {
      const client = this.createClient(apiKey, 'modelList');
      const models = await client.models.list();
      const modelList = models.data.map((m) => m.id).sort();
      this.logger.debug(`Listed ${this.providerName} models`, {
        context: `${this.providerName}Provider.getAvailableModels`,
        count: modelList.length,
      });
      return modelList;
    } catch (error) {
      this.logger.error(
        `Failed to fetch ${this.providerName} models`,
        { context: `${this.providerName}Provider.getAvailableModels`, baseUrl: this.baseUrl },
        error instanceof Error ? error : undefined
      );
      return [];
    }
  }
}

/** An attachment as an image URL a server can read: its bytes, else an absolute http(s) URL. */
function imageUrlFor(attachment: FileAttachment): string | null {
  if (attachment.data) return `data:${attachment.mimeType};base64,${attachment.data}`;
  if (attachment.url && /^https?:\/\//i.test(attachment.url)) return attachment.url;
  return null;
}
