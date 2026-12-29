/**
 * OpenAI Provider Implementation for Quilltap Plugin
 *
 * Provides chat completion functionality using OpenAI's Responses API
 * Supports GPT models with multimodal capabilities (text + images)
 * Uses server-side tools for web search (web_search_preview)
 * Places explicit prompt-cache breakpoints on gpt-5.6+ (cache-breakpoints.ts)
 * Migrated from Chat Completions API to Responses API for better
 * cache utilization, reasoning model support, and future-proofing.
 */

import type OpenAI from 'openai';
import type { TextProvider, LLMParams, LLMResponse, StreamChunk, LLMMessage, TokenUsage, CacheUsage } from '@quilltap/plugin-sdk';
import { createPluginLogger, normalizeCacheUsage } from '@quilltap/plugin-sdk/runtime';
import { openAIClient } from '@quilltap/plugin-sdk/openai-compatible';
import { openAIBaseUrl } from './base-url';
import {
  isOpenAIChatModel,
  isOpenAIReasoningModel,
  isPromptCacheControlRejection,
  supportsOpenAIExplicitCacheBreakpoints,
  supportsOpenAIExtendedCacheRetention,
} from './model-families';
import { applyOpenAICacheBreakpoints, stripPromptCacheControls } from './cache-breakpoints';

const logger = createPluginLogger('qtap-plugin-openai');

