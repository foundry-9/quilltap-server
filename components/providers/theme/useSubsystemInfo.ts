'use client';

/**
 * Subsystem Info Hook
 *
 * Merges default Foundry subsystem definitions with theme-provided
 * overrides so that any component can display the correct name,
 * description, and images for each subsystem.
 *
 * @module providers/theme/useSubsystemInfo
 */

import { useMemo } from 'react';
import { useTheme } from './useTheme';
import type { SubsystemId } from '@/lib/foundry/subsystem-defaults';
// The merge lives in `lib/ui/theme/subsystem-info.ts`, which the Angular app
// shares (5.0 port).
import {
  resolveAllSubsystemInfo,
  resolveSubsystemInfo,
  type ResolvedSubsystemInfo,
} from '@/lib/ui/theme/subsystem-info';

export type { ResolvedSubsystemInfo };

/**
 * Get resolved info for a single subsystem.
 *
 * Returns the default definition with any active-theme overrides
 * merged on top (name, description, thumbnail, backgroundImage).
 */
export function useSubsystemInfo(id: SubsystemId): ResolvedSubsystemInfo {
  const { subsystems } = useTheme();

  return useMemo(() => resolveSubsystemInfo(id, subsystems), [id, subsystems]);
}

/**
 * Get resolved info for all child subsystems (the 10 cards on the Foundry hub).
 *
 * Returns an array in the canonical display order.
 */
export function useAllSubsystemInfo(): ResolvedSubsystemInfo[] {
  const { subsystems } = useTheme();

  return useMemo(() => resolveAllSubsystemInfo(subsystems), [subsystems]);
}
