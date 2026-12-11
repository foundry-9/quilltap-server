'use client'

/**
 * Return on a touch keyboard: this browser's setting (`lib/keyboard/touch-return.ts`),
 * shown on the Composition Mode card. It is kept in this browser, not in the
 * instance's chat settings, because it describes the device in hand.
 *
 * @module components/settings/chat-settings/TouchReturnSettings
 */

import { useTouchReturn } from '@/components/providers/touch-return-provider'
import { SettingsToggleRow } from './components/SettingsToggleRow'

export function TouchReturnSettings() {
  const { touchReturn, setTouchReturn } = useTouchReturn()

  return (
    <SettingsToggleRow
      checked={touchReturn === 'newline'}
      disabled={false}
      onChange={(checked) => setTouchReturn(checked ? 'newline' : 'send')}
      heading="On touch screens, Return adds a new line"
    >
      A telephone&apos;s keyboard keeps no Shift key handy, so while this is ticked (the
      default) Return begins a fresh line in chat mode and the Send button dispatches the
      message. Untick it and Return sends at once, as on a desk-bound typewriter. Keyboards
      with a mouse or trackpad are unaffected. Saved in this browser only.
    </SettingsToggleRow>
  )
}
