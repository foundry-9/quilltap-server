import { computed } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { TextReplacementRule } from '@/lib/schemas/text-replacement.types';
import { EMPTY_COMPILED, compileRules } from '@/lib/text-replacement/rules';

/** The rules' one address; a rule's own is `${TEXT_REPLACEMENT_RULES_URL}/<id>`. */
export const TEXT_REPLACEMENT_RULES_URL = '/api/v1/settings/text-replacements';

/**
 * The operator's text-replacement rules, and the same rules compiled for
 * lookup (`compileRules`): the port of `useTextReplacementRules`
 * (`lib/text-replacement/useTextReplacementRules.ts`). Until they load
 * `compiled` is empty, so an editor's plugin does nothing.
 *
 * A write invalidates `queryKeys.settings.textReplacements`. Call it in an
 * injection context.
 */
export function injectTextReplacementRules() {
  const query = injectQuery(() => ({
    queryKey: queryKeys.settings.textReplacements,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<{ rules?: TextReplacementRule[] }>(TEXT_REPLACEMENT_RULES_URL, { signal }),
  }));
  const rules = computed(() => query.data()?.rules);
  const compiled = computed(() => {
    const list = rules();
    return list ? compileRules(list) : EMPTY_COMPILED;
  });
  return { rules, compiled, isLoading: query.isLoading, error: query.error };
}
