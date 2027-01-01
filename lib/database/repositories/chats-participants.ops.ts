/**
 * Chat Participants Operations
 *
 * Handles participant CRUD within a chat: add, update, remove and
 * set status.
 */

import {
  ChatMetadata,
  ChatParticipantBase,
  ChatParticipantBaseInput,
  ChatParticipantBaseSchema,
  ParticipantStatus,
  isParticipantPresent,
} from '@/lib/schemas/types';
import { seatRemovalRefusal } from '@/lib/schemas/participant-seats';
import { logger } from '@/lib/logger';
import type { ChatOpsContext, SavedWithSeat } from './chats-ops-context';
import { safeWrite } from './safe-query';

export interface SetParticipantStatusOptions {
  /** Set (a status) or clear (null) the seat's pre-archive status. Omitted: left as it is. */
  archivedFromStatus?: ParticipantStatus | null;
}

export class ChatParticipantsOps {
  constructor(private readonly ctx: ChatOpsContext) {}

  /**
   * Add a participant to a chat
   * @param chatId The chat ID
   * @param participant The participant data (without id, createdAt, updatedAt). Fields with defaults are optional.
   * @param saved What is saved with the seat; it takes the id its disguise row names
   */
  async addParticipant(
    chatId: string,
    participant: Omit<ChatParticipantBaseInput, 'id' | 'createdAt' | 'updatedAt'>,
    saved?: SavedWithSeat,
  ): Promise<ChatMetadata | null> {
    return safeWrite(async () => {
      const chat = await this.ctx.readValidForUpdate(chatId);
      if (!chat) {
        return null;
      }

      const now = this.ctx.getCurrentTimestamp();
      const participantInput = {
        ...participant,
        id: saved?.disguise?.participantId ?? this.ctx.generateId(),
        createdAt: now,
        updatedAt: now,
      };

      // Validate the participant (this applies defaults like hasHistoryAccess)
      const newParticipant = ChatParticipantBaseSchema.parse(participantInput);

      const participants = [...chat.participants, newParticipant];

      // If adding a user-controlled participant, automatically add to impersonating array
      const updateData: Partial<ChatMetadata> = { participants };
      if (newParticipant.controlledBy === 'user') {
        const impersonatingIds = [...(chat.impersonatingParticipantIds || [])];
        if (!impersonatingIds.includes(newParticipant.id)) {
          impersonatingIds.push(newParticipant.id);
        }
        updateData.impersonatingParticipantIds = impersonatingIds;

        // If no active typing participant, set this one
        if (!chat.activeTypingParticipantId) {
          updateData.activeTypingParticipantId = newParticipant.id;
        }
      }

      return await this.ctx.update(chatId, updateData, saved);
    }, 'Failed to add participant to chat', { chatId });
  }

  /**
   * Update a participant in a chat
   * @param saved What is saved with the seat
   */
  async updateParticipant(
    chatId: string,
    participantId: string,
    data: Partial<Omit<ChatParticipantBase, 'id' | 'createdAt'>>,
    saved?: SavedWithSeat,
  ): Promise<ChatMetadata | null> {
    return safeWrite(async () => {
      const chat = await this.ctx.readValidForUpdate(chatId);
      if (!chat) {
        return null;
      }

      const participantIndex = chat.participants.findIndex(p => p.id === participantId);
      if (participantIndex === -1) {
        return null;
      }

      const now = this.ctx.getCurrentTimestamp();
      const existingParticipant = chat.participants[participantIndex];
      const updatedParticipant: ChatParticipantBase = {
        ...existingParticipant,
        ...data,
        id: existingParticipant.id,
        createdAt: existingParticipant.createdAt,
        updatedAt: now,
      };

      // Validate the updated participant
      ChatParticipantBaseSchema.parse(updatedParticipant);

      const participants = [...chat.participants];
      participants[participantIndex] = updatedParticipant;

      return await this.ctx.update(chatId, { participants }, saved);
    }, 'Failed to update participant in chat', { chatId, participantId });
  }

  /**
   * Remove a participant from a chat (soft-delete: sets status='removed', isActive=false and removedAt timestamp)
   * Messages referencing this participant retain their attribution.
   */
  async removeParticipant(chatId: string, participantId: string): Promise<ChatMetadata | null> {
    return safeWrite(async () => {
      const chat = await this.ctx.readValidForUpdate(chatId);
      if (!chat) {
        return null;
      }

      const refusal = seatRemovalRefusal(chat.participants, participantId);
      if (refusal === 'not-found') {
        logger.warn('Participant not found for removal', { chatId, participantId });
        return null;
      }
      if (refusal === 'last-present') {
        const error = new Error('Cannot remove the last participant from a chat');
        logger.error('Cannot remove last participant', { chatId, participantId });
        throw error;
      }

      const participantIndex = chat.participants.findIndex(p => p.id === participantId);
      const now = this.ctx.getCurrentTimestamp();
      const participants = [...chat.participants];
      participants[participantIndex] = {
        ...participants[participantIndex],
        status: 'removed',
        isActive: false,
        removedAt: now,
        updatedAt: now,
      };

      return await this.ctx.update(chatId, { participants });
    }, 'Failed to remove participant from chat', { chatId, participantId });
  }

  /**
   * Change a participant's status and keep isActive in sync.
   * Records the status change by returning the old status for notification purposes.
   *
   * `options.archivedFromStatus` sets (or, with null, clears) the seat's
   * record of the status it held before its character was archived — written
   * only by the archive service's participant flip.
   */
  async setParticipantStatus(
    chatId: string,
    participantId: string,
    newStatus: ParticipantStatus,
    options: SetParticipantStatusOptions = {}
  ): Promise<{ chat: ChatMetadata | null; oldStatus: ParticipantStatus }> {
    return safeWrite(async () => {
      const chat = await this.ctx.readValidForUpdate(chatId);
      if (!chat) {
        return { chat: null, oldStatus: 'active' };
      }

      const participantIndex = chat.participants.findIndex(p => p.id === participantId);
      if (participantIndex === -1) {
        logger.warn('Participant not found for status update', { chatId, participantId });
        return { chat: null, oldStatus: 'active' };
      }

      const now = this.ctx.getCurrentTimestamp();
      const existingParticipant = chat.participants[participantIndex];
      const oldStatus = existingParticipant.status || 'active';

      const participants = [...chat.participants];
      participants[participantIndex] = {
        ...existingParticipant,
        status: newStatus,
        isActive: isParticipantPresent(newStatus),
        // A seat already removed keeps the moment it left.
        removedAt: newStatus === 'removed' ? (oldStatus === 'removed' ? existingParticipant.removedAt ?? now : now) : null,
        ...(options.archivedFromStatus !== undefined && { archivedFromStatus: options.archivedFromStatus }),
        updatedAt: now,
      };

      const updatedChat = await this.ctx.update(chatId, { participants });
      return { chat: updatedChat, oldStatus };
    }, 'Failed to set participant status', { chatId, participantId, newStatus });
  }
}
