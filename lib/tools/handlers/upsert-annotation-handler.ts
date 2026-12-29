/**
 * Upsert Annotation Tool Handler
 * Project Scriptorium
 *
 * Executes the upsert_annotation tool by creating or updating an annotation
 * on a specific message in a conversation. The calling character's name is
 * resolved outside this handler and passed via context.
 */

import {
  UpsertAnnotationToolInput,
  UpsertAnnotationToolOutput,
  validateUpsertAnnotationInput,
} from '../upsert-annotation-tool';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { isSignedBySeat, namesOfSeat, type SignatureSeat, type SpeakerNames } from '@/lib/chat/speaker-name-book';
import type { ConversationAnnotation } from '@/lib/schemas/types';
import { renderChatConversation } from '@/lib/scriptorium/render-chat';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

const logger = createServiceLogger('UpsertAnnotationHandler');

/**
 * Context required for upsert annotation tool execution
 */
export interface UpsertAnnotationToolContext {
  /** User ID for authentication and logging */
  userId: string;
  /** Chat ID the annotation belongs to */
  chatId: string;
  /** The name the calling seat goes by now; a new note is signed with it */
  characterName: string;
  /** The calling seat, which a note is filed under, and the chat's names, for notes with no seat on record */
  seat?: AnnotatingSeat;
}

interface AnnotatingSeat {
  participantId: string;
  names: SpeakerNames;
}

/**
 * The note on record as this seat's, whatever name it is signed with, or null.
 * Two seats of one character (a merge can seat it again) are one writer.
 */
async function findNoteOfSeat(
  chatId: string,
  seat: AnnotatingSeat,
  seats: ReadonlyArray<SignatureSeat>,
  messageIndex: number
): Promise<ConversationAnnotation | null> {
  const { conversationAnnotations } = getRepositories();
  const characterId = seats.find((s) => s.id === seat.participantId)?.characterId;
  const twins = characterId
    ? seats.filter((s) => s.id !== seat.participantId && s.characterId === characterId)
    : [];
  for (const id of [seat.participantId, ...twins.map((s) => s.id)]) {
    const note = await conversationAnnotations.findBySeat(chatId, messageIndex, id);
    if (note) {
      logger.debug('Found the note on record as this seat\'s', {
        context: 'upsert-annotation-handler',
        chatId,
        participantId: seat.participantId,
        writtenFrom: id,
        messageIndex,
        annotationId: note.id,
      });
      return note;
    }
  }
  return null;
}

/** The note with no seat on record that this seat left while it went by another name, or null. */
async function findNoteUnderAnotherName(
  context: UpsertAnnotationToolContext,
  seat: AnnotatingSeat,
  seats: ReadonlyArray<SignatureSeat>,
  messageIndex: number
): Promise<ConversationAnnotation | null> {
  const { conversationAnnotations } = getRepositories();
  for (const name of namesOfSeat(seat.names, seat.participantId)) {
    if (name === context.characterName) continue;
    const note = await conversationAnnotations.findUnseatedByName(context.chatId, messageIndex, name);
    if (note && isSignedBySeat(seat.names, seat.participantId, name, note.createdAt, seats)) {
      logger.debug('Found the note this seat left under another name', {
        context: 'upsert-annotation-handler',
        chatId: context.chatId,
        participantId: seat.participantId,
        messageIndex,
        annotationId: note.id,
      });
      return note;
    }
  }
  return null;
}

/**
 * Execute the upsert annotation tool
 *
 * @param input - The tool input parameters
 * @param context - Execution context including user ID, chat ID, and character name
 * @returns Tool output with action taken
 */
