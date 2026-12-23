import { DestroyRef, computed, effect, inject, signal, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS } from '@/lib/schemas/dynamic-backgrounds.types';
import {
  RESIZE_DEBOUNCE_MS,
  currentOrientation,
  dynamicBackgroundUrl,
  selectDynamicBackgrounds,
  type CollageStatus,
  type DynamicBackgroundScope,
  type Orientation,
} from '@/lib/ui/dynamic-background';

import { injectChatSettings } from '../../data/chat-settings';
import { WORKSPACE_TAB_VISIBLE } from '../../ui/dialog-layer';

/** Landscape or portrait, re-read on a debounced resize that crosses the boundary. */
function injectOrientation(): Signal<Orientation> {
  const orientation = signal(currentOrientation());
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onResize = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => orientation.set(currentOrientation()), RESIZE_DEBOUNCE_MS);
  };
  window.addEventListener('resize', onResize);
  inject(DestroyRef).onDestroy(() => {
    if (timer) clearTimeout(timer);
    window.removeEventListener('resize', onResize);
  });
  return orientation.asReadonly();
}

/** Hold a URL back until it has loaded; keep the last good one meanwhile and on failure. */
function preloadedUrl(next: () => string | null, active: () => boolean): Signal<string | null> {
  const shown = signal<string | null>(null);
  effect((onCleanup) => {
    const url = next();
    if (!active() || !url || url === shown()) return;
    const image = new Image();
    image.onload = () => shown.set(url);
    // On failure, whatever is already up stays.
    image.src = url;
    onCleanup(() => {
      image.onload = null;
    });
  });
  return computed(() => (active() ? shown() : null));
}

/**
 * The page's dynamic background: the URL of a server-composed collage, or null
 * when the feature is off, the pool is below the floor, or the view is not on
 * screen. The port of `useDynamicBackground` (`hooks/useDynamicBackground.ts`).
 * A caller puts it first in the expression that already picks its background,
 * so null leaves that background in place.
 *
 * - The switch, uncensored allowance and interval come from the one
 *   chat-settings query (narrowed with `select`).
 * - Only the visible workspace tab asks: a kept-alive tab in the background
 *   composes nothing.
 * - A new URL is preloaded before it is given; the previous one stays up
 *   meanwhile, and stays if the new one fails, so a refresh shows no blank
 *   frame.
 *
 * Call it in an injection context. The project and character pages pass the
 * id as a function, so a signal read in it is followed.
 *
 * @example
 * private readonly collage = injectDynamicBackground('home');
 * private readonly collage = injectDynamicBackground('character', () => this.characterId());
 */
export function injectDynamicBackground(scope: 'home'): Signal<string | null>;
export function injectDynamicBackground(scope: 'project' | 'character', id: () => string | undefined): Signal<string | null>;
export function injectDynamicBackground(scope: DynamicBackgroundScope, id?: () => string | undefined): Signal<string | null> {
  const settings = injectChatSettings(selectDynamicBackgrounds);
  const visible = inject(WORKSPACE_TAB_VISIBLE);
  const orientation = injectOrientation();

  const enabled = computed(() => !!settings.data()?.enabled && visible() && (scope === 'home' || !!id?.()));

  const status = injectQuery(() => {
    const refreshMinutes = settings.data()?.refreshMinutes ?? DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS.refreshMinutes;
    const intervalMs = refreshMinutes * 60_000;
    const ownerId = scope === 'home' ? undefined : id?.();
    const shape = orientation();
    const on = enabled();
    return {
      queryKey: queryKeys.dynamicBackgrounds.status(scope, ownerId ?? null, shape, {
        allowUncensored: settings.data()?.allowUncensored ?? false,
        refreshMinutes,
      }),
      queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
        apiFetch<CollageStatus>(dynamicBackgroundUrl(scope, ownerId, shape), { signal: abort }),
      enabled: on,
      // A rotation timer, not a poll for server changes: each fetch mints a new
      // seed, so each tick is a new collage. No realtime topic stands in for it.
      refetchInterval: on ? intervalMs : (false as const),
      refetchIntervalInBackground: false,
      staleTime: intervalMs,
      refetchOnWindowFocus: false,
    };
  });

  const nextUrl = computed(() => {
    const data = status.data();
    return enabled() && data?.enabled && data.available ? data.url : null;
  });
  // Turning the feature off (or leaving the screen) gives null at once.
  return preloadedUrl(nextUrl, () => enabled() && !!status.data()?.available);
}
