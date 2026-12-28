/**
 * One provider call for a whole answer, recorded in the LLM log.
 *
 * "Send the message, time it, hand the result to `logLLMCall`" was written out
 * by hand at each service that wants one complete answer (the AI Wizard, AI
 * import, the character optimizer). This is that pattern once.
 *
 * The answer is read as a stream and judged by silence, not by total time
 * ({@link loggedSendBudget}). A plain request was bounded by the provider's
 * five-minute default, so a long answer that was still being written was cut
 * off, and the provider's client then sent the request again (#1065).
 *
 * The call is recorded before the caller judges the answer, so a truncated or
 * empty reply is still logged and its tokens still counted; the record is fire
 * and forget, and a failure to write it is a warning, never the call's error.
 *
 * @module lib/llm/logged-send
 */

import { logLLMCall, type LogLLMCallParams } from '@/lib/services/llm-logging.service';
import { logger } from '@/lib/logger';
import type { LLMParams, LLMResponse, TextProvider } from '@/lib/llm/base';
import { endedWithoutFinishReason } from '@/lib/llm/extract-finish-reason';
import { collectLLMStream, type CollectedAnswer, type CollectStreamBudget } from '@/lib/llm/collect-stream';
import { DEFAULT_IDLE_CHUNK_TIMEOUT_MS } from '@/lib/llm/stream-watchdog';
import { untilRunStopped } from '@/lib/process/stoppable-runs';
import type { LLMLogType } from '@/lib/schemas/llm-log.types';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'logged-send' });

/** Who the call is recorded against, and how its request and answer are shown. */
export interface LoggedSendLog {
  userId: string;
  type: LLMLogType;
  /** The profile's provider name. */
  provider: string;
  /** The connection profile serving the call, for usage accounting. */
  connectionProfileId?: string | null;
  characterId?: string;
  chatId?: string;
  /** The request's messages as the log shows them (bodies may be elided). */
  messages: LogLLMCallParams['request']['messages'];
  /** Cap on the answer text the log keeps; the whole answer when absent. */
  responseContentLimit?: number;
  /** Names the call in the warning when the record cannot be written. */
  label: string;
}

export interface LoggedSendResult {
  response: LLMResponse;
  durationMs: number;
}

/**
 * The provider-shape `usage` object from a raw response, when it has one —
 * kept beside the normalized figures so the log shows what the provider
 * actually billed (cache writes and reads included).
 */
export function rawProviderUsageOf(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const usage = (raw as { usage?: unknown }).usage;
  return usage && typeof usage === 'object' ? (usage as Record<string, unknown>) : null;
}

/** The least time a call waits for its first chunk. */
export const LOGGED_SEND_FIRST_CHUNK_TIMEOUT_MS = 300_000;

/**
 * First-chunk wait per token of the answer budget. Some models think without
 * sending anything (OpenAI's, unless the profile asks for a reasoning summary),
 * so a call allowed a long answer may be silent for a long time before it.
 */
export const LOGGED_SEND_FIRST_CHUNK_MS_PER_TOKEN = 25;

/** The least time an answer that keeps arriving is given. */
export const LOGGED_SEND_ANSWER_MIN_MS = 600_000;

/**
 * Time given to an answer that keeps arriving, per token of its budget: four
 * tokens a second, slower than any model worth waiting for. The token budget
 * ends a healthy answer long before this; it stops a stream that never ends.
 */
export const LOGGED_SEND_ANSWER_MS_PER_TOKEN = 250;

/** The longest delay a timer can hold; a longer one fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

/** A profile's `request_timeout_seconds` (Ollama, llama.cpp) in milliseconds, or 0. */
function profileTimeoutMs(params: Pick<LLMParams, 'profileParameters'>): number {
  const value = params.profileParameters?.request_timeout_seconds;
  const seconds = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}

/**
 * How one call is bounded: by how long the provider may stay silent, before
 * its first chunk and between chunks, with a ceiling past any real answer.
 *
 * The provider is handed no `requestTimeoutMs`: that would switch off its
 * client's retries of a rate limit or a server error, which matter when passes
 * run side by side, and would override a local profile's own timeout.
 */
export function loggedSendBudget(params: Pick<LLMParams, 'maxTokens' | 'profileParameters'>): CollectStreamBudget {
  const maxTokens = params.maxTokens ?? 0;
  const firstChunkTimeoutMs = Math.min(
    MAX_TIMER_MS,
    Math.max(
      LOGGED_SEND_FIRST_CHUNK_TIMEOUT_MS,
      maxTokens * LOGGED_SEND_FIRST_CHUNK_MS_PER_TOKEN,
      profileTimeoutMs(params),
    ),
  );
  return {
    firstChunkTimeoutMs,
    idleTimeoutMs: DEFAULT_IDLE_CHUNK_TIMEOUT_MS,
    // Counted from the start of the call, so the wait for the first chunk is added.
    ceilingMs: firstChunkTimeoutMs + Math.max(LOGGED_SEND_ANSWER_MIN_MS, maxTokens * LOGGED_SEND_ANSWER_MS_PER_TOKEN),
  };
}

/**
 * Providers whose plugin closes a stream that lost its final event with a done
 * chunk of zero usage and no raw response, and otherwise always sends one.
 */
const PLACEHOLDER_ENDING_PROVIDERS: ReadonlySet<string> = new Set(['OPENAI', 'GROK']);

