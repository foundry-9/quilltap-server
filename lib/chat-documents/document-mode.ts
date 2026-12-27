/**
 * A chat's coarse `documentMode` flag, kept in step with its open documents.
 *
 * @module lib/chat-documents/document-mode
 */

import type { RepositoryContainer } from '@/lib/repositories/factory';

/**
 * Recompute a chat's coarse `documentMode` flag from how many documents remain
 * open. With multiple documents allowed at once, the flag means "is Document
 * Mode engaged" — `split` while any document is open, `normal` once the last
 * one closes. The legacy single-pane route still reads this to decide whether to
 * show a pane. A `focus`-mode chat keeps `focus` while documents remain open so
 * the legacy route's full-width layout survives a sibling close.
 */
export async function refreshDocumentMode(repos: RepositoryContainer, chatId: string): Promise<void> {
  const open = await repos.chatDocuments.findOpenForChat(chatId);
  if (open.length === 0) {
    await repos.chats.update(chatId, { documentMode: 'normal' } as Record<string, unknown>);
    return;
  }
  const chat = await repos.chats.findById(chatId);
  const current = (chat as { documentMode?: string } | null)?.documentMode;
  if (current !== 'split' && current !== 'focus') {
    await repos.chats.update(chatId, { documentMode: 'split' } as Record<string, unknown>);
  }
}