// OpenAI supports images in vision-capable models
const OPENAI_SUPPORTED_MIME_TYPES = [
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

export class OpenAIProvider implements TextProvider {
  readonly supportsFileAttachments = true;
  readonly supportedMimeTypes = OPENAI_SUPPORTED_MIME_TYPES;
  readonly supportsWebSearch = true;

  /**
   * Format messages from LLMMessage format to Responses API input format.
   * The first system message is extracted as top-level instructions.
   * Additional system messages become 'developer' role messages.
   */
  private formatMessagesForResponsesAPI(
    messages: LLMMessage[]
  ): { input: ResponsesInputItem[]; instructions: string | undefined; attachmentResults: { sent: string[]; failed: { id: string; error: string }[] } } {
    const sent: string[] = [];
    const failed: { id: string; error: string }[] = [];

    // Extract the first system message as top-level instructions
    let instructions: string | undefined;
    const inputMessages: LLMMessage[] = [];

    for (const msg of messages) {
      if (msg.role === 'system' && instructions === undefined) {
        instructions = msg.content;
      } else {
        inputMessages.push(msg);
      }
    }

    const input: ResponsesInputItem[] = [];

    for (const msg of inputMessages) {
      // Additional system messages become 'developer' role in Responses API
      if (msg.role === 'system') {
        input.push({
          type: 'message' as const,
          role: 'developer' as const,
          content: msg.content,
        });
        continue;
      }

      // Tool result messages become function_call_output items
      if (msg.role === 'tool') {
        if (msg.toolCallId) {
          input.push({
            type: 'function_call_output' as const,
            call_id: msg.toolCallId,
            output: msg.content,
          });
        } else {
          logger.debug('Skipping tool message without toolCallId', {
            context: 'OpenAIProvider.formatMessagesForResponsesAPI',
          });
        }
        continue;
      }

      // Assistant messages: emit text content + any tool calls as separate items
      if (msg.role === 'assistant') {
        input.push({
          type: 'message' as const,
          role: 'assistant' as const,
          content: msg.content,
        });

        // Emit function_call items for each tool call
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          for (const tc of msg.toolCalls) {
            input.push({
              type: 'function_call' as const,
              call_id: tc.id,
              name: tc.function.name,
              arguments: tc.function.arguments,
            } as ResponsesInputItem);
          }
        }
        continue;
      }

      // User messages need content array format for image support
      const content: Array<OpenAI.Responses.ResponseInputText | OpenAI.Responses.ResponseInputImage> = [];

      if (msg.content) {
        content.push({ type: 'input_text', text: msg.content });
      }

      // Add file attachments
      if (msg.attachments && msg.attachments.length > 0) {
        for (const attachment of msg.attachments) {
          if (!this.supportedMimeTypes.includes(attachment.mimeType)) {
            failed.push({
              id: attachment.id,
              error: `Unsupported file type: ${attachment.mimeType}. OpenAI supports: ${this.supportedMimeTypes.join(', ')}`,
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

          content.push({
            type: 'input_image',
            image_url: `data:${attachment.mimeType};base64,${attachment.data}`,
            detail: 'auto',
          });
          sent.push(attachment.id);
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

    return { input, instructions, attachmentResults: { sent, failed } };
  }

  /**
   * Convert Chat Completions-format tools to Responses API function tools
   */
  private formatToolsForResponsesAPI(
    tools: LLMParams['tools']
  ): OpenAI.Responses.FunctionTool[] {
    if (!tools || tools.length === 0) return [];

    return tools.map((tool) => {
      const chatTool = tool as { type: string; function: { name: string; description?: string; parameters: Record<string, unknown> } };
      const fn = chatTool.function;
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
   * Build raw response object compatible with Chat Completions format.
   * This ensures the streaming service, tool call parser, Inspector,
   * and chat log storage all continue to work without changes.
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
      logger.debug('OpenAI: dropped tool calls with no function name', {
        context: 'OpenAIProvider.buildRawResponse',
        dropped: nameless,
      });
    }

    const refusal = this.refusalOf(response);
    if (refusal.refused) {
      logger.debug('Provider refused; its sentence travels on the raw response', {
        context: 'OpenAIProvider.buildRawResponse',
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
          content: this.extractOutputText(response),
          tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
          // The provider's own sentence when it refused, where OpenAI's chat
          // shape keeps it — beside the reply, never in it: the host reads a
          // stated refusal only on an empty reply (#640).
          refusal: refusal.text || undefined,
        },
        // The real reason, not a guess: `content_filter` on an incomplete
        // response and `refusal` on a refused one are what tell the host a
        // moderation stop from an empty body. Streaming and non-streaming
        // both build their raw response here, so both carry it.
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
   * The reply text of a Responses API response. The SDK adds `output_text`
   * only to non-streamed responses; the final response of a stream has none,
   * so the text is read from the message items' `output_text` parts when the
   * convenience field is absent or empty (as Grok's provider does).
   */
  private extractOutputText(response: ResponsesResponse): string {
    if (typeof response.output_text === 'string' && response.output_text) {
      return response.output_text;
    }
    let text = '';
    for (const item of response.output) {
      if (item.type === 'message') {
        for (const part of item.content) {
          if (part.type === 'output_text') text += part.text;
        }
      }
    }
    return text;
  }

  /**
   * The Responses API `tool_choice` for the caller's `toolChoice`: the string
   * modes pass through; a named function moves its name up a level
   * (`{ type: 'function', name }`, not Chat Completions' nested `function`).
   */
  private toResponsesToolChoice(
    toolChoice: NonNullable<LLMParams['toolChoice']>
  ): OpenAI.Responses.ResponseCreateParams['tool_choice'] {
    if (typeof toolChoice === 'string') return toolChoice;
    return { type: 'function', name: toolChoice.function.name };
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
   * Build the text format configuration for structured output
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
   * Build the common request parameters shared between sendMessage and streamMessage
   */
  private buildBaseRequestParams(
    params: LLMParams,
    input: ResponsesInputItem[],
    instructions: string | undefined,
  ): Omit<OpenAI.Responses.ResponseCreateParamsNonStreaming, 'stream'> {
    const isReasoning = isOpenAIReasoningModel(params.model);

    const requestParams: Record<string, unknown> = {
      model: params.model,
      input,
      store: false,
      max_output_tokens: params.maxTokens ?? 4096,
    };

    if (instructions) {
      requestParams.instructions = instructions;
    }

    if (!isReasoning) {
      requestParams.top_p = params.topP ?? 1;
      if (params.temperature !== undefined) {
        requestParams.temperature = params.temperature;
      }
    } else {
      if (!params.strictMaxTokens) {
        // Full reasoning model minimum for chat messages
        const minTokensForReasoning = 4096;
        if ((params.maxTokens ?? 0) < minTokensForReasoning) {
          requestParams.max_output_tokens = minTokensForReasoning;
        }
        // Per-profile reasoning effort applies in the normal (non-strict) path.
        // Strict mode is reserved for background tasks and forces 'low' below.
        const reasoningEffort = params.profileParameters?.reasoningEffort;
        // When reasoningSummary is enabled, request the summary surface so we can
        // capture chain-of-thought (raw o-series reasoning is encrypted).
        const includeSummary = params.profileParameters?.reasoningSummary === true;
        if (
          typeof reasoningEffort === 'string' &&
          ['minimal', 'low', 'medium', 'high'].includes(reasoningEffort)
        ) {
          requestParams.reasoning = includeSummary
            ? { effort: reasoningEffort, summary: 'auto' }
            : { effort: reasoningEffort };
        } else if (includeSummary) {
          requestParams.reasoning = { summary: 'auto' };
        }
      } else {
        // Strict mode: use low reasoning effort so the model doesn't burn
        // the entire output budget on thinking. This is for background tasks
        // (summarization, keyword extraction) that don't need deep reasoning.
        requestParams.reasoning = { effort: 'low' };
      }
    }

    const tools: ResponsesTool[] = [];
    if (params.webSearchEnabled) {
      tools.push({ type: 'web_search_preview' });
      requestParams.include = ['web_search_call.action.sources'];
    }
    if (params.tools && params.tools.length > 0) {
      tools.push(...this.formatToolsForResponsesAPI(params.tools));
    }
    if (tools.length > 0) {
      requestParams.tools = tools;
      if (params.toolChoice) {
        requestParams.tool_choice = this.toResponsesToolChoice(params.toolChoice);
        logger.debug('Tool choice set by the caller', {
          context: 'OpenAIProvider.buildBaseRequestParams',
          toolChoice: requestParams.tool_choice,
        });
      }
    }

    const textConfig: OpenAI.Responses.ResponseTextConfig =
      this.buildTextConfig(params.responseFormat) ?? {};
    const verbosity = params.profileParameters?.verbosity;
    if (typeof verbosity === 'string' && ['low', 'medium', 'high'].includes(verbosity)) {
      textConfig.verbosity = verbosity as 'low' | 'medium' | 'high';
    }
    if (Object.keys(textConfig).length > 0) {
      requestParams.text = textConfig;
    }

    // Pin sticky cache routing. Without prompt_cache_key, requests above
    // ~15 RPM/key shard across machines and degrade hit rate. Quilltap
    // builds a per-character key in lib/llm/cache-key.ts.
    const hasCacheKey = typeof params.cacheKey === 'string' && params.cacheKey.length > 0;
    if (hasCacheKey) {
      requestParams.prompt_cache_key = params.cacheKey;
    }

    if (supportsOpenAIExplicitCacheBreakpoints(params.model)) {
      // gpt-5.6+ reuses a prefix only at a cache boundary; the implicit one
      // lands after the turn-variable final message and is never read back.
      // Place the boundaries ourselves and switch the implicit one off. The
      // 30-minute default TTL is kept (`prompt_cache_retention` is deprecated
      // for these models).
      const placed = applyOpenAICacheBreakpoints(input);
      if (placed > 0) {
        requestParams.prompt_cache_options = { mode: 'explicit' };
      }
      logger.debug('Placed explicit prompt-cache breakpoints', {
        context: 'OpenAIProvider.buildBaseRequestParams',
        model: params.model,
        breakpoints: placed,
        inputItems: input.length,
      });
    } else if (hasCacheKey && supportsOpenAIExtendedCacheRetention(params.model)) {
      requestParams.prompt_cache_retention = '24h';
    }

    if (params.stop) {
      const stopArr = Array.isArray(params.stop) ? params.stop : [params.stop];
      if (stopArr.length > 0) {
        requestParams.stop = stopArr;
      }
    }

    return requestParams as Omit<OpenAI.Responses.ResponseCreateParamsNonStreaming, 'stream'>;
  }

  /**
   * Quilltap's usage from a Responses API usage block. OpenAI folds
   * `cached_tokens` into `input_tokens`; `normalizeCacheUsage` takes the
   * cache reads out of prompt and total (so cached input is not charged
   * against budgets or cost) and reports them in `cacheUsage` for display.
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
   * Build LLMResponse from a Responses API response
   */
  private buildLLMResponse(
    response: ResponsesResponse,
    attachmentResults: { sent: string[]; failed: { id: string; error: string }[] },
  ): LLMResponse {
    const { usage, cacheUsage } = this.usageOf(response);

    // Extract reasoning summary from the response output (reasoning items with summary text).
    // Raw o-series reasoning is encrypted; the summary is the only capturable surface.
    let reasoningContent = '';
    for (const item of response.output) {
      if ((item as any).type === 'reasoning') {
        const summaryArr = (item as any).summary;
        if (Array.isArray(summaryArr)) {
          for (const part of summaryArr) {
            if (part.type === 'summary_text' && part.text) {
              reasoningContent += part.text;
            }
          }
        }
      }
    }

    return {
      content: this.extractOutputText(response),
      finishReason: this.getFinishReason(response),
      usage,
      raw: this.buildRawResponse(response),
      attachmentResults,
      ...(cacheUsage ? { cacheUsage } : {}),
      ...(reasoningContent ? { reasoningContent } : {}),
    };
  }

  /**
   * `client.responses.create`, retried once without any prompt-cache control
   * (`prompt_cache_retention`, `prompt_cache_options`, breakpoints) if the API
   * rejects one. Support for a new model is inferred from its generation
   * (model-families.ts); this keeps a wrong inference from failing the turn.
   */
  private async createResponse(
    client: OpenAI,
    requestParams: OpenAI.Responses.ResponseCreateParamsNonStreaming,
  ): Promise<OpenAI.Responses.Response>;
  private async createResponse(
    client: OpenAI,
    requestParams: OpenAI.Responses.ResponseCreateParamsStreaming,
  ): Promise<AsyncIterable<ResponsesStreamEvent>>;
  private async createResponse(
    client: OpenAI,
    requestParams: OpenAI.Responses.ResponseCreateParams,
  ): Promise<unknown> {
    try {
      return await client.responses.create(requestParams as any);
    } catch (error) {
      const withControls = requestParams as { prompt_cache_retention?: unknown; prompt_cache_options?: unknown };
      const hasControls = withControls.prompt_cache_retention !== undefined || withControls.prompt_cache_options !== undefined;
      if (!hasControls || !isPromptCacheControlRejection(error)) {
        throw error;
      }
      logger.warn('Model rejected a prompt-cache control; retrying without cache controls', {
        context: 'OpenAIProvider.createResponse',
        model: requestParams.model,
        error: error instanceof Error ? error.message : String(error),
      });
      return await client.responses.create(stripPromptCacheControls(requestParams) as any);
    }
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
    return new Error(`OpenAI API error: ${error?.message || 'the response failed'}`);
  }

  async sendMessage(params: LLMParams, apiKey: string): Promise<LLMResponse> {
    // The turn's own budget: a caller-supplied one is a ceiling with no
    // retries; without one, five minutes and the SDK's two retries.
    const client = openAIClient({ apiKey, baseURL: openAIBaseUrl(), call: { requestTimeoutMs: params.requestTimeoutMs } });
    const { input, instructions, attachmentResults } = this.formatMessagesForResponsesAPI(params.messages);

    const baseParams = this.buildBaseRequestParams(params, input, instructions);

    // No previous_response_id chaining: requests are sent with `store: false`,
    // so there is never a stored response to chain from. Prompt caching does
    // the work chaining was meant to (see cache-breakpoints.ts).
    const requestParams: OpenAI.Responses.ResponseCreateParamsNonStreaming = {
      ...baseParams,
      stream: false,
    };

    const response = await this.createResponse(client, requestParams);

    if (response.error) {
      throw this.failedResponseError(response.error, 'OpenAIProvider.sendMessage');
    }

    return this.buildLLMResponse(response, attachmentResults);
  }

  async *streamMessage(params: LLMParams, apiKey: string): AsyncGenerator<StreamChunk> {
    // The turn's own budget: a caller-supplied one is a ceiling with no
    // retries; without one, five minutes and the SDK's two retries.
    const client = openAIClient({ apiKey, baseURL: openAIBaseUrl(), call: { requestTimeoutMs: params.requestTimeoutMs } });
    const { input, instructions, attachmentResults } = this.formatMessagesForResponsesAPI(params.messages);
    const baseParams = this.buildBaseRequestParams(params, input, instructions);

    // No previous_response_id chaining (see sendMessage).
    const requestParams: OpenAI.Responses.ResponseCreateParamsStreaming = {
      ...baseParams,
      stream: true,
    };
    const stream = await this.createResponse(client, requestParams) as AsyncIterable<ResponsesStreamEvent>;

    let finalResponse: ResponsesResponse | null = null;
    let streamReasoning = '';

    for await (const event of stream) {
      if (event.type === 'response.output_text.delta') {
        yield {
          content: event.delta,
          done: false,
        };
      } else if (event.type === 'response.reasoning_summary_text.delta') {
        // Cumulative: append delta to accumulator and emit the full string
        streamReasoning += (event as any).delta;
        yield { content: '', done: false, reasoningContent: streamReasoning };
      } else if (event.type === 'response.failed') {
        // The provider failed the response mid-stream: the same error the
        // non-streamed path throws, never an empty done chunk (#542).
        throw this.failedResponseError(event.response.error, 'OpenAIProvider.streamMessage');
      } else if (event.type === 'error') {
        // The SDK throws an event whose SSE name is `error`, and hands over one
        // that only its own `type` names (L335).
        throw this.failedResponseError(event, 'OpenAIProvider.streamMessage');
      } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
        // An incomplete response (`incomplete_details.reason: 'content_filter'`)
        // ends the stream too, and its reason is the one the host needs.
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
        context: 'OpenAIProvider.streamMessage',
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
      const client = openAIClient({ apiKey, baseURL: openAIBaseUrl(), call: 'keyCheck' });
      await client.models.list();
      return true;
    } catch (error) {
      logger.error('OpenAI API key validation failed', { context: 'OpenAIProvider.validateApiKey' }, error instanceof Error ? error : undefined);
      return false;
    }
  }

  async getAvailableModels(apiKey: string): Promise<string[]> {
    try {
      const client = openAIClient({ apiKey, baseURL: openAIBaseUrl(), call: 'modelList' });
      const models = await client.models.list();
      // Responses API-compatible chat models, by family and version (gpt-4 and
      // later, every o-series) so a new generation lists without a code change.
      const chatModels = models.data
        .filter((m) => isOpenAIChatModel(m.id))
        .map((m) => m.id)
        .sort();
      return chatModels;
    } catch (error) {
      logger.error('Failed to fetch OpenAI models', { context: 'OpenAIProvider.getAvailableModels' }, error instanceof Error ? error : undefined);
      return [];
    }
  }

}