/**
 * What shows that a stream closed before the model had finished, or null.
 *
 * A missing raw response alone shows nothing: the plugin contract makes it
 * optional, and a plugin without tool support need not send one.
 */
function cutOffEvidence(answer: CollectedAnswer, provider: string | undefined): string | null {
  if (!answer.ended) return 'no final chunk';
  if (answer.raw === undefined || answer.raw === null) {
    const placeholder = provider !== undefined && PLACEHOLDER_ENDING_PROVIDERS.has(provider) && !answer.usage?.totalTokens;
    return placeholder ? 'final chunk is a placeholder' : null;
  }
  if (endedWithoutFinishReason(answer.raw, provider)) return 'no finish reason';
  // The Ollama plugin gives every finished reply a reason, and closes a stream
  // that was cut with none.
  if (provider === 'OLLAMA' && !answer.finishReason) return 'no finish reason';
  // Anthropic states a stop reason on every finished message.
  const message = answer.raw as { type?: unknown; stop_reason?: unknown };
  return message.type === 'message' && message.stop_reason === null ? 'message has no stop reason' : null;
}

/** Stream `params` through `provider` and return the answer as one response. */
async function streamAnswer(
  provider: Pick<TextProvider, 'streamMessage'>,
  params: LLMParams,
  apiKey: string,
  log: LoggedSendLog | null,
): Promise<{ response: LLMResponse; rawProviderUsage: Record<string, unknown> | null }> {
  const budget = loggedSendBudget(params);
  const logContext = { label: log?.label ?? null, characterId: log?.characterId, chatId: log?.chatId };
  moduleLogger.debug('[LoggedSend] Reading the answer as a stream', {
    ...logContext,
    provider: log?.provider,
    model: params.model,
    maxTokens: params.maxTokens,
    ...budget,
  });

  // The lock stops waiting for a call made inside a run it has stopped. The
  // provider door does this for `sendMessage` only.
  const answer = await untilRunStopped(() => collectLLMStream(provider.streamMessage(params, apiKey), {
    budget,
    label: 'LoggedSend',
    watchdogContext: 'logged-send',
    provider: log?.provider,
    model: params.model,
    logContext,
    onCeiling: (ceilingMs) =>
      new Error(`The model was still writing after ${Math.round(ceilingMs / 60_000)} minutes, so its answer was abandoned`),
  }));

  const cutOff = cutOffEvidence(answer, log?.provider);
  if (cutOff) {
    moduleLogger.warn('[LoggedSend] Provider stream closed before the answer was finished', {
      ...logContext,
      provider: log?.provider,
      model: params.model,
      evidence: cutOff,
      contentLength: answer.content.length,
    });
    throw new Error('The provider closed the connection before the model finished its answer');
  }
  // Some compatible servers never state a finish reason, so this may be a
  // whole answer: say so in the log and let it through.
  if (answer.raw && !answer.finishReason) {
    moduleLogger.warn('[LoggedSend] Provider gave no finish reason; the answer may be incomplete', {
      ...logContext,
      provider: log?.provider,
      model: params.model,
      contentLength: answer.content.length,
    });
  }

  const { content, finishReason, cacheUsage, attachmentResults, raw } = answer;
  return {
    response: {
      content,
      finishReason,
      usage: answer.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      cacheUsage,
      attachmentResults,
      raw,
    },
    rawProviderUsage: answer.rawProviderUsage ?? rawProviderUsageOf(raw),
  };
}

/**
 * Send `params` through `provider` and record the call. `log` null sends
 * without recording (a caller with no user to bill). The response has the
 * shape a non-streaming call returns, with the plugin's account of the
 * attachments it sent; judging it (truncation, emptiness, whether a picture
 * arrived) is the caller's. A provider that fails, goes silent or hangs up mid-answer
 * throws, and nothing is recorded.
 */
export async function sendLoggedLLMMessage(
  provider: Pick<TextProvider, 'streamMessage'>,
  params: LLMParams,
  apiKey: string,
  log: LoggedSendLog | null,
): Promise<LoggedSendResult> {
  const startTime = Date.now();
  const { response, rawProviderUsage } = await streamAnswer(provider, params, apiKey, log);
  const durationMs = Date.now() - startTime;

  moduleLogger.debug('[LoggedSend] Provider call returned', {
    label: log?.label ?? null,
    model: params.model,
    maxTokens: params.maxTokens,
    finishReason: response.finishReason,
    contentLength: response.content.length,
    durationMs,
    logged: log !== null,
  });

  if (log) {
    const { content } = response;
    logLLMCall({
      userId: log.userId,
      type: log.type,
      characterId: log.characterId || undefined,
      chatId: log.chatId || undefined,
      connectionProfileId: log.connectionProfileId ?? null,
      provider: log.provider,
      modelName: params.model,
      request: {
        messages: log.messages,
        temperature: params.temperature,
        maxTokens: params.maxTokens,
      },
      response: {
        content: log.responseContentLimit !== undefined ? content.substring(0, log.responseContentLimit) : content,
        error: undefined,
        finishReason: response.finishReason,
      },
      usage: response.usage,
      cacheUsage: response.cacheUsage,
      rawProviderUsage,
      durationMs,
    }).catch((err) => {
      moduleLogger.warn('[LoggedSend] Failed to log LLM call', {
        label: log.label,
        error: getErrorMessage(err),
      });
    });
  }

  return { response, durationMs };
}
