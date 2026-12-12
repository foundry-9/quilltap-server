'use client'

/**
 * Touch Return Provider
 *
 * Holds this browser's "Return on a touch keyboard" setting
 * (`lib/keyboard/touch-return.ts`) once for the whole page, so the Salon's
 * composer and the Composition Mode card read and write one value: the
 * workspace keeps both mounted at once, and two separate `usePersistentState`
 * hooks in the same page would not hear each other (the `storage` event only
 * reaches other tabs). Read after hydration, written back on change, synced
 * across browser tabs.
 *
 * @module components/providers/touch-return-provider
 */

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { usePersistentState } from '@/hooks/usePersistentState'
import {
  DEFAULT_TOUCH_RETURN,
  TOUCH_RETURN_STORAGE_KEY,
  touchReturnCodec,
  type TouchReturn,
} from '@/lib/keyboard/touch-return'

interface TouchReturnContextValue {
  /** What a plain Return does in chat mode on a touch keyboard. */
  touchReturn: TouchReturn
  setTouchReturn: (value: TouchReturn) => void
}

const TouchReturnContext = createContext<TouchReturnContextValue | null>(null)

export function TouchReturnProvider({ children }: { children: ReactNode }) {
  const [touchReturn, setTouchReturn] = usePersistentState<TouchReturn>(
    TOUCH_RETURN_STORAGE_KEY,
    DEFAULT_TOUCH_RETURN,
    touchReturnCodec,
  )
  const value = useMemo<TouchReturnContextValue>(
    () => ({ touchReturn, setTouchReturn }),
    [touchReturn, setTouchReturn],
  )
  return <TouchReturnContext.Provider value={value}>{children}</TouchReturnContext.Provider>
}

/**
 * The setting and its setter. Outside the provider (a component rendered on
 * its own in a test) it answers the default and the setter does nothing.
 */
export function useTouchReturn(): TouchReturnContextValue {
  return useContext(TouchReturnContext) ?? FALLBACK
}

const FALLBACK: TouchReturnContextValue = {
  touchReturn: DEFAULT_TOUCH_RETURN,
  setTouchReturn: () => {},
}
