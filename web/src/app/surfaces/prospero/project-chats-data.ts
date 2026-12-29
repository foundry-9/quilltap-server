import { computed, inject, type Signal } from '@angular/core';
import { QueryClient, injectInfiniteQuery } from '@tanstack/angular-query';

import {
  PROJECT_CHATS_PAGE_SIZE,
  nextProjectChatsOffset,
  type ProjectChat,
  type ProjectChatsPage,
} from '@/lib/projects/project-page';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectLoadFailure } from '../../ui/load-failure';
import { ToastService } from '../../ui/toast.service';

export interface ProjectChats {
  /** Every chat of the pages read so far. */
  chats: Signal<ProjectChat[]>;
  loading: Signal<boolean>;
  /** Why there is no list to show, or null. */
  error: Signal<string | null>;
  readAgain: () => void;
  loadingMore: Signal<boolean>;
  hasMore: Signal<boolean>;
  /** How many the project has, read or not. */
  total: Signal<number>;
  loadMore: () => Promise<void>;
  /** Take a chat out of the project; says how it went. */
  removeChat: (chatId: string) => Promise<void>;
}

/**
 * A project's chats, a page at a time, as one infinite query. Its key is under
 * the `projects` prefix, so coming back to the tab reads every page already
 * loaded again. Taking a chat out reads the list and the project's counts
 * again.
 */
export function injectProjectChats(projectId: () => string): ProjectChats {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);

  const query = injectInfiniteQuery(() => {
    const id = projectId();
    return {
      queryKey: queryKeys.projects.chats(id),
      queryFn: ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
        apiFetch<ProjectChatsPage>(
          `/api/v1/projects/${id}?action=list-chats&limit=${PROJECT_CHATS_PAGE_SIZE}&offset=${pageParam}`,
          { signal },
        ),
      initialPageParam: 0,
      getNextPageParam: (last: ProjectChatsPage, _all: ProjectChatsPage[], lastOffset: number) =>
        nextProjectChatsOffset(last, lastOffset),
    };
  });

  return {
    chats: computed(() => query.data()?.pages.flatMap((page) => page.chats ?? []) ?? []),
    loading: query.isLoading,
    error: injectLoadFailure(query, 'The list of chats in the project', 'The chats could not be read.'),
    readAgain: () => void query.refetch(),
    loadingMore: query.isFetchingNextPage,
    hasMore: query.hasNextPage,
    total: computed(() => query.data()?.pages.at(-1)?.pagination?.total ?? 0),
    loadMore: async () => {
      if (!query.hasNextPage() || query.isFetchingNextPage()) return;
      await query.fetchNextPage();
    },
    removeChat: async (chatId) => {
      const id = projectId();
      try {
        await apiFetch(`/api/v1/projects/${id}?action=remove-chat`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId }),
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.projects.chats(id) }),
          queryClient.invalidateQueries({ queryKey: queryKeys.projects.detail(id) }),
          queryClient.invalidateQueries({ queryKey: queryKeys.projects.lists }),
          queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists }),
        ]);
        toasts.success('Chat removed from project');
      } catch (err) {
        const message = apiErrorMessage(err, 'Failed to remove chat');
        console.error('injectProjectChats: remove error', { projectId: id, chatId, message });
        toasts.error(message);
      }
    },
  };
}
