/**
 * A Foundry subsystem's name, description and images as the active theme
 * shows them: the defaults with the theme's overrides merged on top. Shared
 * by React's `useSubsystemInfo` and the Angular app's (5.0 port).
 *
 * @module lib/ui/theme/subsystem-info
 */

import {
  CHILD_SUBSYSTEM_IDS,
  DEFAULT_SUBSYSTEM_DEFINITIONS,
  type SubsystemDefinition,
  type SubsystemId,
} from '@/lib/foundry/subsystem-defaults';
import type { SubsystemOverride } from '@/lib/themes/types';

/**
 * Resolved subsystem info — defaults with theme overrides merged in.
 */
export interface ResolvedSubsystemInfo extends SubsystemDefinition {}

/**
 * The default definition with any active-theme overrides merged on top
 * (name, description, thumbnail, backgroundImage). `'none'` for an image
 * means the theme shows none.
 */
export function resolveSubsystemInfo(
  id: SubsystemId,
  subsystems: Record<string, SubsystemOverride> | null | undefined,
): ResolvedSubsystemInfo {
  const defaults = DEFAULT_SUBSYSTEM_DEFINITIONS[id];
  const overrides = subsystems?.[id];
  if (!overrides) return defaults;

  const bgImage = overrides.backgroundImage ?? defaults.backgroundImage;
  return {
    ...defaults,
    name: overrides.name ?? defaults.name,
    description: overrides.description ?? defaults.description,
    thumbnail: overrides.thumbnail === 'none' ? '' : (overrides.thumbnail ?? defaults.thumbnail),
    backgroundImage: bgImage === 'none' ? '' : bgImage,
  };
}

/** Resolved info for all child subsystems (the cards on the Foundry hub), in the canonical display order. */
export function resolveAllSubsystemInfo(
  subsystems: Record<string, SubsystemOverride> | null | undefined,
): ResolvedSubsystemInfo[] {
  return CHILD_SUBSYSTEM_IDS.map((id) => resolveSubsystemInfo(id, subsystems));
}

/**
 * The inline style that sets `--story-background-url` for a
 * `.qt-page-container`, or undefined when the resolved image is empty (the
 * theme set `backgroundImage: 'none'`), so the page draws no story background.
 */
export function subsystemBackgroundStyle(backgroundImage: string): Record<string, string> | undefined {
  if (!backgroundImage) return undefined;
  return { '--story-background-url': `url(${backgroundImage})` };
}
