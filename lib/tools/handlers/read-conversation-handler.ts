/**
 * Read Conversation Tool Handler
 * Project Scriptorium
 *
 * Executes the read_conversation tool by rendering a chat's transcript to
 * Markdown on demand, optionally merging or stripping annotations, and returning
 * the result with message/interchange counts.
 */

import {
  ReadConversationToolInput,
  ReadConversationToolOutput,
  validateReadConversationInput,
} from '../read-conversation-tool';
import { mergeAnnotations, stripAnnotations } from '@/lib/scriptorium';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { resolveSceneStretch } from '@/lib/scene-close/resolve';
import { renderChatConversation } from '@/lib/scriptorium/render-chat';
import { heardBySeat } from '@/lib/chat/context/seat-reach';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

const logger = createServiceLogger('ReadConversationHandler');

/**
 * Context required for read conversation tool execution
 */
export interface ReadConversationToolContext {
  /** User ID for authentication and logging */
  userId: string;
  /** Chat ID to read the conversation from */
  chatId: string;
  /** Character ID of the calling character (for cross-conversation access control) */
  characterId?: string;
}

/**
 * Execute the read conversation tool
 *
 * @param input - The tool input parameters
 * @param context - Execution context including user ID and chat ID
 * @returns Tool output with rendered markdown and counts
 */
