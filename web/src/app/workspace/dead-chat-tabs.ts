import { computed, effect, inject, signal, untracked } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { deadChatTabIds, existingChatsUrl, restoredChatIds } from '@/lib/workspace/dead-chat-tabs';
import type { WorkspaceTab } from '@/lib/workspace/types';

import { WorkspaceService } from './workspace.service';

/**
 * Drops restored tabs whose chat no longer exists (#663): the port of
 * `WorkspaceDeadChatTabs` (`components/workspace/WorkspaceDeadChatTabs.tsx`).
 *
 * The saved layout is read before the browser knows which chats this instance
 * holds, so a Salon, terminal or document tab can come back for a chat that
 * was deleted. Once the layout is read this asks the server, once, which of
 * the restored tabs' chats exist (`GET /api/v1/chats?action=existing`) and
 * closes the tabs of the ones that do not; closing a Salon tab closes its
 * terminal and document tabs with it. A tab opened afterwards is never
 * checked here: it was opened from a chat that exists. A failed check closes
 * nothing.
 *
 * Call it once, in an injection context (the workspace shell does).
 */
export function closeDeadChatTabs(): void {
  const workspace = inject(WorkspaceService);

  // The tabs as restored, captured once: later tabs need no check.
  const restored = signal<WorkspaceTab[] | null>(null);
  effect(() => {
    if (!workspace.hydrated() || untracked(restored) !== null) return;
    restored.set(Object.values(untracked(workspace.state).tabs));
  });

  const chatIds = computed(() => restoredChatIds(restored()));

  const existing = injectQuery(() => ({
    queryKey: queryKeys.chats.existing(chatIds()),
    queryFn: () => apiFetch<{ ids: string[] }>(existingChatsUrl(chatIds())),
    enabled: chatIds().length > 0,
    staleTime: Infinity,
    retry: false,
  }));

  let pruned = false;
  effect(() => {
    const data = existing.data();
    if (!data || pruned) return;
    pruned = true;
    untracked(() => {
      for (const tabId of deadChatTabIds(restored(), data.ids)) workspace.closeTab(tabId);
    });
  });
}
