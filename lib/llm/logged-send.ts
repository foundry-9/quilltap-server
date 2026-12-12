/**
 * One non-streaming provider call, recorded in the LLM log.
 *
 * "Send the message, time it, hand the result to `logLLMCall`" was written out
 * by hand at each service that makes a plain `provider.sendMessage` call (the
 * AI Wizard, AI import, the character optimizer). This is that pattern once.
 * The call is recorded before the caller judges the answer, so a truncated or
 * empty reply is still logged and its tokens still counted; the record is fire
 * and forget, and a failure to write it is a warning, never the call's error.
 *
 * @module lib/llm/logged-send
 */

import { logLLMCall, type LogLLMCallParams } from '@/lib/services/llm-logging.service';
import { logger } from '@/lib/logger';
import type { LLMParams, LLMResponse, TextProvider } from '@/lib/llm/base';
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

/**
 * Send `params` through `provider` and record the call. `log` null sends
 * without recording (a caller with no user to bill). The response is returned
 * as the provider gave it; judging it (truncation, emptiness) is the caller's.
 */
export async function sendLoggedLLMMessage(
  provider: Pick<TextProvider, 'sendMessage'>,
  params: LLMParams,
  apiKey: string,
  log: LoggedSendLog | null,
): Promise<LoggedSendResult> {
  const startTime = Date.now();
  const response = await provider.sendMessage(params, apiKey);
  const durationMs = Date.now() - startTime;

  moduleLogger.debug('[LoggedSend] Provider call returned', {
    label: log?.label ?? null,
    model: params.model,
    maxTokens: params.maxTokens,
    finishReason: response?.finishReason ?? null,
    contentLength: response?.content?.length ?? 0,
    durationMs,
    logged: log !== null,
  });

  if (log) {
    const content = response?.content ?? '';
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
        finishReason: response?.finishReason ?? null,
      },
      usage: response?.usage,
      cacheUsage: response?.cacheUsage,
      rawProviderUsage: rawProviderUsageOf(response?.raw),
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
