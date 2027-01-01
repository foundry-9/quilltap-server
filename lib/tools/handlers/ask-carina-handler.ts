/**
 * Ask Carina Tool Handler
 *
 * Executes the ask_carina tool by routing the question to the Carina service,
 * which runs a minimal isolated LLM call against the named answerer character.
 * On success the service already posts the answer as a chat message; this
 * handler simply surfaces the answer text to the calling LLM. On failure it
 * posts a Prospero error announcement and returns a short human-readable error.
 */

import { logger } from '@/lib/logger';
import { validateAskCarinaInput } from '../ask-carina-tool';
import type { AskCarinaToolOutput } from '../ask-carina-tool';
import type { MessageEvent } from '@/lib/schemas/types';
import type { ToolEffect } from '../effect-types';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

export type { AskCarinaToolOutput };

/**
 * Context required for ask_carina tool execution
 */
export interface AskCarinaToolContext {
  userId: string;
  chatId: string;
  /** Participant ID of the character invoking the tool (for whisper targeting). */
  callingParticipantId?: string | null;
  /**
   * Surface the answer to the Salon the instant it posts, via the turn's live
   * SSE stream. Forwarded to `runCarinaQuery` as `onPosted`. Absent in the
   * autonomous-room/forked-child path (no client stream).
   */
  emitCarinaAnswer?: (message: MessageEvent, endedWithoutReason: boolean) => void;
  /**
   * The calling turn's effect ceiling. The answerer's own tool loop inherits
   * it, and the Brahma Console is refused below `write`.
   */
  effectCeiling?: ToolEffect;
}

/** Told to the calling model with an answer whose provider never said why it stopped (#1107). */
export const ANSWER_MAY_BE_INCOMPLETE_NOTE =
  'The connection closed without saying the answer was finished, so its ending may be missing. If it breaks off, ask again.';

/** The result of a question whose turn was stopped before its answer came. */
const ASK_STOPPED_MESSAGE = 'The operator stopped the turn before an answer came. Nothing was posted.';

const moduleLogger = logger.child({ module: 'ask-carina-handler' });

/**
 * Derive a short human-readable error string from a CarinaErrorKind.
 */
function errorMessage(
  kind: 'not-found' | 'no-profile' | 'llm-failed' | 'refused',
  detail?: string | null,
): string {
  switch (kind) {
    case 'refused':
      return detail || 'That answerer cannot be consulted from this turn.';
    case 'not-found':
      return 'No answerer by that name is on duty.';
    case 'no-profile':
      return 'The answerer has no connection to an LLM provider.';
    case 'llm-failed':
      return `The answerer was unable to respond${detail ? ` — ${detail}` : ''}.`;
  }
}

/**
 * Execute the ask_carina tool.
 *
 * @param input - Raw tool input (validated internally).
 * @param context - Execution context with userId, chatId, and optional caller participant.
 * @returns Tool output with the answer text, or an error description.
 */
export async function executeAskCarinaTool(
  input: unknown,
  context: AskCarinaToolContext,
): Promise<AskCarinaToolOutput> {
  try {
    const parsed = validateAskCarinaInput(input);
    if (!parsed) {
      moduleLogger.warn('ask_carina validation failed', {
        chatId: context.chatId,
        userId: context.userId,
        input,
      });
      return { success: false, answer: '', error: 'Invalid input: character and question are required' };
    }

    // Dynamic import to break the static import cycle:
    //   tool-executor → ask-carina-handler → carina.service
    //                 → tool-execution.service → tool-executor
    const { runCarinaQuery } = await import('@/lib/services/carina/carina.service');
    const result = await runCarinaQuery({
      userId: context.userId,
      chatId: context.chatId,
      characterName: parsed.character,
      question: parsed.question,
      whisper: parsed.whisper,
      askerParticipantId: context.callingParticipantId ?? null,
      onPosted: context.emitCarinaAnswer,
      effectCeiling: context.effectCeiling,
    });

    if (result.ok) {
      moduleLogger.debug('ask_carina answered', {
        chatId: context.chatId,
        answererId: result.answererId,
        endedWithoutReason: result.endedWithoutReason === true,
      });
      return {
        success: true,
        answer: result.answer,
        ...(result.endedWithoutReason ? { note: ANSWER_MAY_BE_INCOMPLETE_NOTE } : {}),
      };
    }

    // Whoever pressed Stop knows why there is no answer; only the model that
    // asked, which reads this row on its next turn, is told.
    if (result.error.kind === 'stopped') {
      moduleLogger.debug('ask_carina stopped; nothing posted or reported', {
        chatId: context.chatId,
        characterName: result.error.characterName,
      });
      return { success: false, answer: '', error: ASK_STOPPED_MESSAGE };
    }

    // Post a Prospero error announcement so the operator can see what went wrong.
    const { postProsperoCarinaError } = await import('@/lib/services/prospero-notifications/writer');
    await postProsperoCarinaError({
      chatId: context.chatId,
      kind: result.error.kind,
      characterName: result.error.characterName,
      detail: result.error.detail,
      whisper: parsed.whisper,
      askerParticipantId: context.callingParticipantId ?? null,
    });

    const errMsg = errorMessage(result.error.kind, result.error.detail);
    moduleLogger.info('ask_carina failed', {
      chatId: context.chatId,
      kind: result.error.kind,
      characterName: result.error.characterName,
      detail: result.error.detail,
    });
    return { success: false, answer: '', error: errMsg };
  } catch (error) {
    const msg = publicErrorMessage(error, 'Unexpected error in ask_carina handler');
    moduleLogger.error('ask_carina handler threw unexpectedly', { chatId: context.chatId }, toError(error));
    return { success: false, answer: '', error: msg };
  }
}

/**
 * Format the ask_carina output for inclusion in the calling LLM's context.
 */
export function formatAskCarinaResults(output: AskCarinaToolOutput): string {
  if (!output.success) return output.error || 'Carina was unable to answer.';
  return output.note ? `${output.answer}\n\n[${output.note}]` : output.answer;
}
