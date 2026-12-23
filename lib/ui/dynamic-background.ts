/**
 * What a page asks of the dynamic backgrounds, whatever draws it: the scopes,
 * the answer's shape, the window's orientation and the address. Shared by
 * React's `useDynamicBackground` (`hooks/`) and the Angular
 * `injectDynamicBackground` (`web/src/app/surfaces/home/dynamic-background.ts`).
 *
 * @module lib/ui/dynamic-background
 */

import { DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS, type DynamicBackgroundsSettings } from '@/lib/schemas/dynamic-backgrounds.types'

export type DynamicBackgroundScope = 'home' | 'project' | 'character'
export type Orientation = 'landscape' | 'portrait'

/** What `GET /api/v1/system/dynamic-backgrounds` answers with. */
export interface CollageStatus {
  enabled: boolean
  available: boolean
  count: number
  refreshMinutes: number
  url: string | null
}

/** How long a resize settles before the orientation is read again. */
export const RESIZE_DEBOUNCE_MS = 250

/** The window's shape: which way a collage is composed. */
export function currentOrientation(): Orientation {
  if (typeof window === 'undefined') return 'landscape'
  return window.innerWidth >= window.innerHeight ? 'landscape' : 'portrait'
}

/** The chat-settings row's dynamic-background settings, with the defaults for what it leaves out. */
export function selectDynamicBackgrounds(settings: { dynamicBackgrounds?: Partial<DynamicBackgroundsSettings> }): DynamicBackgroundsSettings {
  return { ...DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS, ...settings.dynamicBackgrounds }
}

/** Where a page's collage is asked for. */
export function dynamicBackgroundUrl(scope: DynamicBackgroundScope, id: string | undefined, orientation: Orientation): string {
  const params = new URLSearchParams({ scope, orientation })
  if (scope !== 'home' && id) params.set('id', id)
  return `/api/v1/system/dynamic-backgrounds?${params.toString()}`
}
