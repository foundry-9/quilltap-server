/**
 * The search results' display labels and icons: the port of
 * `components/search/types.ts`. The search types themselves are in
 * `lib/schemas/search.types.ts`.
 */

import type { SearchType } from '@/lib/schemas/search.types';

/** The emoji that stands for a type. */
export const TYPE_ICONS: Record<SearchType, string> = {
  chats: '💬',
  characters: '🎭',
  tags: '🏷️',
  memories: '🧠',
  messages: '📝',
  documents: '📄',
};

export const TYPE_LABELS: Record<SearchType, string> = {
  chats: 'Chat',
  characters: 'Character',
  tags: 'Tag',
  memories: 'Memory',
  messages: 'Message',
  documents: 'Document',
};

export const TYPE_LABELS_PLURAL: Record<SearchType, string> = {
  chats: 'Chats',
  characters: 'Characters',
  tags: 'Tags',
  memories: 'Memories',
  messages: 'Messages',
  documents: 'Documents',
};
