import { Injectable, type Signal } from "@angular/core";

import {
  DEFAULT_TOUCH_RETURN,
  TOUCH_RETURN_STORAGE_KEY,
  touchReturnCodec,
  type TouchReturn,
} from "@/lib/keyboard/touch-return";

import { persistentState } from "../ui/persistent-state";

/**
 * This browser's "Return on a touch keyboard" setting
 * (`@/lib/keyboard/touch-return`), held once for the whole page: the port of
 * `TouchReturnProvider` (`components/providers/touch-return-provider.tsx`).
 *
 * The Salon's composer and the Composition Mode card read and write this one
 * value. The workspace keeps both on the page at once, and two separate
 * `persistentState` signals for one key would not hear each other. It is read
 * from `localStorage` under the key React uses, written back on change and
 * kept in step with other browser tabs.
 *
 * Whether a Return adds a line is asked when the key is pressed, with
 * `touchReturnAddsNewline(touchReturn())`, never decided ahead of time.
 */
@Injectable({ providedIn: "root" })
export class TouchReturnSetting {
  private readonly value = persistentState<TouchReturn>(
    TOUCH_RETURN_STORAGE_KEY,
    DEFAULT_TOUCH_RETURN,
    touchReturnCodec,
  );

  /** What a plain Return does in chat mode on a touch keyboard. */
  readonly touchReturn: Signal<TouchReturn> = this.value.asReadonly();

  setTouchReturn(value: TouchReturn): void {
    this.value.set(value);
  }
}
