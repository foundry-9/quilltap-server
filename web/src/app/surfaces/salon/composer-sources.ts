import { computed, inject, signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { isSameQueryInProgress } from '@/lib/doc-references/search';
import type { SlashCommandContext, SlashCustomToolRef } from '@/lib/editor/slash-command-host';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { ComposerAction, SlashBuiltInToolSource, SlashCustomToolSource } from '@/lib/slash-commands';
import type { StoresNotSearched } from '@/lib/schemas/search.types';
import { requestRngPendingResult, type RngRequestArgs } from '@/lib/ui/salon/rng-request';
import { runBuiltInTool } from '@/lib/ui/salon/run-tool-request';

import type { DocReferenceCandidate, DocReferenceSource } from '../../editor/doc-ref/doc-ref-typeahead-plugin';
import type { SlashCommandHost } from '../../editor/slash/slash-command-plugin';
import { ToastService } from '../../ui/toast.service';
import { SalonSession } from './salon-session';

/** The `#` menu's documents. Called in an injection context. */
export function injectDocReferenceSource(): DocReferenceSource {
  const asked = signal({ term: '', limit: 0 });
  const query = injectQuery(() => {
    const { term, limit } = asked();
    return {
      queryKey: queryKeys.mountPoints.fileSearch(term, limit),
      queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
        apiFetch<{ results?: DocReferenceCandidate[] } & StoresNotSearched>(
          `/api/v1/mount-points?action=search-files&q=${encodeURIComponent(term)}&limit=${limit}`,
          { signal: abort },
        ),
      enabled: term.length > 0,
      staleTime: 15_000,
      // The last list stays while the next loads, but only for the query still being typed.
      placeholderData: (
        previous: ({ results?: DocReferenceCandidate[] } & StoresNotSearched) | undefined,
        previousQuery: { queryKey: readonly unknown[] } | undefined,
      ) => (isSameQueryInProgress(previousQuery?.queryKey[2], term) ? previous : undefined),
    };
  });
  return {
    search: (term, limit) => asked.set({ term, limit }),
    results: () => query.data()?.results,
    isPending: () => query.isPending(),
    isFetching: () => query.isFetching(),
    isPrevious: () => query.isPlaceholderData(),
    isError: () => query.isError(),
    isIncomplete: () => !!(query.data()?.unreadStores || query.data()?.vaultsUnread),
  };
}

const QUICK_ROLLS: ReadonlyArray<[ComposerAction, RngRequestArgs]> = [
  ['d6', { type: 6, rolls: 1 }],
  ['d20', { type: 20, rolls: 1 }],
  ['coin', { type: 'flip_coin', rolls: 1 }],
  ['bottle', { type: 'spin_the_bottle', rolls: 1 }],
];

/** Whether the chat has custom tools, or definitions that failed to load: either is worth a button. */
export function injectCustomTools(chatId: () => string, enabled: () => boolean = () => true) {
  return injectQuery(() => ({
    queryKey: queryKeys.customTools.byChat(chatId()),
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<{ tools: SlashCustomToolSource[]; errors?: unknown[] }>(`/api/v1/chats/${chatId()}/custom-tools`, {
        signal: abort,
      }),
    enabled: enabled(),
  }));
}

/**
 * The composer's side of the `/` menu: the gutter's own handlers, the tool
 * dialogs, and at once the tools that ask for nothing. Called in an injection
 * context.
 */
export function injectSlashCommandHost(
  actions: Partial<Record<ComposerAction, () => void>>,
  open: Pick<SlashCommandContext, 'openRunTool' | 'openCustomTool'>,
): SlashCommandHost {
  const session = inject(SalonSession);
  const toasts = inject(ToastService);
  const queryClient = inject(QueryClient);
  const chatId = session.chatId;
  const menuOpen = signal(false);

  const available = injectCustomTools(chatId);
  const customToolsAvailable = computed(
    () => (available.data()?.tools?.length ?? 0) > 0 || (available.data()?.errors?.length ?? 0) > 0,
  );
  const builtIn = injectQuery(() => ({
    queryKey: queryKeys.tools.byChat(chatId()),
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<{ tools: SlashBuiltInToolSource[] }>(`/api/v1/tools?chatId=${encodeURIComponent(chatId())}&includeSchemas=true`, {
        signal: abort,
      }),
    enabled: menuOpen(),
    staleTime: 60_000,
  }));

  const rolls = Object.fromEntries(
    QUICK_ROLLS.map(([action, args]) => [
      action,
      () => {
        requestRngPendingResult(chatId(), args)
          .then((result) => session.composer.addPendingToolResult(result))
          .catch((err: unknown) => toasts.error(getErrorMessage(err, 'The dice would not roll')));
      },
    ]),
  );

  /** Run Tool's default: the first character seated. */
  const defaultCharacterId = () =>
    session.chat()?.participants.find((p) => p.type === 'CHARACTER' && p.isActive && !p.removedAt)?.character?.id ?? null;

  return {
    context: {
      get chatId() {
        return chatId();
      },
      actions: { ...actions, ...rolls },
      ...open,
      get customToolsAvailable() {
        return customToolsAvailable();
      },
      async runBuiltInNow(toolId: string) {
        try {
          await runBuiltInTool(chatId(), { toolName: toolId, arguments: {}, characterId: defaultCharacterId(), private: false });
          toasts.success(`Prospero has run ${toolId}.`);
          void session.data.fetchChat();
        } catch (err) {
          toasts.error(apiErrorMessage(err, '') || `${toolId} could not be run`);
        }
      },
      async runCustomNow(tool: SlashCustomToolRef) {
        try {
          await apiFetch(`/api/v1/chats/${chatId()}/custom-tools?action=run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // `private` is left out: the definition's own visibility decides.
            body: JSON.stringify({ tool: tool.name, parameters: null, asCharacterId: tool.asCharacterId }),
          });
          toasts.success(`Pascal has settled ${tool.name}.`);
          void queryClient.invalidateQueries({ queryKey: queryKeys.chats.detail(chatId()) });
          void queryClient.invalidateQueries({ queryKey: queryKeys.customTools.byChat(chatId()) });
          void session.data.fetchChat();
        } catch (err) {
          toasts.error(apiErrorMessage(err, `${tool.name} could not be run`));
        }
      },
    },
    builtInTools: { tools: () => builtIn.data()?.tools, isPending: () => builtIn.isPending() },
    customTools: { tools: () => available.data()?.tools, isPending: () => available.isPending() },
    setMenuOpen: (next) => {
      // Pascal's roster is asked afresh at each opening.
      if (next && !menuOpen() && customToolsAvailable()) void available.refetch();
      menuOpen.set(next);
    },
  };
}
