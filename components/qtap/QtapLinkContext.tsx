'use client'

import { createContext, useContext } from 'react'
import type { QtapUriParts } from '@/lib/doc-edit/qtap-uri'
import type { QtapLinkOrigin, QtapTargetResolution } from '@/lib/ui/qtap-link'

// Shared with the Angular app (5.0 port, lane L24).
export type { QtapLinkOrigin, QtapTargetKind, QtapTargetResolution } from '@/lib/ui/qtap-link'

export interface QtapLinkOpener {
  resolve: (parts: QtapUriParts, origin?: QtapLinkOrigin) => Promise<QtapTargetResolution>
  open: (parts: QtapUriParts, resolution: QtapTargetResolution, href: string, origin?: QtapLinkOrigin) => void
}

export const QtapLinkContext = createContext<QtapLinkOpener | null>(null)

export function useQtapLink(): QtapLinkOpener | null {
  return useContext(QtapLinkContext)
}