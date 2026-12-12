/**
 * DeepSeek Provider Implementation for Quilltap Plugin
 *
 * Extends the SDK's OpenAICompatibleProvider (the lent
 * `@quilltap/plugin-sdk/openai-compatible`) to talk to DeepSeek's
 * OpenAI-compatible Chat Completions API at https://api.deepseek.com.
 *
 * The base class owns the client, the one stream loop, sendMessage,
 * validateApiKey and getAvailableModels. What is DeepSeek's own:
 *
 *   - The request body: function tools and tool_choice (only when asked),
 *     response_format (JSON mode / JSON Schema), `user_id` for per-character
 *     KV-cache isolation, and the params DeepSeek ignores while thinking left
 *     out of a thinking turn
 *   - `reasoning_content` streamed as thinking, and sent back on an assistant
 *     turn that called tools
 *   - Prompt-cache hits read from `prompt_cache_hit_tokens`
 */

import type { LLMMessage, LLMParams } from '@quilltap/plugin-sdk';
import {
  OpenAICompatibleProvider,
  type ChatCompletionUsage,
  type OpenAICompatibleProviderConfig,
} from '@quilltap/plugin-sdk/openai-compatible';
import { STATIC_MODELS } from './models';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

// DeepSeek-specific profile parameters we forward verbatim into the
// request body. Allow-listed so a misconfigured profile cannot override
// model, messages, stream, etc. See https://api-docs.deepseek.com —
// `frequency_penalty` and `presence_penalty` are standard OpenAI params
// but DeepSeek calls them out specifically; `logprobs` and `top_logprobs`
// are supported on chat completions. `thinking` toggles reasoning mode
// (`{ type: 'enabled' | 'disabled' }`); `reasoning_effort` is `'high'`
// or `'max'` on DeepSeek's scale (low/medium fold to high, xhigh to max).
const DEEPSEEK_PROFILE_PARAM_ALLOWLIST = [
  'frequency_penalty',
  'presence_penalty',
  'logprobs',
  'top_logprobs',
  'thinking',
  'reasoning_effort',
] as const;

/**
 * Whether the request we are about to send will be answered by a thinking
 * turn.
 *
 * Two facts, in that order — the same shape the host's `evaluateThinkingTurn`
 * uses, and for the same reason:
 *
 *   1. **The profile's explicit choice.** `thinking: { type: 'enabled' }` or
 *      `{ type: 'disabled' }`, already normalized onto the body by
 *      `normalizeProfileParam`.
 *   2. **The model's own habit.** Absent a choice, the V4 models reason
 *      anyway — `deepseek-v4-flash` returns `reasoning_content` on a profile
 *      carrying `parameters: {}`, which is the default state.
 *
 * Reading only the body was the bug (bug 86): it answers "what did we ask
 * for?" when the question is "what will the model do?", so a profile that had
 * never touched the thinking option was judged not to be thinking and the
 * params below were sent into a request that ignores them.
 *
 * The model lookup is an exact id match against the static catalogue, matching
 * the host. A model DeepSeek serves that the catalogue does not list (an
 * experimental id, say) contributes no habit and falls to `false`.
 */
function willRunThinkingTurn(body: Record<string, unknown>): boolean {
  const thinking = body.thinking;
  if (typeof thinking === 'object' && thinking !== null) {
    const type = (thinking as { type?: string }).type;
    if (type === 'enabled') return true;
    if (type === 'disabled') return false;
  }

  const model = typeof body.model === 'string' ? body.model : undefined;
  if (!model) return false;
  return STATIC_MODELS.find((m) => m.id === model)?.thinksByDefault === true;
}

/**
 * Strip the params DeepSeek ignores while thinking, so we don't send
 * conflicting signals. Call after the profile params have been applied — it
 * reads `body.thinking` and `body.model`.
 */
