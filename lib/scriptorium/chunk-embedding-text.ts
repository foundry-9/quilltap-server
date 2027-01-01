/**
 * The text a conversation chunk is embedded from (#698).
 *
 * A stored chunk's `content` is the operator's view of its interchange,
 * whispers included: the operator's search reads it as stored, and a literal
 * phrase can still find a whisper there. Its EMBEDDING is the room's view —
 * without the messages that `isLeftOutOfRoomText` names, the one rule: whispers,
 * so no character's semantic search can be steered by something said in a
 * whisper it was no party to, and lines that drew on a file closed to
 * embedding, so no such text is sent. The result text a character sees is still
 * filtered per seat at query time (#692).
 *
 * Every chunk embed, whatever queued it (a render, a profile reindex, the
 * cold-chunk re-embed on chat open), goes through the embedding job's one
 * CONVERSATION_CHUNK branch, which asks this — so a re-embed can never fall
 * back to the stored text.
 *
 *  - No message of the chunk is left out: the stored text, unchanged (the
 *    common case; only the marks of the chunk's own messages are read).
 *  - Some are: the chunk rendered as the room heard it (`renderChunkAsHeard`).
 *  - All are, or the chat is gone: empty — the chunk gets no embedding.
 *  - The chunk names no messages (not something the renderer writes): it
 *    cannot be checked line by line, so it is embedded as stored only when the
 *    chat has no such message at all, else not.
 *
 * Read-only: safe in the parent and in the job child.
 *
 * @module scriptorium/chunk-embedding-text
 */

import { getRepositories } from '@/lib/repositories/factory';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { isLeftOutOfRoomText } from '@/lib/schemas/chat.types';
import type { ConversationChunk } from '@/lib/schemas/scriptorium.types';
import { renderChunkAsHeard } from './render-chat';

const logger = createServiceLogger('Scriptorium:ChunkEmbeddingText');

export interface ChunkEmbeddingText {
  /** What to embed; empty when the chunk has nothing the room may be shown. */
  text: string;
  /** Whether any of the chunk's messages is left out of it (the text was rebuilt). */
  leftOut: boolean;
}

/** The room's view of a chunk, for its embedding. */
export async function conversationChunkEmbeddingText(
  chunk: Pick<ConversationChunk, 'id' | 'chatId' | 'interchangeIndex' | 'content' | 'messageIds'>,
): Promise<ChunkEmbeddingText> {
  const repos = getRepositories();
  const ids = chunk.messageIds ?? [];

  if (ids.length === 0) {
    const events = await repos.chats.getMessages(chunk.chatId);
    const chatLeavesLinesOut = events.some((e) => e.type === 'message' && isLeftOutOfRoomText(e));
    logger.debug('Chunk names no messages; judged by the whole chat', {
      chunkId: chunk.id,
      chatId: chunk.chatId,
      chatLeavesLinesOut,
    });
    return chatLeavesLinesOut ? { text: '', leftOut: true } : { text: chunk.content, leftOut: false };
  }

  const marks = await repos.chats.findRoomTextMarks(chunk.chatId, ids);
  const leftOut = marks.filter((row) => isLeftOutOfRoomText(row)).length;
  if (leftOut === 0) {
    logger.debug('Chunk leaves no message out; embedding its stored text', {
      chunkId: chunk.id,
      chatId: chunk.chatId,
    });
    return { text: chunk.content, leftOut: false };
  }

  const chat = await repos.chats.findById(chunk.chatId);
  if (!chat) {
    logger.debug('Chat gone; chunk gets no embedding', { chunkId: chunk.id, chatId: chunk.chatId });
    return { text: '', leftOut: true };
  }
  const text = await renderChunkAsHeard(chat, chunk, (message) => !isLeftOutOfRoomText(message));
  logger.debug('Chunk embedding text rebuilt without the messages left out of the room\'s text', {
    chunkId: chunk.id,
    chatId: chunk.chatId,
    messages: ids.length,
    leftOut,
    storedLength: chunk.content.length,
    embeddingLength: text.length,
  });
  return { text, leftOut: true };
}
