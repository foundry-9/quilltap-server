'use client'

/**
 * The Salon's disguise overlay, provided once by `SalonView` from
 * `useDisguiseLedger` and read by the surfaces that print a seat's name or
 * draw its face — the sidebar's cards and collapsed strip, Compose Mail.
 *
 * Outside a provider the overlay is the empty one: nobody is disguised, so a
 * component used elsewhere (or in a test) prints the real names.
 *
 * @module components/disguises/disguise-overlay-context
 */

import { createContext, useContext, type ReactNode } from 'react'
import { EMPTY_DISGUISE_OVERLAY, type DisguiseOverlay } from '@/lib/hooks/use-disguise-ledger'

const DisguiseOverlayContext = createContext<DisguiseOverlay>(EMPTY_DISGUISE_OVERLAY)

export function DisguiseOverlayProvider({ value, children }: { value: DisguiseOverlay; children: ReactNode }) {
  return <DisguiseOverlayContext.Provider value={value}>{children}</DisguiseOverlayContext.Provider>
}

/** The chat's disguise overlay; the empty one outside the Salon. */
export function useDisguiseOverlay(): DisguiseOverlay {
  return useContext(DisguiseOverlayContext)
}
