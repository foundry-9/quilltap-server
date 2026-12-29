/**
 * llama.cpp Provider Implementation for Quilltap Plugin
 *
 * Talks to `llama-server` over its OpenAI-shaped `/v1/chat/completions` route
 * with a plain `fetch`, because the parts that make llama.cpp worth a provider
 * of its own are the parts an OpenAI SDK does not model: `reasoning_content`
 * deltas, `prompt_progress` chunks, the `timings` object, and a body that
 * carries sampler keys OpenAI has never heard of.
 */

import type { LLMMessage, LLMParams, LLMResponse, StreamChunk, TextProvider } from '@quilltap/plugin-sdk';
import {
  buildRequestAbortSignal,
  collapseLeadingSystemMessages,
  createPluginLogger,
  openWithFirstByteTimeout,
  resolveProfileTimeoutMs,
  resolveRequestTimeoutMs,
} from '@quilltap/plugin-sdk/runtime';
import {
  applyLlamaCppProfileParameters,
  isThinkingEnabled,
} from './profile-options';
import {
  checkConnection,
  describeHttpError,
  listModelIds,
  llamaCppRequest,
  normalizeBaseUrl,
  readErrorBody,
} from './server-info';

const logger = createPluginLogger('qtap-plugin-llamacpp');

/** Image types llama-server's multimodal loader decodes. */
export const LLAMA_CPP_SUPPORTED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/**
 * The least often a progress heartbeat is passed up while the server reads a
 * prompt. The host's stall watchdog allows minutes of silence, so this only
 * has to be comfortably inside that.
 */
const PROGRESS_HEARTBEAT_MS = 5_000;

type AttachmentResults = { sent: string[]; failed: { id: string; error: string }[] };

interface WireToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface WireUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

interface WireTimings {
  cache_n?: number;
  prompt_n?: number;
  prompt_ms?: number;
  prompt_per_second?: number;
  predicted_n?: number;
  predicted_ms?: number;
  predicted_per_second?: number;
}

/**
 * Normalize llama-server's usage for the host.
 *
 * `prompt_tokens` counts the whole prompt, including the part the server
 * reused from its KV cache (`prompt_tokens_details.cached_tokens`, the same
 * number as `timings.cache_n`). Quilltap's budgets sum `totalTokens` and must
 * not be charged for cache hits, so they are subtracted here at the source and
 * reported separately as `cacheUsage`.
 */
export function normalizeLlamaCppUsage(
  usage: WireUsage | undefined,
  timings: WireTimings | undefined
): {
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  cacheUsage?: { cachedTokens: number; cacheReadInputTokens: number };
} {
  const rawPrompt = usage?.prompt_tokens ?? (timings ? (timings.prompt_n ?? 0) + (timings.cache_n ?? 0) : 0);
  const completionTokens = usage?.completion_tokens ?? timings?.predicted_n ?? 0;
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? timings?.cache_n ?? 0;
  const promptTokens = Math.max(0, rawPrompt - cached);
  return {
    usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
    ...(cached > 0 ? { cacheUsage: { cachedTokens: cached, cacheReadInputTokens: cached } } : {}),
  };
}

function toResponseFormat(params: LLMParams): Record<string, unknown> | undefined {
  const format = params.responseFormat;
  if (!format || format.type === 'text') return undefined;
  if (format.type === 'json_schema' && format.jsonSchema) {
    return {
      type: 'json_schema',
      json_schema: {
        name: format.jsonSchema.name,
        strict: format.jsonSchema.strict,
        schema: format.jsonSchema.schema,
      },
    };
  }
  return { type: 'json_object' };
}

/**
 * The finish reason of a reply. A plain stop with tool calls reads as
 * `tool_calls`. Any other reason is kept: when the reply reached its output
 * limit or a filter ended it, the last call was cut off, and the host must know
 * that before it runs any of them.
 *
 * `null` when the server gave no reason, calls or not: a stream closed partway
 * looks like that, and the host decides what to make of it (#1091).
 */
function resolveFinishReason(reported: unknown, hasToolCalls: boolean): string | null {
  if (typeof reported !== 'string' || !reported) return null;
  return hasToolCalls && reported === 'stop' ? 'tool_calls' : reported;
}

