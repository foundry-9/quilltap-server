import { InjectionToken, computed, inject, type Signal } from '@angular/core';

import type { SubsystemId } from '@/lib/foundry/subsystem-defaults';
import {
  resolveAllSubsystemInfo,
  resolveSubsystemInfo,
  subsystemBackgroundStyle,
  type ResolvedSubsystemInfo,
} from '@/lib/ui/theme/subsystem-info';

import { readReactive, type Reactive } from '../data/reactive';
import { ThemeService } from './theme.service';

export type { ResolvedSubsystemInfo } from '@/lib/ui/theme/subsystem-info';

/**
 * A Foundry subsystem's name, description and images as the shown theme has
 * them: the port of `useSubsystemInfo`, `useAllSubsystemInfo`
 * (`components/providers/theme/useSubsystemInfo.ts`) and
 * `useSubsystemBackgroundStyle`
 * (`components/providers/theme/useSubsystemBackgroundStyle.ts`). The merge is
 * `lib/ui/theme/subsystem-info.ts`, shared with React.
 */

/** The default definition of subsystem `id` with the shown theme's overrides merged on top. */
export function injectSubsystemInfo(id: Reactive<SubsystemId>): Signal<ResolvedSubsystemInfo> {
  const theme = inject(ThemeService);
  return computed(() => resolveSubsystemInfo(readReactive(id), theme.subsystems()));
}

/** Resolved info for all child subsystems (the cards on the Foundry hub), in the canonical display order. */
export function injectAllSubsystemInfo(): Signal<ResolvedSubsystemInfo[]> {
  const theme = inject(ThemeService);
  return computed(() => resolveAllSubsystemInfo(theme.subsystems()));
}

/**
 * The door through which a view hands its subsystem background to the
 * workspace's one arbitrated backdrop (React's `useReportWorkspaceBackdrop`).
 * Called once, where it may inject, with the image's address as a signal (null
 * for none); the receiver follows the signal and clears its entry when the
 * view is destroyed.
 *
 * The default does nothing, which is React's behaviour outside the workspace.
 * The workspace shell (row A6) owns the backdrop and provides the receiver.
 */
export const SUBSYSTEM_BACKDROP_REPORTER = new InjectionToken<(url: Signal<string | null>) => void>(
  'SUBSYSTEM_BACKDROP_REPORTER',
  { providedIn: 'root', factory: () => () => {} },
);

/**
 * The inline style that sets `--story-background-url` for a
 * `.qt-page-container`, resolved through the shown theme's subsystem
 * overrides; bind it with `[style]`. Undefined when the resolved image is
 * empty (the theme set `backgroundImage: 'none'`), so the page draws no story
 * background.
 *
 * It also reports the image through {@link SUBSYSTEM_BACKDROP_REPORTER}.
 */
export function injectSubsystemBackgroundStyle(
  id: Reactive<SubsystemId>,
): Signal<Record<string, string> | undefined> {
  const info = injectSubsystemInfo(id);
  inject(SUBSYSTEM_BACKDROP_REPORTER)(computed(() => info().backgroundImage || null));
  return computed(() => subsystemBackgroundStyle(info().backgroundImage));
}