export async function executeUpsertAnnotationTool(
  input: unknown,
  context: UpsertAnnotationToolContext
): Promise<UpsertAnnotationToolOutput> {
  const repos = getRepositories();

  try {
    // Validate input
    const parsed = validateUpsertAnnotationInput(input);
    if (!parsed) {
      logger.warn('Upsert annotation tool validation failed', {
        context: 'upsert-annotation-handler',
        userId: context.userId,
        chatId: context.chatId,
        characterName: context.characterName,
        input,
      });
      return {
        success: false,
        message_index: typeof input === 'object' && input !== null
          ? Number((input as Record<string, unknown>).message_index) || 0
          : 0,
        error: 'Invalid input: message_index (integer >= 0) and content (string, 1-2000 chars) are required.',
      };
    }

    const { message_index, content } = parsed;

    // Load chat
    const chat = await repos.chats.findById(context.chatId);
    if (!chat) {
      logger.warn('Upsert annotation tool: chat not found', {
        context: 'upsert-annotation-handler',
        chatId: context.chatId,
        userId: context.userId,
      });
      return {
        success: false,
        message_index,
        error: 'Chat not found.',
      };
    }

    // Message indices are the renderer's numbering, so count them from a live
    // render rather than a stored copy.
    const rendered = await renderChatConversation(chat);
    // The numbers have gaps where a regenerated reply's older versions are left
    // out, so the index is looked up, never compared with a count.
    const messageNumbers = new Set(
      [...(rendered?.markdown.matchAll(/^### Message (\d+)/gm) ?? [])].map((match) => Number(match[1])),
    );

    if (messageNumbers.size === 0) {
      return {
        success: false,
        message_index,
        error: 'Conversation has no messages to annotate yet.',
      };
    }

    if (!messageNumbers.has(message_index)) {
      const lastIndex = Math.max(...messageNumbers);
      logger.warn('Upsert annotation tool: message_index out of range', {
        context: 'upsert-annotation-handler',
        chatId: context.chatId,
        messageIndex: message_index,
        messageCount: messageNumbers.size,
        lastIndex,
      });
      return {
        success: false,
        message_index,
        error: message_index > lastIndex
          ? `Message index ${message_index} is out of range. The conversation's messages are numbered 0-${lastIndex}.`
          : `There is no message ${message_index}: it was replaced by a newer version of the same reply. Use the number shown in the conversation.`,
      };
    }

    // A note is its seat's, so one on record as this seat's settles it: nobody
    // else's is touched, whatever name either is signed with (#1017).
    const { seat } = context;
    const own = seat ? await findNoteOfSeat(context.chatId, seat, chat.participants, message_index) : null;

    // Otherwise a note with no seat on record (from before 5.0.3), which has
    // only its name to go by: one under the name in force now, unless another
    // seat wrote it, or may have, while going by that name.
    const signed = own ? null : await repos.conversationAnnotations.findUnseatedByName(
      context.chatId,
      message_index,
      context.characterName
    );
    if (signed && seat && !isSignedBySeat(seat.names, seat.participantId, signed.characterName, signed.createdAt, chat.participants)) {
      logger.warn('Upsert annotation tool: the note under this name is not known to be this seat\'s', {
        context: 'upsert-annotation-handler',
        chatId: context.chatId,
        participantId: seat.participantId,
        messageIndex: message_index,
        annotationId: signed.id,
      });
      return {
        success: false,
        message_index,
        error: `Message ${message_index} already has a note signed ${context.characterName} that you did not write, or that another character of the same name may have written, so it was left as it is.`,
      };
    }

    // Otherwise one this seat left while it went by another name. A note is
    // edited in place and keeps the name it was written under: relabeling it
    // would tie the two names together for anyone reading.
    const existing = own ?? signed ?? (seat ? await findNoteUnderAnotherName(context, seat, chat.participants, message_index) : null);
    const action: 'created' | 'updated' = existing ? 'updated' : 'created';
    const signedAs = existing?.characterName ?? context.characterName;

    if (existing && seat) {
      // The text is this seat's now, so a note with no seat on record gets one.
      const updated = await repos.conversationAnnotations.update(existing.id, {
        content,
        participantId: existing.participantId ?? seat.participantId,
      });
      // Null says that the note has gone. In the job child the write is
      // buffered and answers undefined.
      if (updated === null) {
        logger.warn('Upsert annotation tool: the note went before it was revised', {
          context: 'upsert-annotation-handler',
          chatId: context.chatId,
          messageIndex: message_index,
          annotationId: existing.id,
        });
        return {
          success: false,
          message_index,
          error: `The note on message ${message_index} is no longer there, so nothing was saved.`,
        };
      }
    } else {
      await repos.conversationAnnotations.upsert({
        chatId: context.chatId,
        messageIndex: message_index,
        participantId: seat?.participantId ?? null,
        characterName: signedAs,
        content,
      });
    }

    logger.info('Upsert annotation tool completed', {
      context: 'upsert-annotation-handler',
      userId: context.userId,
      chatId: context.chatId,
      characterName: context.characterName,
      participantId: seat?.participantId,
      signedAs,
      messageIndex: message_index,
      action,
      contentLength: content.length,
    });

    return {
      success: true,
      message_index,
      // The name in force, never an earlier one: this line can be read by the room.
      character_name: context.characterName,
      action,
    };
  } catch (error) {
    logger.error('Upsert annotation tool execution failed', {
      context: 'upsert-annotation-handler',
      userId: context.userId,
      chatId: context.chatId,
      characterName: context.characterName,
    }, toError(error));

    return {
      success: false,
      message_index: typeof input === 'object' && input !== null
        ? Number((input as Record<string, unknown>).message_index) || 0
        : 0,
      error: publicErrorMessage(error, 'Unknown error upserting annotation.'),
    };
  }
}

/**
 * Format upsert annotation results for inclusion in conversation context
 *
 * @param output - Upsert annotation tool output to format
 * @returns Formatted string suitable for LLM context and display
 */
export function formatUpsertAnnotationResults(output: UpsertAnnotationToolOutput): string {
  if (!output.success) {
    return output.error || 'Unknown error upserting annotation.';
  }

  return `Annotation ${output.action} on Message ${output.message_index} by ${output.character_name}.`;
}