// `params.cacheKey` is ignored: llama-server keeps its own per-slot KV cache
// and picks the slot with the longest matching prefix by itself.
export class LlamaCppProvider implements TextProvider {
  readonly supportsFileAttachments = true;
  readonly supportedMimeTypes = LLAMA_CPP_SUPPORTED_MIME_TYPES;
  readonly supportsWebSearch = false;
  private readonly baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }

  /**
   * Map one message to the wire shape, serialising image attachments as
   * `image_url` parts. Whether the loaded model can *read* a picture is the
   * profile's Image Upload tick (seeded from `/props` by Auto-Configure); a
   * server with no vision projector answers with an error of its own.
   */
  private mapMessage(m: LLMMessage, results: AttachmentResults): Record<string, unknown> {
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    }
    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: tc.type, function: tc.function })),
      };
    }

    const imageParts: Record<string, unknown>[] = [];
    for (const attachment of m.attachments ?? []) {
      if (!this.supportedMimeTypes.includes(attachment.mimeType)) {
        results.failed.push({
          id: attachment.id,
          error: `Unsupported file type: ${attachment.mimeType}. llama.cpp accepts: ${this.supportedMimeTypes.join(', ')}`,
        });
        continue;
      }
      if (!attachment.data) {
        results.failed.push({ id: attachment.id, error: 'Attachment data was not loaded' });
        continue;
      }
      imageParts.push({
        type: 'image_url',
        image_url: { url: `data:${attachment.mimeType};base64,${attachment.data}` },
      });
      results.sent.push(attachment.id);
    }

    if (imageParts.length === 0) {
      return { role: m.role, content: m.content };
    }
    return {
      role: m.role,
      content: [...(m.content ? [{ type: 'text', text: m.content }] : []), ...imageParts],
    };
  }

  /**
   * Build the `/v1/chat/completions` request body — the ONE build both
   * sendMessage and streamMessage call, so the streaming and non-streaming
   * shapes cannot drift apart.
   */
  private buildRequestBody(
    params: LLMParams,
    stream: boolean
  ): { body: Record<string, unknown>; attachmentResults: AttachmentResults } {
    const attachmentResults: AttachmentResults = { sent: [], failed: [] };

    const mapped = params.messages
      // A tool result with no call id cannot be matched to its call.
      .filter((m) => !(m.role === 'tool' && !m.toolCallId))
      .map((m) => this.mapMessage(m, attachmentResults));

    // LOAD-BEARING: llama-server hands the array to the *model's own* chat
    // template, and the Qwen family — plus several Llama- and Gemma-derived
    // templates — `raise_exception` on any system message after index 0
    // (measured: a 500 "System message must be at the beginning"). Quilltap's
    // context builder deliberately emits up to three leading system blocks so
    // its cache breakpoints survive. Fold the run here, where the endpoint's
    // constraint is known (Bug 82).
    const messages = collapseLeadingSystemMessages(
      mapped as Array<Record<string, unknown> & { role: string; content?: string | null }>
    );

    const body: Record<string, unknown> = {
      model: params.model,
      messages,
      max_tokens: params.maxTokens ?? 4096,
    };
    if (params.temperature !== undefined) body.temperature = params.temperature;
    if (params.topP !== undefined) body.top_p = params.topP;
    if (params.stop !== undefined) body.stop = params.stop;
    if (params.seed !== undefined) body.seed = params.seed;

    const responseFormat = toResponseFormat(params);
    if (responseFormat) body.response_format = responseFormat;

    if (stream) {
      body.stream = true;
      body.stream_options = { include_usage: true };
      // Ask for `prompt_progress` chunks: reading a long prompt on a large
      // model is minutes of otherwise silent work, and these are what tell a
      // slow server from a stalled one.
      body.return_progress = true;
    }

    // Sampler keys and the thinking switches the profile may set.
    applyLlamaCppProfileParameters(body, params);

    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools;
      if (params.toolChoice !== undefined) body.tool_choice = params.toolChoice;
    }

    return { body, attachmentResults };
  }

  private describeBody(body: Record<string, unknown>): Record<string, unknown> {
    const { messages, tools, ...rest } = body;
    return {
      ...rest,
      messageCount: Array.isArray(messages) ? messages.length : 0,
      toolCount: Array.isArray(tools) ? tools.length : 0,
    };
  }

  private logTimings(context: string, model: string, timings: WireTimings | undefined): void {
    if (!timings) return;
    logger.debug('llama.cpp timings', {
      context,
      model,
      promptTokens: timings.prompt_n,
      cachedTokens: timings.cache_n,
      promptTokensPerSecond: timings.prompt_per_second,
      predictedTokens: timings.predicted_n,
      predictedTokensPerSecond: timings.predicted_per_second,
    });
  }

  async sendMessage(params: LLMParams, apiKey: string): Promise<LLMResponse> {
    const context = 'LlamaCppProvider.sendMessage';
    const { body, attachmentResults } = this.buildRequestBody(params, false);
    logger.debug('llama.cpp chat completion', { context, baseUrl: this.baseUrl, ...this.describeBody(body) });

    try {
      const response = await llamaCppRequest(this.baseUrl, '/v1/chat/completions', {
        method: 'POST',
        apiKey,
        body,
        // Non-streaming: the whole exchange is one JSON blob, so bounding the
        // entire request is right. A server that stops answering fails
        // instead of hanging.
        signal: buildRequestAbortSignal(params, resolveProfileTimeoutMs(params)),
      });

      const data = await response.json();
      const choice = data.choices?.[0];
      const message = choice?.message ?? {};
      const content = typeof message.content === 'string' ? message.content : '';
      const reasoningContent = typeof message.reasoning_content === 'string' ? message.reasoning_content : '';
      const toolCalls: WireToolCall[] | undefined =
        Array.isArray(message.tool_calls) && message.tool_calls.length > 0 ? message.tool_calls : undefined;
      const normalized = normalizeLlamaCppUsage(data.usage, data.timings);
      this.logTimings(context, params.model, data.timings);

      return {
        content,
        finishReason: resolveFinishReason(choice?.finish_reason, !!toolCalls),
        usage: normalized.usage,
        raw: data,
        attachmentResults,
        ...(toolCalls ? { toolCalls } : {}),
        ...(reasoningContent ? { reasoningContent } : {}),
        ...(normalized.cacheUsage ? { cacheUsage: normalized.cacheUsage } : {}),
      };
    } catch (error) {
      logger.error('llama.cpp sendMessage failed', { context, baseUrl: this.baseUrl }, error instanceof Error ? error : undefined);
      throw error;
    }
  }

  async *streamMessage(params: LLMParams, apiKey: string): AsyncGenerator<StreamChunk> {
    const context = 'LlamaCppProvider.streamMessage';
    const { body, attachmentResults } = this.buildRequestBody(params, true);
    logger.debug('llama.cpp chat completion stream', {
      context,
      baseUrl: this.baseUrl,
      thinking: isThinkingEnabled(params),
      hasImages: attachmentResults.sent.length > 0,
      ...this.describeBody(body),
    });

    try {
      // Bound how long the server may take to *accept* the request, not how
      // long it takes to finish: the timer is cleared once the response
      // headers land and the body streams unbounded (the host's stall
      // watchdog covers the body). Queueing behind a busy slot and a router
      // loading the model both happen before the headers, which is why the
      // budget is the profile's to set.
      const controller = new AbortController();
      const response = await openWithFirstByteTimeout(
        resolveRequestTimeoutMs(params, resolveProfileTimeoutMs(params)),
        (signal) => llamaCppRequest(this.baseUrl, '/v1/chat/completions', { method: 'POST', apiKey, body, signal }),
        controller
      );

      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('llama.cpp API error: the server sent no response body');
      }

      const decoder = new TextDecoder();
      // Carries the trailing partial line between reads; an SSE event can
      // straddle two network reads.
      let buffer = '';
      let totalContent = '';
      // The host expects reasoningContent CUMULATIVELY — the full
      // thinking-so-far each time.
      let reasoningSoFar = '';
      const toolCalls: WireToolCall[] = [];
      let finishReason: string | null = null;
      let wireUsage: WireUsage | undefined;
      let timings: WireTimings | undefined;
      let lastModel = params.model;
      let lastHeartbeat = Date.now();
      // False until the server ends the stream itself. Anything else that
      // leaves the loop — the consumer's `return()` on Stop or a stall, a
      // thrown error — must hang up, or llama-server keeps generating into a
      // socket nobody reads and holds its slot while it does.
      let streamEnded = false;

      try {
        while (true) {
          const { done, value } = await reader.read();
          buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = done ? '' : (lines.pop() ?? '');

          for (const line of lines) {
            // Lines that are not `data:` are SSE comments — the server's
            // keep-alive pings — and blank event separators.
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (!data || data === '[DONE]') continue;

            let chunk: any;
            try {
              chunk = JSON.parse(data);
            } catch (e) {
              logger.warn('Failed to parse llama.cpp stream line', {
                context,
                line: data.substring(0, 100),
                error: e instanceof Error ? e.message : String(e),
              });
              continue;
            }

            // A failure after the stream has opened arrives as an event, not
            // as an HTTP status.
            const streamError = readErrorBody(chunk);
            if (streamError) {
              throw describeHttpError(streamError.code ?? 500, JSON.stringify(chunk));
            }

            if (typeof chunk.model === 'string' && chunk.model) lastModel = chunk.model;
            if (chunk.usage) wireUsage = chunk.usage as WireUsage;
            if (chunk.timings) timings = chunk.timings as WireTimings;

            // While the server reads the prompt it has nothing to say but how
            // far along it is. Pass an empty chunk up now and then so the
            // host's watchdog sees a live stream rather than a silent one.
            if (chunk.prompt_progress) {
              const now = Date.now();
              if (now - lastHeartbeat >= PROGRESS_HEARTBEAT_MS) {
                lastHeartbeat = now;
                logger.debug('llama.cpp prompt progress', { context, model: lastModel, ...chunk.prompt_progress });
                yield { content: '', done: false };
              }
              continue;
            }

            const choice = chunk.choices?.[0];
            if (!choice) continue;
            if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
              finishReason = choice.finish_reason;
            }
            const delta = choice.delta ?? {};

            if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
              reasoningSoFar += delta.reasoning_content;
              yield { content: '', done: false, reasoningContent: reasoningSoFar };
            }

            if (typeof delta.content === 'string' && delta.content) {
              totalContent += delta.content;
              yield { content: delta.content, done: false };
            }

            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = typeof tc.index === 'number' ? tc.index : 0;
                if (!toolCalls[idx]) {
                  toolCalls[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } };
                }
                if (tc.id) toolCalls[idx].id = tc.id;
                if (tc.function?.name) toolCalls[idx].function.name += tc.function.name;
                if (tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments;
              }
            }
          }
          if (done) {
            streamEnded = true;
            break;
          }
        }
      } finally {
        if (!streamEnded) {
          logger.debug('llama.cpp stream left before it ended; cancelling the request', { context, model: lastModel });
          controller.abort();
          try {
            await reader.cancel();
          } catch {
            // Already closed or aborted; either way the socket is gone.
          }
        }
        reader.releaseLock();
      }

      const finalToolCalls = toolCalls.filter(Boolean);
      const finalFinishReason = resolveFinishReason(finishReason, finalToolCalls.length > 0);
      const normalized = normalizeLlamaCppUsage(wireUsage, timings);
      this.logTimings(context, lastModel, timings);
      logger.debug('llama.cpp stream finished', {
        context,
        model: lastModel,
        finishReason: finalFinishReason,
        toolCallCount: finalToolCalls.length,
        contentChars: totalContent.length,
        reasoningChars: reasoningSoFar.length,
        usage: normalized.usage,
        cacheUsage: normalized.cacheUsage,
      });

      // The OpenAI non-streaming shape, which is what the host's finish-reason
      // reader and `parseOpenAIToolCalls` both look for.
      const rawResponse = {
        model: lastModel,
        choices: [
          {
            finish_reason: finalFinishReason,
            message: {
              role: 'assistant',
              content: totalContent,
              ...(finalToolCalls.length > 0 ? { tool_calls: finalToolCalls } : {}),
            },
          },
        ],
        usage: wireUsage,
        timings,
      };

      yield {
        content: '',
        done: true,
        usage: normalized.usage,
        attachmentResults,
        rawResponse,
        rawProviderUsage: wireUsage || timings ? { ...(wireUsage ?? {}), ...(timings ? { timings } : {}) } : null,
        ...(normalized.cacheUsage ? { cacheUsage: normalized.cacheUsage } : {}),
        ...(reasoningSoFar ? { reasoningContent: reasoningSoFar } : {}),
      };
    } catch (error) {
      logger.error('llama.cpp streamMessage failed', { context, baseUrl: this.baseUrl }, error instanceof Error ? error : undefined);
      throw error;
    }
  }

  /**
   * Check the server is reachable and accepts the key. Returns false for a
   * refused key; throws, with a sentence worth showing, for everything else.
   */
  async validateApiKey(apiKey: string): Promise<boolean> {
    return checkConnection(this.baseUrl, apiKey);
  }

  getAvailableModels(apiKey: string): Promise<string[]> {
    return listModelIds(this.baseUrl, apiKey);
  }
}
