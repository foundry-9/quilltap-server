/**
 * The tables of a chat: its row, its lines and their search index, and what is kept beside them.
 *
 * @module lib/database/tables/chats
 */

import { ChatAvatarTimelineRowSchema } from '@/lib/schemas/chat-avatar-timeline.types';
import { ChatDisguiseTimelineRowSchema } from '@/lib/schemas/chat-disguise-timeline.types';
import { ChatDocumentSchema } from '@/lib/schemas/chat-document.types';
import { ChatInformSchema } from '@/lib/schemas/chat-inform.types';
import { ChatMessageRowSchema } from '@/lib/schemas/chat-message-row.types';
import { ChatMetadataBaseSchema } from '@/lib/schemas/chat.types';
import { ChatWardrobeHistoryRowSchema } from '@/lib/schemas/chat-wardrobe-history.types';
import { ChatSceneCloseSchema } from '@/lib/schemas/history.types';
import { ConversationAnnotationSchema, ConversationChunkSchema } from '@/lib/schemas/scriptorium.types';
import { StorytellerRoundSchema } from '@/lib/schemas/storyteller.types';
import { TerminalSessionSchema } from '@/lib/schemas/terminal.types';
import { defineRawTable, defineTable } from './define-table';

export const chats = defineTable({
  name: 'chats',
  database: 'main',
  schema: ChatMetadataBaseSchema,
  heavy: ['compiledIdentityStacks', 'sceneState', 'state'],
  extraColumns: [
    'userId',
    // Kept out of the schema so that they do not travel in an export or a
    // backup, and are not part of the chat a caller is given.
    'transcriptVersion', 'moderationRefusalCount', 'lastModerationRefusalAt',
    'openingState', 'openingPhase', 'openingPlan',
  ],
});

export const chatMessages = defineTable({
  name: 'chat_messages',
  database: 'main',
  schema: ChatMessageRowSchema,
  // Raw SQL that reads inside one of these goes through `qt_text()`. `content`
  // is the one that is searched, by the full-text index (`chat-message-fts.ts`).
  compressed: ['content', 'opaqueContent', 'description'],
  // Each is a union of a boolean and a number in the schema.
  booleans: ['isSilentMessage', 'isEstablishedFact', 'drewOnClosedFile'],
  heavy: [
    'content', 'opaqueContent', 'description', 'rawResponse', 'reasoningContent', 'reasoningSegments',
    'debugMemoryLogs', 'pendingExternalPrompt', 'pendingExternalPromptFull',
  ],
  // Held the text of a retired kind of row; always NULL.
  extraColumns: ['context'],
});

export const chatMessagesFts = defineRawTable({
  name: 'chat_messages_fts',
  database: 'main',
  columns: ['content'],
});

export const chatMessagesFtsMap = defineRawTable({
  name: 'chat_messages_fts_map',
  database: 'main',
  columns: ['ftsId', 'messageId'],
});

export const chatDocuments = defineTable({
  name: 'chat_documents',
  database: 'main',
  schema: ChatDocumentSchema,
});

export const chatInforms = defineTable({
  name: 'chat_informs',
  database: 'main',
  schema: ChatInformSchema,
});

export const chatSceneCloses = defineTable({
  name: 'chat_scene_closes',
  database: 'main',
  schema: ChatSceneCloseSchema,
});

export const chatAvatarTimeline = defineTable({
  name: 'chat_avatar_timeline',
  database: 'main',
  schema: ChatAvatarTimelineRowSchema,
});

export const chatDisguiseTimeline = defineTable({
  name: 'chat_disguise_timeline',
  database: 'main',
  schema: ChatDisguiseTimelineRowSchema,
  // `'everyone'` or a list of seats in the schema, and JSON either way.
  json: ['knownTo'],
});

export const chatWardrobeHistory = defineTable({
  name: 'chat_wardrobe_history',
  database: 'main',
  schema: ChatWardrobeHistoryRowSchema,
});

export const conversationAnnotations = defineTable({
  name: 'conversation_annotations',
  database: 'main',
  schema: ConversationAnnotationSchema,
});

export const conversationChunks = defineTable({
  name: 'conversation_chunks',
  database: 'main',
  schema: ConversationChunkSchema,
  blob: ['embedding'],
  heavy: ['content', 'embedding'],
  // A second copy of the transcript; raw SQL that reads it goes through `qt_text()`.
  compressed: ['content'],
});

export const storytellerRounds = defineTable({
  name: 'storyteller_rounds',
  database: 'main',
  schema: StorytellerRoundSchema,
});

export const terminalSessions = defineTable({
  name: 'terminal_sessions',
  database: 'main',
  schema: TerminalSessionSchema,
});

export const CHAT_TABLES = [
  chats,
  chatMessages,
  chatMessagesFts,
  chatMessagesFtsMap,
  chatDocuments,
  chatInforms,
  chatSceneCloses,
  chatAvatarTimeline,
  chatDisguiseTimeline,
  chatWardrobeHistory,
  conversationAnnotations,
  conversationChunks,
  storytellerRounds,
  terminalSessions,
] as const;
