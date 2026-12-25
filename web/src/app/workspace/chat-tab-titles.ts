import { computed, effect, inject, untracked } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  chatIdOfTab,
  chatTabTitles,
  existingChatsUrl,
  restoredChatIds,
  type ExistingChatsAnswer,
} from '@/lib/workspace/dead-chat-tabs';

import { WorkspaceService } from './workspace.service';

/**
 * Names the Salon and terminal tabs after their chats, whether or not their
 * views have been drawn (#995).
 *
 * A view names its own tab, but a restored tab draws no view until it first
 * comes to the front, and an open Salon does not re-read its chat when the
 * chat is retitled for it. So the workspace asks for the open tabs' chats
 * itself (`GET /api/v1/chats?action=existing`, the read `closeDeadChatTabs`
 * makes at start-up). The key sits under `queryKeys.chats.lists`, which the
 * `chatLists` topic refreshes on every retitle. A failed read renames nothing,
 * and a chat missing from the answer is left alone.
 *
 * Call it once, in an injection context (the workspace shell does).
 */
export function keepChatTabTitles(): void {
  const workspace = inject(WorkspaceService);

  // The same value until a chat tab opens or closes, so a rename neither asks
  // again nor names again.
  const chatTabs = computed(
    () => (workspace.hydrated() ? Object.values(workspace.tabs()).filter((tab) => chatIdOfTab(tab) !== null) : []),
    { equal: (a, b) => a.length === b.length && a.every((tab, i) => tab.id === b[i].id && chatIdOfTab(tab) === chatIdOfTab(b[i])) },
  );
  const chatIds = computed(() => restoredChatIds(chatTabs()));

  const chats = injectQuery(() => ({
    queryKey: queryKeys.chats.existing(chatIds()),
    queryFn: () => apiFetch<ExistingChatsAnswer>(existingChatsUrl(chatIds())),
    enabled: chatIds().length > 0,
    staleTime: Infinity,
    retry: false,
  }));

  effect(() => {
    const tabs = chatTabs();
    const data = chats.data();
    // An answer being read again may hold the title from before a rename.
    if (!data || chats.isFetching() || chats.isError()) return;
    untracked(() => {
      for (const { tabId, title } of chatTabTitles(tabs, data.titles)) workspace.setTabTitle(tabId, title);
    });
  });
}
