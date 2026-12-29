/**
 * Grok Provider Implementation for Quilltap Plugin
 *
 * Provides chat completion functionality using Grok's Responses API
 * via the OpenAI SDK pointed at https://api.x.ai/v1
 * Supports Grok models with multimodal capabilities (text + images)
 * Uses server-side tools for web search (web_search, x_search)
 */

import type OpenAI from 'openai';
import type { TextProvider, LLMParams, LLMResponse, StreamChunk, LLMMessage, TokenUsage, CacheUsage } from '@quilltap/plugin-sdk';
import { createPluginLogger, decodeBase64Text, normalizeCacheUsage } from '@quilltap/plugin-sdk/runtime';
import { openAIClient } from '@quilltap/plugin-sdk/openai-compatible';

const logger = createPluginLogger('qtap-plugin-grok');

// Grok supports images (text/PDF handled via fallback system)
const GROK_SUPPORTED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
];

// SDK types for the Responses API
type ResponsesInputItem = OpenAI.Responses.ResponseInputItem;
type ResponsesTool = OpenAI.Responses.Tool;
type ResponsesResponse = OpenAI.Responses.Response;
type ResponsesStreamEvent = OpenAI.Responses.ResponseStreamEvent;

/**
 * xAI's Responses endpoint accepts `stop` sequences; OpenAI's Responses API
 * does not model them, so the SDK types omit the field. Quilltap sends them
 * deliberately — this records the divergence in one place instead of casting at
 * each assignment. (The other two xAI extensions, the `x_search` tool and the
 * `citations` include value, are value-level and cast at their use sites.)
 */
type WithGrokStop<T> = T & { stop?: string[] };

export class GrokProvider implements TextProvider {
  private readonly baseUrl = 'https://api.x.ai/v1';
  readonly supportsFileAttachments = true;
  readonly supportedMimeTypes = GROK_SUPPORTED_MIME_TYPES;
  readonly supportsWebSearch = true;

  /**
   * Whether an attachment MIME type has a handler behind the gate. Images send
   * inline; `text/*` embeds inline; PDF reaches the honest "requires Grok Files
   * API" arm. Anything else falls to the generic "unsupported" rejection. The
   * previous gate was images-only, which made the text and PDF arms dead code.
   */
  private isHandledMimeType(mimeType: string): boolean {
    return (
      this.supportedMimeTypes.includes(mimeType) ||
      mimeType.startsWith('text/') ||
      mimeType === 'application/pdf'
    );
  }