export async function executeReadConversationTool(
  input: unknown,
  context: ReadConversationToolContext
): Promise<ReadConversationToolOutput> {
  const repos = getRepositories();

  try {
    // Validate input
    const parsed = validateReadConversationInput(input);
    if (!parsed) {
      logger.warn('Read conversation tool validation failed', {
        context: 'read-conversation-handler',
        userId: context.userId,
        chatId: context.chatId,
        input,
      });
      return {
        success: false,
        error: 'Invalid input: exclude_annotations must be a boolean if provided.',
      };
    }

    const { conversationId, exclude_annotations, interchange_start, interchange_end, scene } = parsed;

    // A closed scene resolves through the ledger to its chat and its stretch,
    // so it stays correct when interchange numbers shift.
    let sceneEventIds: ReadonlySet<string> | undefined;
    let sceneChatId: string | null = null;
    if (scene) {
      const resolved = await resolveSceneStretch(scene);
      if (!resolved) {
        return { success: false, error: 'Scene not found.' };
      }
      sceneChatId = resolved.chatId;
      sceneEventIds = resolved.messageIds;
    }
    const targetChatId = sceneChatId || conversationId || context.chatId;

    // Load chat
    const chat = await repos.chats.findById(targetChatId);
    if (!chat) {
      logger.warn('Read conversation tool: chat not found', {
        context: 'read-conversation-handler',
        chatId: targetChatId,
        userId: context.userId,
        requestedConversationId: conversationId,
      });
      return {
        success: false,
        error: 'Conversation not found.',
      };
    }

    // When reading a different conversation, verify the calling character participates
    // A scene is read only by a character who took part in its chat: an entry
    // reaches characters who were not there, so the handle must not.
    if (scene && !context.characterId) {
      return { success: false, error: 'Scene not found.' };
    }
    if ((scene || (conversationId && conversationId !== context.chatId)) && context.characterId) {
      const participatesInChat = chat.participants.some(
        p => p.characterId === context.characterId
      );
      if (!participatesInChat) {
        logger.warn('Read conversation tool: character does not participate in target chat', {
          context: 'read-conversation-handler',
          chatId: targetChatId,
          characterId: context.characterId,
        });
        return {
          success: false,
          error: 'Conversation not found.',
        };
      }
    }

    // A character reads the chat as its own seat heard it: whispers it was no
    // party to (the operator's asides to someone else, another seat's
    // Commonplace Book notes) are left out on every path — the current chat,
    // another chat by id, and a closed scene. So is what was said before a seat
    // without access to the history arrived (#1024). The operator reads everything.
    // A caller with no seat in the chat hears only the room (public lines).
    const viewerParticipantId = context.characterId
      ? chat.participants.find((p) => p.characterId === context.characterId)?.id ?? null
      : null;
    const heard = context.characterId
      ? heardBySeat(chat, viewerParticipantId ?? '', await repos.chats.getMessages(targetChatId))
      : undefined;
    logger.debug('Read conversation tool: rendering', {
      context: 'read-conversation-handler',
      chatId: targetChatId,
      scene: !!sceneEventIds,
      viewerParticipantId,
      operatorView: !heard,
    });

    // Rendered live from the stored messages — never a stored copy, so every
    // conversation is readable however long it has been quiet.
    const rendered = await renderChatConversation(chat, {
      ...(sceneEventIds ? { onlyEventIds: sceneEventIds } : {}),
      ...(heard ? { heard } : {}),
    });
    if (!rendered || rendered.interchanges.length === 0) {
      return {
        success: false,
        error: 'Conversation has no messages to read yet.',
      };
    }

    let markdown = rendered.markdown;

    if (exclude_annotations) {
      // Strip any inline annotations that may have been stored
      markdown = stripAnnotations(markdown);
    } else {
      // Load and merge annotations
      const annotations = await repos.conversationAnnotations.findByChatId(targetChatId);
      if (annotations.length > 0) {
        markdown = mergeAnnotations(markdown, annotations);
      }
    }

    // Interchange-range slicing: a character drilling into a very long chat
    // can pull just the relevant slice instead of the whole transcript.
    // Interchanges keep their whole-chat numbers, so a reader who hears only
    // part of the chat has numbers that do not start at the beginning and may
    // skip: the bounds are read from the headings, never from their count.
    if (interchange_start !== undefined || interchange_end !== undefined) {
      const start = interchange_start ?? 1;
      const end = interchange_end ?? Number.POSITIVE_INFINITY;
      if (end < start) {
        return {
          success: false,
          error: 'interchange_end must be >= interchange_start.',
        };
      }
      const sections = markdown.split(/^(?=## Interchange \d+)/m);
      const preamble = /^## Interchange \d+/.test(sections[0] ?? '') ? '' : (sections.shift() ?? '');
      const numbered = sections.map(section => ({
        section,
        n: parseInt(/^## Interchange (\d+)/.exec(section)?.[1] ?? '', 10),
      }));
      const first = numbered[0]?.n;
      const last = numbered[numbered.length - 1]?.n;
      const kept = numbered.filter(({ n }) => n >= start && n <= end);
      logger.debug('Read conversation tool: slicing', {
        context: 'read-conversation-handler',
        chatId: targetChatId,
        start,
        end: interchange_end ?? null,
        first,
        last,
        kept: kept.length,
      });
      if (kept.length === 0) {
        return {
          success: false,
          error: `No interchanges in range ${start}–${interchange_end ?? 'end'} (the interchanges you can read are numbered ${first}–${last}).`,
        };
      }
      markdown = `${preamble}${kept.map(({ section }) => section).join('')}`.trimEnd() +
        `\n\n_Showing interchanges ${kept[0].n}–${kept[kept.length - 1].n}. The ones you can read are numbered ${first}–${last}._\n`;
    }

    // Count messages and interchanges from the (possibly sliced) markdown
    const messageMatches = markdown.match(/^### Message \d+/gm);
    const interchangeMatches = markdown.match(/^## Interchange \d+/gm);
    const messageCount = messageMatches ? messageMatches.length : 0;
    const interchangeCount = interchangeMatches ? interchangeMatches.length : 0;

    logger.info('Read conversation tool completed', {
      context: 'read-conversation-handler',
      userId: context.userId,
      chatId: targetChatId,
      messageCount,
      interchangeCount,
      markdownLength: markdown.length,
      excludeAnnotations: !!exclude_annotations,
    });

    return {
      success: true,
      markdown,
      messageCount,
      interchangeCount,
    };
  } catch (error) {
    logger.error('Read conversation tool execution failed', {
      context: 'read-conversation-handler',
      userId: context.userId,
      chatId: context.chatId,
      requestedConversationId: (input as Record<string, unknown>)?.conversationId,
    }, toError(error));

    return {
      success: false,
      error: publicErrorMessage(error, 'Unknown error reading conversation.'),
    };
  }
}

/**
 * Format read conversation results for inclusion in conversation context
 *
 * @param output - Read conversation tool output to format
 * @returns Formatted string suitable for LLM context and display
 */
export function formatReadConversationResults(output: ReadConversationToolOutput): string {
  if (!output.success) {
    return output.error || 'Unknown error reading conversation.';
  }

  if (!output.markdown) {
    return 'No conversation content available.';
  }

  return output.markdown;
}
