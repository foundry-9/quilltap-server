/**
 * What a rich editor's typing aids read as the person types: the chat-settings
 * row's switches, the text replacements and the document search. Each is a
 * getter `hostPlugins` (`editor/plugin-sets.ts`) takes, so a setting that
 * changes takes effect without rebuilding the editor. The editor's owner makes
 * these reads.
 *
 * Call the `inject…` functions in an injection context.
 */

import { computed, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { isSameQueryInProgress, type DocReferenceCandidate } from '@/lib/doc-references/search';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { StoresNotSearched } from '@/lib/schemas/search.types';
import type { TextReplacementRule } from '@/lib/schemas/text-replacement.types';
import type { SmartTypographyOptions } from '@/lib/smart-typography/engine';
import { EMPTY_COMPILED, compileRules, type CompiledRules } from '@/lib/text-replacement/rules';

import type { DocReferenceSource } from '../editor/doc-ref/doc-ref-typeahead-plugin';
import { injectChatSettings } from './chat-settings';

/** How long a document list is offered again without asking: the shelves change while a document is open. */
const FILE_SEARCH_STALE_MS = 15_000;

/** The `:` emoji and `\` symbol typeaheads' switches (`composerEmoji`, `composerUnicode`), on unless set off. */
export function injectCharAids(): { emoji: () => boolean; unicode: () => boolean } {
  const settings = injectChatSettings();
  return {
    emoji: () => settings.data()?.composerEmoji ?? true,
    unicode: () => settings.data()?.composerUnicode ?? true,
  };
}

/** Dashes and ellipses as they are typed (`smartTypographySettings`), on unless set off. */
export function injectSmartTypography(): () => SmartTypographyOptions {
  const settings = injectChatSettings();
  return () => {
    const typography = settings.data()?.smartTypographySettings;
    return { dashes: typography?.dashes ?? true, ellipsis: typography?.ellipsis ?? true };
  };
}

/** The person's text replacements, or null while they are switched off. */
export function injectTextReplacements(): () => CompiledRules | null {
  const settings = injectChatSettings();
  const rules = injectQuery(() => ({
    queryKey: queryKeys.settings.textReplacements,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<{ rules?: TextReplacementRule[] }>('/api/v1/settings/text-replacements', { signal }),
  }));
  const compiled = computed(() => {
    const list = rules.data()?.rules;
    return list ? compileRules(list) : EMPTY_COMPILED;
  });
  return () => ((settings.data()?.textReplacementsEnabled ?? true) ? compiled() : null);
}

/** The `#` typeahead's documents, or null while `composerDocReferences` is off. */
export function injectDocReferences(): () => DocReferenceSource | null {
  const settings = injectChatSettings();
  const asked = signal({ term: '', limit: 0 });
  const query = injectQuery(() => {
    const { term, limit } = asked();
    return {
      queryKey: queryKeys.mountPoints.fileSearch(term, limit),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ results?: DocReferenceCandidate[] } & StoresNotSearched>(
          `/api/v1/mount-points?action=search-files&q=${encodeURIComponent(term)}&limit=${limit}`,
          { signal },
        ),
      enabled: term.length > 0,
      staleTime: FILE_SEARCH_STALE_MS,
      // The last list stays up while the next one loads, but only a list for
      // the same query still being typed.
      placeholderData: (previous: ({ results?: DocReferenceCandidate[] } & StoresNotSearched) | undefined, previousQuery: { queryKey: readonly unknown[] } | undefined) =>
        isSameQueryInProgress(previousQuery?.queryKey[2], term) ? previous : undefined,
    };
  });
  const source: DocReferenceSource = {
    search: (term, limit) => asked.set({ term, limit }),
    results: () => (asked().term ? (query.data()?.results ?? undefined) : undefined),
    isPending: () => query.isPending(),
    isFetching: () => query.isFetching(),
    isPrevious: () => query.isPlaceholderData(),
    isError: () => query.isError(),
    isIncomplete: () => !!(query.data()?.unreadStores || query.data()?.vaultsUnread),
  };
  return () => ((settings.data()?.composerDocReferences ?? true) ? source : null);
}
