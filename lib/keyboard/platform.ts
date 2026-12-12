/**
 * The one platform question the keyboard asks: is Primary the Command key?
 *
 * Only `lib/keyboard/` and `lib/utils/platform.ts` call `isMacPlatform`
 * (`__tests__/unit/lib/keyboard/keydown-chokepoint.test.ts`). Code that shows a
 * key to a person formats it with `formatChord` and reads the platform here
 * or through `useMacKeyboard()` (`lib/keyboard/use-shortcut.ts`).
 *
 * @module lib/keyboard/platform
 */

import { isMacPlatform } from '@/lib/utils/platform'

/** True on a Mac, where Primary is Cmd and Alt is Option. False on the server. */
export function isMacKeyboard(): boolean {
  return isMacPlatform()
}
