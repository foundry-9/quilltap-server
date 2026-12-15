/**
 * The text a conversation chunk is embedded from (#698).
 *
 * A stored chunk's `content` is the operator's view of its interchange,
 * whispers included: the operator's search reads it as stored, and a literal
 * phrase can still find a whisper there. Its EMBEDDING is the room's view —
 * only messages with no whisper targets (`hasWhisperTargets`, the one rule) —
 * so no character's semantic search can be steered by something said in a
 * whisper it was no party to. The result text a character sees is still
 * filtered per seat at query time (#692).
 *
 * Every chunk embed, whatever queued it (a render, a profile reindex, the
 * cold-chunk re-embed on chat open), goes through the embedding job's one
 * CONVERSATION_CHUNK branch, which asks this — so a re-embed can never fall
 * back to the stored, whisper-bearing text.
 *
 *  - No message of the chunk is a whisper: the stored text, unchanged (the
 *    common case; only the chunk's own messages' target columns are read).
 *  - Some are: the chunk rendered as the room heard it (`renderChunkAsHeard`).
 *  - All are, or the chat is gone: empty — the chunk gets no embedding.
 *  - The chunk names no messages (not something the renderer writes): it
 *    cannot be checked line by line, so it is embedded as stored only when the
 *    chat has no whisper at all, else not.
 *
 * Read-only: safe in the parent and in the job child.
 *
 * @module scriptorium/chunk-embedding-text
 */

import { getRepositories } from '@/lib/repositories/factory';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { hasWhisperTargets } from '@/lib/schemas/chat.types';
import type { ConversationChunk } from '@/lib/schemas/scriptorium.types';
import { renderChunkAsHeard } from './render-chat';

const logger = createServiceLogger('Scriptorium:ChunkEmbeddingText');

export interface ChunkEmbeddingText {
  /** What to embed; empty when the chunk has nothing the room may be shown. */
  text: string;
  /** Whether any of the chunk's messages is a whisper (the text was rebuilt). */
  hadWhispers: boolean;
}

/** The room's view of a chunk, for its embedding. */
export async function conversationChunkEmbeddingText(
  chunk: Pick<ConversationChunk, 'id' | 'chatId' | 'interchangeIndex' | 'content' | 'messageIds'>,
): Promise<ChunkEmbeddingText> {
  const repos = getRepositories();
  const ids = chunk.messageIds ?? [];

  if (ids.length === 0) {
    const events = await repos.chats.getMessages(chunk.chatId);
    const chatHasWhispers = events.some((e) => e.type === 'message' && hasWhisperTargets(e));
    logger.debug('Chunk names no messages; judged by the whole chat', {
      chunkId: chunk.id,
      chatId: chunk.chatId,
      chatHasWhispers,
    });
    return chatHasWhispers ? { text: '', hadWhispers: true } : { text: chunk.content, hadWhispers: false };
  }

  const targeted = await repos.chats.findWhisperTargets(chunk.chatId, ids);
  const whispered = targeted.filter((row) => hasWhisperTargets(row)).length;
  if (whispered === 0) {
    logger.debug('Chunk has no whispers; embedding its stored text', {
      chunkId: chunk.id,
      chatId: chunk.chatId,
    });
    return { text: chunk.content, hadWhispers: false };
  }

  const chat = await repos.chats.findById(chunk.chatId);
  if (!chat) {
    logger.debug('Chat gone; chunk gets no embedding', { chunkId: chunk.id, chatId: chunk.chatId });
    return { text: '', hadWhispers: true };
  }
  const text = await renderChunkAsHeard(chat, chunk, (message) => !hasWhisperTargets(message));
  logger.debug('Chunk embedding text rebuilt without whispers', {
    chunkId: chunk.id,
    chatId: chunk.chatId,
    messages: ids.length,
    whispered,
    storedLength: chunk.content.length,
    embeddingLength: text.length,
  });
  return { text, hadWhispers: true };
}