function stripThinkingIncompatibleParams(body: Record<string, unknown>): void {
  if (!willRunThinkingTurn(body)) return;
  delete body.temperature;
  delete body.top_p;
  delete body.frequency_penalty;
  delete body.presence_penalty;
}

export class DeepSeekProvider extends OpenAICompatibleProvider {
  constructor(config?: Partial<OpenAICompatibleProviderConfig>) {
    super({
      baseUrl: config?.baseUrl ?? DEEPSEEK_BASE_URL,
      providerName: config?.providerName ?? 'DeepSeek',
      requireApiKey: config?.requireApiKey ?? true,
      attachmentErrorMessage:
        config?.attachmentErrorMessage ??
        'DeepSeek models do not accept file attachments. Send text-only messages.',
    });
  }

  /** DeepSeek streams its thinking as `reasoning_content`. */
  protected override readonly reasoningFields = ['reasoning_content'];

  /**
   * The final stream chunk always carries usage, the raw usage and a raw
   * response with the finish reason, as this plugin's own loop did.
   */
  protected override readonly completeFinalChunk = true;

  /**
   * DeepSeek thinking-mode rule: when the assistant turn carries tool calls,
   * `reasoning_content` from the original response MUST be sent back on this
   * turn or the next request 400s. See
   * https://api-docs.deepseek.com/guides/thinking_mode#tool-calls
   */
  protected override assistantWireMessage(msg: LLMMessage, wire: Record<string, unknown>): Record<string, unknown> {
    return msg.reasoningContent ? { ...wire, reasoning_content: msg.reasoningContent } : wire;
  }

  /**
   * The base class copies these off `params.profileParameters` (allow-listed;
   * undefined, null and the empty string omit the key).
   */
  protected override readonly profileParamAllowlist = DEEPSEEK_PROFILE_PARAM_ALLOWLIST;

  protected override normalizeProfileParam(key: string, value: unknown): unknown | undefined {
    // The schema-driven editor stores `thinking` as a flat string
    // ("enabled" / "disabled"); normalize to DeepSeek's wire shape
    // `{ type: ... }`. Pre-existing profiles that already stored the
    // object form continue to work unchanged.
    if (key === 'thinking' && typeof value === 'string') {
      return { type: value };
    }
    return value;
  }

  /**
   * DeepSeek's prompt-cache hits (`prompt_cache_hit_tokens`; its
   * `prompt_tokens` = cache hit + cache miss). Kept as DeepSeek reports them
   * on the LLM log through `rawProviderUsage`.
   */
  protected override cacheReadsFrom(usage: ChatCompletionUsage): number {
    const hit = usage.prompt_cache_hit_tokens;
    return typeof hit === 'number' ? hit : 0;
  }

  /**
   * The request body, streaming or not. DeepSeek takes no attachments: they
   * are left out and reported as refused in the attachment results.
   */
  protected override buildRequestBody(params: LLMParams, stream: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: this.wireMessages(params.messages, { sent: [], failed: [] }),
      temperature: params.temperature ?? 0.7,
      max_tokens: params.maxTokens ?? 4096,
      top_p: params.topP ?? 1,
      stream,
    };
    if (stream) body.stream_options = { include_usage: true };

    if (params.stop) body.stop = params.stop;

    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools;
      if (params.toolChoice) body.tool_choice = params.toolChoice;
    }

    this.applyResponseFormat(body, params);

    // DeepSeek V4+: user_id provides per-character KV-cache isolation
    // (https://api-docs.deepseek.com/quick_start/rate_limit). Quilltap
    // already builds a per-character key in lib/llm/cache-key.ts.
    if (typeof params.cacheKey === 'string' && params.cacheKey.length > 0) {
      body.user_id = params.cacheKey;
    }

    this.applyProfileParams(body, params);
    stripThinkingIncompatibleParams(body);
    this.logger.debug('DeepSeek request body built', {
      context: 'DeepSeekProvider.buildRequestBody',
      model: params.model,
      stream,
      thinking: willRunThinkingTurn(body),
    });
    return body;
  }
}
