import { computed, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { ThemePreviewImage } from '@/lib/themes/types';
import type { ThemeIcon, ThemeTokensResponse } from '@/lib/ui/theme/types';

/** The tokens answer, with the preview images it also carries. */
type ThemePreviewResponse = ThemeTokensResponse & { images?: ThemePreviewImage[] };

/** A theme's compiled CSS and choices, for the preview panel. */
export interface ThemePreviewCss {
  css: string;
  choices: Record<string, string>;
}

export interface ThemePreviewData {
  /** The compiled theme (null until loaded, and for the default theme). */
  readonly preview: Signal<ThemePreviewCss | null>;
  readonly icons: Signal<ThemeIcon[]>;
  readonly images: Signal<ThemePreviewImage[]>;
  readonly isLoading: Signal<boolean>;
  readonly error: Signal<string | null>;
}

/**
 * A theme's compiled CSS, choices, icon overrides and preview images, for its
 * preview: the port of `useThemePreview`
 * (`components/settings/appearance/hooks/useThemePreview.ts`). The answer is
 * kept under `queryKeys.themes.tokens(id)`, so reopening a preview shows it at
 * once. The default theme (`null`) needs no request.
 */
export function injectThemePreview(themeId: () => string | null): ThemePreviewData {
  const query = injectQuery(() => {
    const id = themeId();
    return {
      queryKey: queryKeys.themes.tokens(id ?? ''),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<ThemePreviewResponse>(`/api/v1/themes/${encodeURIComponent(id ?? '')}?action=tokens`, { signal }),
      enabled: id !== null,
    };
  });

  return {
    preview: computed(() => {
      const data = query.data();
      return data ? { css: data.css, choices: data.choices || {} } : null;
    }),
    icons: computed(() => query.data()?.icons ?? []),
    images: computed(() => query.data()?.images ?? []),
    isLoading: query.isLoading,
    error: computed(() => {
      const error = query.error();
      return error ? apiErrorMessage(error, 'Failed to load theme') : null;
    }),
  };
}
