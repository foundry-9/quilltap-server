/** The user's autonomous-room defaults as the New Room form takes them. */

import { toAutonomousSettingsHint } from '@/lib/ui/new-chat/autonomous-settings-hint'

const hint = (autonomousRoomSettings: object) => toAutonomousSettingsHint({ autonomousRoomSettings } as never)

describe('toAutonomousSettingsHint', () => {
  it('is undefined without settings or an autonomous-room block', () => {
    expect(toAutonomousSettingsHint(undefined)).toBeUndefined()
    expect(toAutonomousSettingsHint(null)).toBeUndefined()
    expect(toAutonomousSettingsHint({} as never)).toBeUndefined()
  })

  it('takes visibility, the tool policy and the window in whole hours', () => {
    expect(
      hint({
        visibilityDefault: 'household',
        destructiveToolPolicy: 'opt_in_per_room',
        defaultFreshnessWindowMs: 5.6 * 3_600_000,
        dailyTokenBudget: 9,
      }),
    ).toEqual({ visibilityDefault: 'household', destructiveToolPolicy: 'opt_in_per_room', defaultFreshnessHours: 6 })
  })

  it.each([undefined, null, 0, -3_600_000, '3600000'])('leaves the window unset for %j', (ms) => {
    expect(hint({ defaultFreshnessWindowMs: ms })?.defaultFreshnessHours).toBeUndefined()
  })
})
