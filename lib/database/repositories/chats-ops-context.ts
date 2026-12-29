/**
 * Chats Ops Context
 *
 * Shared dependency injection contract for chat operations modules.
 * Provides access to repository methods without creating circular dependencies.
 */

import { ChatEvent, ChatMetadata } from '@/lib/schemas/types';
import { DatabaseCollection } from '../interfaces';

/**
 * One row of the `chat_messages` table: a chat event flattened into its own
 * row, keyed back to its chat by `chatId`.
 */
export type ChatMessageRow = ChatEvent & { chatId: string };

/**
 * Context interface that ops classes receive in their constructor.
 * Bound methods from ChatsRepository that ops modules need.
 */
export interface ChatOpsContext {
  findById(id: string): Promise<ChatMetadata | null>;
  /** The chat, for a write that works its patch out from it: null only when it is gone. A failed read and a damaged row throw. */
  readValidForUpdate(id: string): Promise<ChatMetadata | null>;
  update(id: string, data: Partial<ChatMetadata>): Promise<ChatMetadata | null>;
  getCollection(): Promise<DatabaseCollection<ChatMetadata>>;
  /** The `chat_messages` collection. */
  getMessagesCollection(): Promise<DatabaseCollection<ChatMessageRow>>;
  generateId(): string;
  getCurrentTimestamp(): string;
}