  /**
   * Format messages from LLMMessage format to Responses API format.
   * Grok uses 'system' role directly in the input array — the `instructions`
   * parameter is NOT supported by xAI and will cause an error.
   */
  private formatMessagesForResponsesAPI(
    messages: LLMMessage[]
  ): { input: ResponsesInputItem[]; attachmentResults: { sent: string[]; failed: { id: string; error: string }[] } } {
    const sent: string[] = [];
    const failed: { id: string; error: string }[] = [];

    const input: ResponsesInputItem[] = [];

    for (const msg of messages) {
      // Tool result messages → function_call_output items
      if (msg.role === 'tool') {
        if (!msg.toolCallId) {
          logger.debug('Skipping tool message without toolCallId', {
            context: 'GrokProvider.formatMessagesForResponsesAPI',
          });
          continue;
        }
        input.push({
          type: 'function_call_output',
          call_id: msg.toolCallId,
          output: msg.content,
        } as ResponsesInputItem);
        continue;
      }

      // System messages stay as 'system' role (xAI doesn't support 'developer' or 'instructions')
      if (msg.role === 'system') {
        input.push({
          type: 'message' as const,
          role: 'system' as const,
          content: msg.content,
        });
        continue;
      }

      // Assistant messages — may include tool calls
      if (msg.role === 'assistant') {
        // Always emit the text content as a message
        input.push({
          type: 'message' as const,
          role: 'assistant' as const,
          content: msg.content,
        });
        // If the assistant invoked tools, emit function_call items
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          for (const tc of msg.toolCalls) {
            input.push({
              type: 'function_call',
              call_id: tc.id,
              name: tc.function.name,
              arguments: tc.function.arguments,
            } as ResponsesInputItem);
          }
        }
        continue;
      }

      // User messages need content array format
      const content: Array<OpenAI.Responses.ResponseInputText | OpenAI.Responses.ResponseInputImage> = [];

      if (msg.content) {
        content.push({ type: 'input_text', text: msg.content });
      }

      // Add file attachments
      if (msg.attachments && msg.attachments.length > 0) {
        for (const attachment of msg.attachments) {
          if (!this.isHandledMimeType(attachment.mimeType)) {
            failed.push({
              id: attachment.id,
              error: `Unsupported file type: ${attachment.mimeType}. Grok supports: ${this.supportedMimeTypes.join(', ')}, text/*`,
            });
            continue;
          }

          if (!attachment.data) {
            failed.push({
              id: attachment.id,
              error: 'File data not loaded',
            });
            continue;
          }

          // For images, use input_image format
          if (attachment.mimeType.startsWith('image/')) {
            content.push({
              type: 'input_image',
              image_url: `data:${attachment.mimeType};base64,${attachment.data}`,
              detail: 'auto',
            });
            sent.push(attachment.id);
          } else if (attachment.mimeType.startsWith('text/')) {
            // For text files, embed as text content. `data` may be raw text or
            // base64; decodeBase64Text round-trips to tell which (a bare decode
            // would mangle already-plain text — see the helper).
            const textContent = decodeBase64Text(attachment.data);
            content.push({
              type: 'input_text',
              text: `[File: ${attachment.filename}]\n${textContent}`,
            });
            sent.push(attachment.id);
          } else {
            failed.push({
              id: attachment.id,
              error: 'PDF and binary document support requires Grok Files API (not yet implemented)',
            });
          }
        }
      }

      // If no content was added, add empty text to avoid empty content array
      if (content.length === 0) {
        content.push({ type: 'input_text', text: '' });
      }

      input.push({
        type: 'message' as const,
        role: 'user' as const,
        content,
      });
    }

