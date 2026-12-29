/**
 * Database Abstraction Layer - Conversation Annotations Repository
 *
 * Backend-agnostic repository for ConversationAnnotation entities.
 * Works with SQLite through the database abstraction layer.
 *
 * Handles CRUD operations for conversation annotations used by
 * Project Scriptorium's conversation rendering system.
 */

import {
  ConversationAnnotation,
  ConversationAnnotationInput,
} from '@/lib/schemas/types';
import { AbstractBaseRepository } from './base.repository';
import type { EveryRow } from './every-row';
import { TypedQueryFilter } from '../interfaces';
import { logger } from '@/lib/logger';
import { conversationAnnotations } from '../tables/chats';

/**
 * Conversation Annotations Repository
 * Implements CRUD operations for conversation annotations with
 * chat-scoping. A seat has one note on a message; notes with no seat on record
 * (`participantId` null) are one per name instead. Each rule has a unique
 * index (`add-annotation-participant-id-v1`, #1017).
 */
export class ConversationAnnotationsRepository extends AbstractBaseRepository<ConversationAnnotation> {
  constructor() {
    super(conversationAnnotations);
  }

  // ============================================================================
  // Custom query methods
  // ============================================================================

  /**
   * Every annotation of a chat, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfChat(chatId: string): Promise<EveryRow<ConversationAnnotation>> {
    return this.readEveryWhere({ chatId } as TypedQueryFilter<ConversationAnnotation>);
  }

  /**
   * Find all annotations for a chat
   * @param chatId The chat ID
   * @returns Promise<ConversationAnnotation[]> Array of annotations for the chat
   */
  async findByChatId(chatId: string): Promise<ConversationAnnotation[]> {
    return this.safeQuery(
      async () => {
        return this.findByFilter({ chatId } as TypedQueryFilter<ConversationAnnotation>);
      },
      'Error finding annotations by chat ID',
      { chatId },
      []
    );
  }

  /**
   * The note a seat wrote on a message, whatever name it is signed with.
   * @param chatId The chat ID
   * @param messageIndex The message index
   * @param participantId The seat
   * @returns Promise<ConversationAnnotation | null> The annotation if found
   */
  async findBySeat(
    chatId: string,
    messageIndex: number,
    participantId: string
  ): Promise<ConversationAnnotation | null> {
    return this.safeQuery(
      async () => {
        return this.findOneByFilter({
          chatId,
          messageIndex,
          participantId,
        } as TypedQueryFilter<ConversationAnnotation>);
      },
      'Error finding annotation by seat',
      { chatId, messageIndex, participantId },
      null
    );
  }

  /**
   * The note on a message signed with a name and with no seat on record. A
   * note whose seat is known is never answered here, whoever shares its name.
   * @param chatId The chat ID
   * @param messageIndex The message index
   * @param characterName The name it is signed with
   * @returns Promise<ConversationAnnotation | null> The annotation if found
   */
  async findUnseatedByName(
    chatId: string,
    messageIndex: number,
    characterName: string
  ): Promise<ConversationAnnotation | null> {
    return this.safeQuery(
      async () => {
        return this.findOneByFilter({
          chatId,
          messageIndex,
          characterName,
          participantId: null,
        } as TypedQueryFilter<ConversationAnnotation>);
      },
      'Error finding annotation with no seat by name',
      { chatId, messageIndex, characterName },
      null
    );
  }

  /**
   * Insert or update an annotation.
   * Keyed by seat when the input names one, by name among the notes with no
   * seat otherwise. An update keeps the name the note is signed with. If an existing annotation is found, it is updated; otherwise a new one is
   * created. The read is strict and a lost race on the constraint resolves
   * to the winning row (#414).
   *
   * @param input The annotation input data
   * @returns Promise<ConversationAnnotation> The created or updated annotation
   */
  async upsert(input: ConversationAnnotationInput): Promise<ConversationAnnotation> {
    const { chatId, messageIndex, characterName } = input;
    const participantId = input.participantId ?? null;
    const { row, created } = await this.upsertByKey({
      key: participantId
        ? { chatId, messageIndex, participantId }
        : { chatId, messageIndex, characterName, participantId: null },
      create: () => input as Omit<ConversationAnnotation, 'id' | 'createdAt' | 'updatedAt'>,
      update: () => ({
        content: input.content,
        sourceMessageId: input.sourceMessageId,
      } as Partial<ConversationAnnotation>),
    });
    logger.debug('Conversation annotation saved', {
      chatId: input.chatId,
      messageIndex: input.messageIndex,
      participantId,
      characterName: row.characterName,
      annotationId: row.id,
      created,
    });
    return row;
  }
}
