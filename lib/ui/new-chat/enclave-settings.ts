/**
 * The Edit Enclave form's unit conversions: the room's settings arrive and
 * leave in milliseconds, and the card speaks hours and minutes. Shared by both
 * UIs; moved from `components/new-chat/EditEnclaveModal.tsx` (5.0 port, L2).
 *
 * Pure and client-safe.
 *
 * @module lib/ui/new-chat/enclave-settings
 */

import type { NewChatAutonomousState } from './types'

const MS_PER_HOUR = 60 * 60 * 1000
const MS_PER_MINUTE = 60 * 1000

/** The room settings as they arrive from the autonomous-room status endpoint (milliseconds). */
export interface RoomStatus {
  scheduleCron: string | null
  scheduleFreshnessWindowMs: number | null
  budgetMaxTurns: number | null
  budgetMaxTokens: number | null
  budgetMaxWallClockMs: number | null
  budgetEstimatedSpendCapUSD: number | null
  budgetExcludeCacheHits: number | null
  runVisibility: 'owner_only' | 'household' | 'open' | null
  runDestructiveToolsAllowed: number | null
}

/** What the card shows until the room's settings arrive. */
export const EMPTY_ENCLAVE_SETTINGS: NewChatAutonomousState = {
  enabled: true,
  scheduleCron: '',
  scheduleFreshnessHours: null,
  budgetMaxTurns: null,
  budgetMaxTokens: null,
  budgetMaxWallClockMinutes: null,
  budgetEstimatedSpendCapUSD: null,
  runVisibility: null,
  runDestructiveToolsAllowed: false,
  budgetExcludeCacheHits: true,
}

/** Convert the status payload (ms) into the human-units form state the card edits. */
export function statusToFormState(s: RoomStatus): NewChatAutonomousState {
  return {
    enabled: true,
    scheduleCron: s.scheduleCron ?? '',
    scheduleFreshnessHours:
      s.scheduleFreshnessWindowMs == null
        ? null
        : Math.round(s.scheduleFreshnessWindowMs / MS_PER_HOUR),
    budgetMaxTurns: s.budgetMaxTurns ?? null,
    budgetMaxTokens: s.budgetMaxTokens ?? null,
    budgetMaxWallClockMinutes:
      s.budgetMaxWallClockMs == null ? null : Math.round(s.budgetMaxWallClockMs / MS_PER_MINUTE),
    budgetEstimatedSpendCapUSD: s.budgetEstimatedSpendCapUSD ?? null,
    runVisibility: s.runVisibility ?? null,
    runDestructiveToolsAllowed: s.runDestructiveToolsAllowed === 1,
    // Default to excluding cache hits when the column is null/absent.
    budgetExcludeCacheHits: (s.budgetExcludeCacheHits ?? 1) === 1,
  }
}

/**
 * The `?action=update-settings` body: the card's human units converted back to
 * the milliseconds the API and the database speak. null clears a
 * previously-set value; a number sets it.
 */
export function enclaveSettingsRequest(title: string, settings: NewChatAutonomousState) {
  return {
    title,
    scheduleCron: settings.scheduleCron.trim(),
    scheduleFreshnessWindowMs:
      settings.scheduleFreshnessHours != null && settings.scheduleFreshnessHours > 0
        ? settings.scheduleFreshnessHours * MS_PER_HOUR
        : null,
    budgetMaxTurns: settings.budgetMaxTurns ?? null,
    budgetMaxTokens: settings.budgetMaxTokens ?? null,
    budgetMaxWallClockMs:
      settings.budgetMaxWallClockMinutes != null && settings.budgetMaxWallClockMinutes > 0
        ? settings.budgetMaxWallClockMinutes * MS_PER_MINUTE
        : null,
    budgetEstimatedSpendCapUSD: settings.budgetEstimatedSpendCapUSD ?? null,
    runVisibility: settings.runVisibility,
    runDestructiveToolsAllowed: settings.runDestructiveToolsAllowed,
    budgetExcludeCacheHits: settings.budgetExcludeCacheHits,
  }
}
