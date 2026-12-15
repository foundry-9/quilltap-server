/**
 * Render a stored chat to Scriptorium Markdown, on demand.
 *
 * The rendered transcript used to be persisted on the chat row
 * (`chats.renderedMarkdown`). It is deterministic — a pure function of the
 * chat's messages, participants and header metadata — so storing it only bought
 * a second copy of the transcript (about 160 KB per chat) that every whole-row
 * chat read then had to carry, and that the stale-chat sweep then had to throw
 * away. Everything that needs the Markdown now calls this instead:
 *
 *  - the CONVERSATION_RENDER job, which only keeps the interchange chunks;
 *  - `read_conversation`, which hands the transcript to a character;
 *  - `upsert_conversation_annotation`, which validates a message index.
 *
 * Speaker names come from `loadSpeakerNames`, the one place a participantId
 * becomes a display name — raw reads, so a character whose vault is broken
 * costs a label rather than the whole render.
 *
 * Read-only: safe in the parent and in the job child.
 *
 * @module scriptorium/render-chat
 */

import { getRepositories } from '@/lib/repositories/factory';
import { loadSpeakerNames } from '@/lib/chat/speaker-names';
import { createServiceLogger } from '@/lib/logging/create-logger';
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types';
import type { RenderedConversation } from '@/lib/schemas/scriptorium.types';
import { renderConversationMarkdown } from './markdown-renderer';

const logger = createServiceLogger('Scriptorium:RenderChat');

/**
 * Render `chat` from its stored messages. Returns `null` when the chat has no
 * events at all; a chat with events but no visible dialogue renders to a
 * header and zero interchanges.
 */
export async function renderChatConversation(
  chat: Pick<ChatMetadata, 'id' | 'title' | 'createdAt' | 'updatedAt' | 'participants'>,
  options: {
    /** Render only these events (a closed scene's stretch), numbered from its start. */
    onlyEventIds?: ReadonlySet<string>;
    /**
     * Render the chat as one reader heard it: a message this says the reader
     * did not hear is left out, though it keeps its number. The caller states
     * the rule (a character's seat: `filterWhisperMessages`, the one
     * visibility rule). Omitted, the render is the operator's: everything.
     */
    heard?: (message: MessageEvent) => boolean;
  } = {},
): Promise<RenderedConversation | null> {
  const repos = getRepositories();
  const startTime = Date.now();

  const allEvents = await repos.chats.getMessages(chat.id);
  const events = options.onlyEventIds
    ? allEvents.filter((e) => options.onlyEventIds!.has(e.id))
    : allEvents;
  if (events.length === 0) {
    logger.debug('No events to render', { chatId: chat.id });
    return null;
  }

  let hiddenMessageIds: Set<string> | undefined;
  if (options.heard) {
    const heard = options.heard;
    hiddenMessageIds = new Set(
      events
        .filter((e): e is MessageEvent => e.type === 'message' && !heard(e))
        .map((e) => e.id),
    );
    logger.debug('Rendering one reader\'s view', {
      chatId: chat.id,
      hidden: hiddenMessageIds.size,
    });
  }

  const speakerNames = await loadSpeakerNames(chat);

  const result = renderConversationMarkdown(events, chat.participants, speakerNames, {
    conversationId: chat.id,
    title: chat.title,
    createdAt: chat.createdAt,
    lastUpdatedAt: chat.updatedAt,
  }, { hiddenMessageIds });

  logger.debug('Rendered conversation', {
    chatId: chat.id,
    events: events.length,
    interchanges: result.interchanges.length,
    markdownLength: result.markdown.length,
    durationMs: Date.now() - startTime,
  });

  return result;
}
