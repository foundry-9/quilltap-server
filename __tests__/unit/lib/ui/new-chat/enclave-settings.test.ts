/**
 * The Edit Enclave form's conversions between the milliseconds the room is
 * stored in and the hours and minutes the card speaks.
 */

import { enclaveSettingsRequest, statusToFormState, type RoomStatus } from '@/lib/ui/new-chat/enclave-settings'

const empty: RoomStatus = {
  scheduleCron: null,
  scheduleFreshnessWindowMs: null,
  budgetMaxTurns: null,
  budgetMaxTokens: null,
  budgetMaxWallClockMs: null,
  budgetEstimatedSpendCapUSD: null,
  budgetExcludeCacheHits: null,
  runVisibility: null,
  runDestructiveToolsAllowed: null,
}

const set: RoomStatus = {
  scheduleCron: '0 3 * * *',
  scheduleFreshnessWindowMs: 2 * 3_600_000,
  budgetMaxTurns: 12,
  budgetMaxTokens: 9000,
  budgetMaxWallClockMs: 45 * 60_000,
  budgetEstimatedSpendCapUSD: 1.5,
  budgetExcludeCacheHits: 0,
  runVisibility: 'household',
  runDestructiveToolsAllowed: 1,
}

describe('statusToFormState', () => {
  it('reads an unset room as blank, excluding cache hits and forbidding destructive tools', () => {
    expect(statusToFormState(empty)).toEqual({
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
    })
  })

  it('reads a set room in hours and minutes', () => {
    expect(statusToFormState(set)).toEqual({
      enabled: true,
      scheduleCron: '0 3 * * *',
      scheduleFreshnessHours: 2,
      budgetMaxTurns: 12,
      budgetMaxTokens: 9000,
      budgetMaxWallClockMinutes: 45,
      budgetEstimatedSpendCapUSD: 1.5,
      runVisibility: 'household',
      runDestructiveToolsAllowed: true,
      budgetExcludeCacheHits: false,
    })
    expect(statusToFormState({ ...set, budgetExcludeCacheHits: 1 }).budgetExcludeCacheHits).toBe(true)
  })
})

describe('enclaveSettingsRequest', () => {
  it('sends the milliseconds back, with the schedule trimmed', () => {
    const form = { ...statusToFormState(set), scheduleCron: ' 0 3 * * * ' }
    expect(enclaveSettingsRequest('Night watch', form)).toEqual({
      title: 'Night watch',
      scheduleCron: '0 3 * * *',
      scheduleFreshnessWindowMs: 7_200_000,
      budgetMaxTurns: 12,
      budgetMaxTokens: 9000,
      budgetMaxWallClockMs: 2_700_000,
      budgetEstimatedSpendCapUSD: 1.5,
      runVisibility: 'household',
      runDestructiveToolsAllowed: true,
      budgetExcludeCacheHits: false,
    })
  })

  it('clears a blanked value with null, and a zero or negative duration too', () => {
    const blank = enclaveSettingsRequest('t', statusToFormState(empty))
    expect(blank).toMatchObject({
      scheduleFreshnessWindowMs: null,
      budgetMaxTurns: null,
      budgetMaxTokens: null,
      budgetMaxWallClockMs: null,
      budgetEstimatedSpendCapUSD: null,
      runVisibility: null,
    })
    for (const n of [0, -1]) {
      const sent = enclaveSettingsRequest('t', {
        ...statusToFormState(empty),
        scheduleFreshnessHours: n,
        budgetMaxWallClockMinutes: n,
      })
      expect(sent.scheduleFreshnessWindowMs).toBeNull()
      expect(sent.budgetMaxWallClockMs).toBeNull()
    }
  })
})
