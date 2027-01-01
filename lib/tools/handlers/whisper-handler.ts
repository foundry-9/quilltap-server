/**
 * Whisper Tool Handler
 *
 * Resolves target character by name/alias, validates the whisper,
 * and saves the whisper message with targetParticipantIds set.
 */

import {
  WhisperToolInput,
  WhisperToolOutput,
  validateWhisperInput,
} from '../whisper-tool';
import { stripTextBlockMarkers } from '../legacy/text-block-parser';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { canReceiveWhisper } from '@/lib/schemas/chat.types';
import { loadOutwardCast, ROOM_VIEWER, seatViewer } from '@/lib/characters/outward';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

/**
 * Sanitize whisper message content.
 *
 * LLMs sometimes double-encode tool calls — e.g., calling the native whisper
 * tool but placing [[WHISPER to="X"]]content[[/WHISPER]] markers inside the
 * message argument. This strips those markers so the saved content is clean.
 */
function sanitizeWhisperMessage(message: string): string {
  let cleaned = stripTextBlockMarkers(message)

  // If stripping left us with nothing (the entire message was a marker),
  // try extracting just the content from inside the markers
  if (!cleaned.trim() && message.trim()) {
    const contentMatch = message.match(/\[\[\w+[^\]]*\]\]([\s\S]*?)\[\[\/\w+\]\]/i)
    if (contentMatch) {
      cleaned = contentMatch[1].trim()
    }
  }

  return cleaned.trim() || message.trim()
}

/**
 * Context required for whisper tool execution
 */
export interface WhisperToolContext {
  /** User ID for authentication and logging */
  userId: string;
  /** Chat ID where the whisper occurs */
  chatId: string;
  /** Participant ID of the character calling the whisper tool */
  callingParticipantId: string;
}

/**
 * Error thrown during whisper execution
 */
export class WhisperError extends Error {
  constructor(
    message: string,
    public code: 'VALIDATION_ERROR' | 'TARGET_NOT_FOUND' | 'SELF_WHISPER' | 'AMBIGUOUS_TARGET' | 'SAVE_ERROR'
  ) {
    super(message);
    this.name = 'WhisperError';
  }
}

/**
 * Execute the whisper tool
 *
 * @param input - The tool input parameters
 * @param context - Execution context including user ID, chat ID, and calling participant
 * @returns Tool output with whisper result
 */
export async function executeWhisperTool(
  input: unknown,
  context: WhisperToolContext
): Promise<WhisperToolOutput> {
  try {
    const parsed = validateWhisperInput(input);
    if (!parsed) {
      logger.warn('Whisper validation failed', { userId: context.userId, input });
      return {
        success: false,
        error: 'Invalid input: both "target" (character name) and "message" (text content) are required.',
      };
    }

    const { target, message } = parsed;
    const repos = getRepositories();

    // Load chat and participants
    const chat = await repos.chats.findById(context.chatId);
    if (!chat) {
      return { success: false, error: 'Chat not found' };
    }

    // Resolve target to participant
    const activeParticipants = chat.participants.filter(p => canReceiveWhisper(p.status));
    const targetLower = target.toLowerCase();

    // The room as the whispering seat knows it (the outward door): each active
    // participant's name and the terms it answers to, read in one batch.
    const cast = await loadOutwardCast(
      chat,
      context.callingParticipantId ? seatViewer(context.callingParticipantId) : ROOM_VIEWER,
    );
    const resolved: Array<{ participantId: string; name: string; terms: string[] }> = [];
    for (const participant of activeParticipants) {
      if (!participant.characterId) continue;
      const seat = cast.seat(participant.id);
      if (!seat) continue;
      resolved.push({ participantId: participant.id, name: seat.outward.name, terms: cast.termsFor(participant.id) });
    }
    logger.debug('Whisper target candidates from the caller\'s cast', {
      chatId: context.chatId,
      candidates: resolved.length,
    });

    // Match the name or any alias (case-insensitive).
    let matches: Array<{ participantId: string; characterName: string }> = [];
    for (const { participantId, name, terms } of resolved) {
      if (terms.some(term => term.toLowerCase() === targetLower)) {
        matches.push({ participantId, characterName: name });
      }
    }

    // A caller who shares the name means the other one.
    const others = matches.filter(m => m.participantId !== context.callingParticipantId);
    if (others.length > 0) matches = others;

    if (matches.length === 0) {
      const availableNames = resolved.map(r => r.name);
      return {
        success: false,
        error: `No character found matching "${target}". Available characters: ${availableNames.join(', ')}`,
      };
    }

    if (matches.length > 1) {
      return {
        success: false,
        error: `Ambiguous target "${target}" matches multiple characters: ${matches.map(m => m.characterName).join(', ')}. Please be more specific.`,
      };
    }

    const resolvedTarget = matches[0];

    // Can't whisper to self
    if (resolvedTarget.participantId === context.callingParticipantId) {
      return {
        success: false,
        error: 'You cannot whisper to yourself.',
      };
    }

    // Sanitize message content — LLMs sometimes double-encode tool calls
    const cleanMessage = sanitizeWhisperMessage(message);

    // Save the whisper as a new ASSISTANT message with targetParticipantIds
    const whisperMessageId = crypto.randomUUID();
    const now = new Date().toISOString();

    await repos.chats.addMessage(context.chatId, {
      type: 'message',
      id: whisperMessageId,
      role: 'ASSISTANT',
      content: cleanMessage,
      participantId: context.callingParticipantId,
      targetParticipantIds: [resolvedTarget.participantId],
      createdAt: now,
      attachments: [],
    });

    logger.info('Whisper sent successfully', {
      context: 'whisper-handler',
      chatId: context.chatId,
      fromParticipantId: context.callingParticipantId,
      toParticipantId: resolvedTarget.participantId,
      toCharacterName: resolvedTarget.characterName,
    });

    return {
      success: true,
      targetName: resolvedTarget.characterName,
      targetParticipantId: resolvedTarget.participantId,
    };
  } catch (error) {
    logger.error('Whisper tool execution failed', {
      userId: context.userId,
      chatId: context.chatId,
    }, toError(error));
    return {
      success: false,
      error: publicErrorMessage(error, 'Unknown error during whisper execution'),
    };
  }
}

/**
 * Format whisper results for inclusion in conversation context
 *
 * @param output - Whisper tool output to format
 * @returns Formatted string suitable for LLM context and display
 */
export function formatWhisperResults(output: WhisperToolOutput): string {
  if (!output.success) {
    return `Whisper Error: ${output.error || 'Unknown error'}`;
  }
  return `Whispered to ${output.targetName}: Message sent privately.`;
}