    return { input, attachmentResults: { sent, failed } };
  }

  /**
   * Convert OpenAI-format tools to Responses API function tools
   */
  private formatToolsForResponsesAPI(
    tools: LLMParams['tools']
  ): OpenAI.Responses.FunctionTool[] {
    if (!tools || tools.length === 0) return [];

    return tools.map((tool) => {
      const openAITool = tool as { type: string; function: { name: string; description?: string; parameters: Record<string, unknown> } };
      const fn = openAITool.function;
      return {
        type: 'function' as const,
        name: fn.name,
        description: fn.description ?? undefined,
        parameters: fn.parameters,
        strict: false,
      };
    });
  }

  /**
   * The Responses API `text` config for a structured-output request:
   * `json_object`, or `json_schema` with its name, schema and strictness.
   * Nothing for plain text.
   */
  private buildTextConfig(responseFormat?: LLMParams['responseFormat']): OpenAI.Responses.ResponseTextConfig | undefined {
    if (!responseFormat) return undefined;
    if (responseFormat.type === 'json_object') {
      return { format: { type: 'json_object' } };
    }
    if (responseFormat.type === 'json_schema' && responseFormat.jsonSchema) {
      return {
        format: {
          type: 'json_schema',
          name: responseFormat.jsonSchema.name || 'response',
          schema: responseFormat.jsonSchema.schema as Record<string, unknown>,
          strict: responseFormat.jsonSchema.strict ?? true,
        },
      };
    }
    return undefined;
  }

  /**
   * The caller's options both request builders share: `tool_choice` (when
   * tools are sent), the response format (`text.format`) and the profile's
   * verbosity (`text.verbosity`).
   */
  private applyCallerOptions(
    requestParams: OpenAI.Responses.ResponseCreateParams,
    params: LLMParams,
    context: string
  ): void {
    if (params.toolChoice && requestParams.tools && requestParams.tools.length > 0) {
      // The string modes pass through; a named function moves its name up a
      // level (`{ type: 'function', name }`).
      requestParams.tool_choice = typeof params.toolChoice === 'string'
        ? params.toolChoice
        : { type: 'function', name: params.toolChoice.function.name };
    }

    const textConfig: OpenAI.Responses.ResponseTextConfig = this.buildTextConfig(params.responseFormat) ?? {};
    const verbosity = params.profileParameters?.verbosity;
    if (typeof verbosity === 'string' && ['low', 'medium', 'high'].includes(verbosity)) {
      textConfig.verbosity = verbosity as 'low' | 'medium' | 'high';
    }
    if (Object.keys(textConfig).length > 0) {
      requestParams.text = textConfig;
    }

    if (requestParams.tool_choice !== undefined || requestParams.text !== undefined) {
      logger.debug('Applied the caller\'s tool choice and text options', {
        context,
        toolChoice: requestParams.tool_choice,
        textFormat: requestParams.text?.format?.type,
        verbosity: requestParams.text?.verbosity,
      });
    }
  }

  /**
   * Extract text content from Responses API response.
   * Used as fallback when output_text may not be populated by xAI.
   */
  private extractTextFromResponse(response: ResponsesResponse): string {
    // Prefer the SDK's convenience field if available
    if (response.output_text) {
      return response.output_text;
    }
    // Fallback: manually extract from output items
    let text = '';
    for (const item of response.output) {
      if (item.type === 'message') {
        for (const content of item.content) {
          if (content.type === 'output_text') {
            text += content.text;
          }
        }
      }
    }
    return text;
  }

  /**
   * Extract a reasoning summary from the response output. Reasoning items carry
   * a `summary` array of `summary_text` parts when a summary was requested and
   * the model produced one. DISPLAY ONLY — never re-fed to the model.
   */
  private extractReasoningFromResponse(response: ResponsesResponse): string {
    let reasoning = '';
    for (const item of response.output) {
      if ((item as { type?: string }).type === 'reasoning') {
        const summaryArr = (item as { summary?: unknown }).summary;
        if (Array.isArray(summaryArr)) {
          for (const part of summaryArr) {
            if (part?.type === 'summary_text' && typeof part.text === 'string') {
              reasoning += part.text;
            }
          }
        }
      }
    }
    return reasoning;
  }

  /**
   * Build raw response object compatible with Chat Completions format.
   * This ensures the tool call parser, Inspector, and chat log storage
   * all continue to work without changes.
   */
  private buildRawResponse(response: ResponsesResponse): Record<string, unknown> {
    const toolCalls: Array<{
      id: string;
      type: string;
      function: { name: string; arguments: string };
    }> = [];

    let nameless = 0;
    for (const item of response.output) {
      if (item.type === 'function_call') {
        // A call with no function name cannot be executed: dropped, as in
        // every OpenAI-style provider.
        if (!item.name) {
          nameless++;
          continue;
        }
        toolCalls.push({
          id: item.call_id,
          type: 'function',
          function: {
            name: item.name,
            arguments: item.arguments,
          },
        });
      }
    }

    if (nameless > 0) {
      logger.debug('Grok: dropped tool calls with no function name', {
        context: 'GrokProvider.buildRawResponse',
        dropped: nameless,
      });
    }

    const refusal = this.refusalOf(response);
    if (refusal.refused) {
      logger.debug('Provider refused; its sentence travels on the raw response', {
        context: 'GrokProvider.buildRawResponse',
        refusalLength: refusal.text.length,
      });
    }

    return {
      id: response.id,
      object: 'chat.completion',
      created: response.created_at,
      model: response.model,
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: this.extractTextFromResponse(response),
          tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
          // The provider's own sentence when it refused, where OpenAI's chat
          // shape keeps it — beside the reply, never in it: the host reads a
          // stated refusal only on an empty reply (#640).
          refusal: refusal.text || undefined,
        },
        // The real reason, so the host can tell a moderation stop
        // (`content_filter`, `refusal`) from an empty body on both paths.
        finish_reason: this.getFinishReason(response),
      }],
      usage: {
        prompt_tokens: response.usage?.input_tokens ?? 0,
        completion_tokens: response.usage?.output_tokens ?? 0,
        total_tokens: response.usage?.total_tokens ?? 0,
      },
    };
  }

  /**
   * Whether the model refused, and what it said: a `refusal` output item, or a
   * `refusal` content part inside a message item (the Responses API's two
   * shapes for it). The text is every refusal's sentence joined, trimmed;
   * empty when the provider refused without a word.
   */
  private refusalOf(response: ResponsesResponse): { refused: boolean; text: string } {
    type RefusalPart = { type?: string; refusal?: unknown };
    const texts: string[] = [];
    let refused = false;
    const take = (part: RefusalPart): void => {
      refused = true;
      if (typeof part.refusal === 'string' && part.refusal.trim()) texts.push(part.refusal.trim());
    };
    for (const item of response.output as unknown as Array<RefusalPart & { content?: RefusalPart[] }>) {
      if (item.type === 'refusal') take(item);
      if (item.type === 'message' && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (part?.type === 'refusal') take(part);
        }
      }
    }
    return { refused, text: texts.join(' ') };
  }

  /**
   * Determine finish reason from response
   */
  private getFinishReason(response: ResponsesResponse): string | null {
    // An incomplete response outranks a function_call in its output: a tool
    // call cut off mid-arguments must read as truncated, never as `tool_calls`,
    // or the host executes half-parsed arguments (#228).
    if (response.status === 'incomplete') return response.incomplete_details?.reason || 'length';

    for (const item of response.output) {
      if (item.type === 'function_call') {
        return 'tool_calls';
      }
    }

    if (this.refusalOf(response).refused) return 'refusal';

    if (response.status === 'completed') return 'stop';
    if (response.status === 'failed') return 'error';

    // Any other status does not say why the reply ended (#1091).
    return null;
  }

  /**
   * Quilltap's usage from a Responses API usage block. Grok folds
   * `cached_tokens` into `input_tokens`; `normalizeCacheUsage` takes the
   * cache reads out of prompt and total and reports them in `cacheUsage`.
   */
  private usageOf(response: ResponsesResponse): { usage: TokenUsage; cacheUsage?: CacheUsage } {
    return normalizeCacheUsage({
      prompt: response.usage?.input_tokens,
      completion: response.usage?.output_tokens,
      total: response.usage?.total_tokens,
      cacheReads: response.usage?.input_tokens_details?.cached_tokens,
    });
  }

  /**
   * The error for a response the provider failed, streamed or not: its
   * `error.message`, worded as the non-streamed path always has. An `error`
   * event of a stream holds the same two fields itself.
   */
  private failedResponseError(error: { code?: string | null; message?: string } | null | undefined, context: string): Error {
    logger.error('Responses API returned error', {
      context,
      code: error?.code,
      message: error?.message,
    });
    return new Error(`Grok API error: ${error?.message || 'the response failed'}`);
  }

  async sendMessage(params: LLMParams, apiKey: string): Promise<LLMResponse> {
    if (!apiKey) {
      throw new Error('Grok provider requires an API key');
    }

    // The turn's own budget: a caller-supplied one is a ceiling with no
    // retries; without one, five minutes and the SDK's two retries.
    const client = openAIClient({ apiKey, baseURL: this.baseUrl, call: { requestTimeoutMs: params.requestTimeoutMs } });
    const { input, attachmentResults } = this.formatMessagesForResponsesAPI(params.messages);

    const requestParams: WithGrokStop<OpenAI.Responses.ResponseCreateParamsNonStreaming> = {
      model: params.model,
      input,
      store: false, // Stateless operation - Quilltap manages history locally
      temperature: params.temperature ?? 0.7,
      max_output_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stream: false,
    };

    if (params.stop) {
      requestParams.stop = Array.isArray(params.stop) ? params.stop : [params.stop];
    }

    // Pin sticky cache routing. Grok caches per-server, so requests without
    // a stable key round-robin across machines and effectively never hit cache.
    // Quilltap builds a per-character key in lib/llm/cache-key.ts.
    if (typeof params.cacheKey === 'string' && params.cacheKey.length > 0) {
      requestParams.prompt_cache_key = params.cacheKey;
    }

    // Opt-in reasoning summary. Only the reasoning Grok models return one, and
    // only when the summary surface is requested. Captured for DISPLAY ONLY —
    // never re-fed to the model. xAI may still return nothing.
    if (params.profileParameters?.reasoningSummary === true) {
      requestParams.reasoning = { summary: 'auto' };
    }

    // Build tools - server-side (web search) + client-side (function calling)
    const tools: ResponsesTool[] = [];

    if (params.webSearchEnabled) {
      // Grok uses web_search and x_search (not web_search_preview)
      tools.push({ type: 'web_search' } as ResponsesTool);
      // x_search is an xAI-only tool, absent from OpenAI's Tool union.
      tools.push({ type: 'x_search' } as unknown as ResponsesTool);
      // 'citations' is an xAI-only include value, absent from OpenAI's union.
      requestParams.include = ['citations'] as unknown as OpenAI.Responses.ResponseIncludable[];
    }

    if (params.tools && params.tools.length > 0) {
      const functionTools = this.formatToolsForResponsesAPI(params.tools);
      tools.push(...functionTools);
    }

    if (tools.length > 0) {
      requestParams.tools = tools;
    }

    this.applyCallerOptions(requestParams, params, 'GrokProvider.sendMessage');

    const response = await client.responses.create(requestParams);

    if (response.error) {
      throw this.failedResponseError(response.error, 'GrokProvider.sendMessage');
    }

    const text = this.extractTextFromResponse(response);
    const finishReason = this.getFinishReason(response);
    const raw = this.buildRawResponse(response);
    const reasoningContent = this.extractReasoningFromResponse(response);
    const { usage, cacheUsage } = this.usageOf(response);

    return {
      content: text,
      finishReason,
      usage,
      raw,
      attachmentResults,
      ...(cacheUsage ? { cacheUsage } : {}),
      ...(reasoningContent ? { reasoningContent } : {}),
    };
  }

  async *streamMessage(params: LLMParams, apiKey: string): AsyncGenerator<StreamChunk> {
    if (!apiKey) {
      throw new Error('Grok provider requires an API key');
    }

    // The turn's own budget: a caller-supplied one is a ceiling with no
    // retries; without one, five minutes and the SDK's two retries.
    const client = openAIClient({ apiKey, baseURL: this.baseUrl, call: { requestTimeoutMs: params.requestTimeoutMs } });
    const { input, attachmentResults } = this.formatMessagesForResponsesAPI(params.messages);

    const requestParams: WithGrokStop<OpenAI.Responses.ResponseCreateParamsStreaming> = {
      model: params.model,
      input,
      store: false,
      temperature: params.temperature ?? 0.7,
      max_output_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stream: true,
    };

    if (params.stop) {
      requestParams.stop = Array.isArray(params.stop) ? params.stop : [params.stop];
    }

    if (typeof params.cacheKey === 'string' && params.cacheKey.length > 0) {
      requestParams.prompt_cache_key = params.cacheKey;
    }

    // Opt-in reasoning summary (display only; never re-fed to the model).
    if (params.profileParameters?.reasoningSummary === true) {
      requestParams.reasoning = { summary: 'auto' };
    }

    const tools: ResponsesTool[] = [];

    if (params.webSearchEnabled) {
      tools.push({ type: 'web_search' } as ResponsesTool);
      // x_search is an xAI-only tool, absent from OpenAI's Tool union.
      tools.push({ type: 'x_search' } as unknown as ResponsesTool);
      // 'citations' is an xAI-only include value, absent from OpenAI's union.
      requestParams.include = ['citations'] as unknown as OpenAI.Responses.ResponseIncludable[];
    }

    if (params.tools && params.tools.length > 0) {
      const functionTools = this.formatToolsForResponsesAPI(params.tools);
      tools.push(...functionTools);
    }

    if (tools.length > 0) {
      requestParams.tools = tools;
    }

    this.applyCallerOptions(requestParams, params, 'GrokProvider.streamMessage');

    const stream = await client.responses.create(requestParams);

    let finalResponse: ResponsesResponse | null = null;
    let streamReasoning = '';

    for await (const event of stream as AsyncIterable<ResponsesStreamEvent>) {
      if (event.type === 'response.output_text.delta') {
        yield {
          content: event.delta,
          done: false,
        };
      } else if (event.type === 'response.reasoning_summary_text.delta') {
        // Cumulative: append the delta and emit the full accumulated string.
        // DISPLAY ONLY — never re-fed to the model.
        streamReasoning += (event as { delta?: string }).delta ?? '';
        yield { content: '', done: false, reasoningContent: streamReasoning };
      } else if (event.type === 'response.failed') {
        // The provider failed the response mid-stream: the same error the
        // non-streamed path throws, never an empty done chunk (#542).
        throw this.failedResponseError(event.response.error, 'GrokProvider.streamMessage');
      } else if (event.type === 'error') {
        // The SDK throws an event whose SSE name is `error`, and hands over one
        // that only its own `type` names (L335).
        throw this.failedResponseError(event, 'GrokProvider.streamMessage');
      } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
        // An incomplete response ends the stream too, and carries the reason.
        finalResponse = event.response;
      }
    }

    // Build final response
    if (finalResponse) {
      const raw = this.buildRawResponse(finalResponse);
      const { usage, cacheUsage } = this.usageOf(finalResponse);

      yield {
        content: '',
        done: true,
        usage,
        attachmentResults,
        rawResponse: raw,
        rawProviderUsage: (finalResponse.usage ?? null) as Record<string, unknown> | null,
        ...(cacheUsage ? { cacheUsage } : {}),
        ...(streamReasoning ? { reasoningContent: streamReasoning } : {}),
      };
    } else {
      logger.warn('Stream ended without response.completed event', {
        context: 'GrokProvider.streamMessage',
      });
      yield {
        content: '',
        done: true,
        usage: {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
        },
        attachmentResults,
      };
    }
  }

  async validateApiKey(apiKey: string): Promise<boolean> {
    try {
      const client = openAIClient({ apiKey, baseURL: this.baseUrl, call: 'keyCheck' });
      await client.models.list();
      return true;
    } catch (error) {
      logger.error('Grok API key validation failed', { context: 'GrokProvider.validateApiKey' }, error instanceof Error ? error : undefined);
      return false;
    }
  }

  async getAvailableModels(apiKey: string): Promise<string[]> {
    try {
      const client = openAIClient({ apiKey, baseURL: this.baseUrl, call: 'modelList' });
      const models = await client.models.list();
      const grokModels = models.data
        .map((m) => m.id)
        .sort();
      return grokModels;
    } catch (error) {
      logger.error('Failed to fetch Grok models', { context: 'GrokProvider.getAvailableModels' }, error instanceof Error ? error : undefined);
      return [];
    }
  }

}
