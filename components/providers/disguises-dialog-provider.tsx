'use client'

/**
 * Disguises Dialog Provider — the Disguise-bound face of `ItemDialogProvider`
 * (`components/providers/item-dialog-provider.tsx`).
 *
 * Hosts the global Disguises dialog's open state. Any component in the
 * authenticated layout can summon it with `useDisguisesDialog().open()`,
 * passing an optional character, group or project whose shelf to browse, or
 * the chat it was opened from (with that chat's project, when it has one).
 *
 * @module components/providers/disguises-dialog-provider
 */

import type { ReactNode } from 'react'
import {
  ItemDialogProvider,
  useItemDialog,
  useItemDialogOptional,
  type DisguisesDialogContext,
  type ItemDialogContextValue,
} from './item-dialog-provider'

export type { DisguisesDialogContext } from './item-dialog-provider'

export function DisguisesDialogProvider({ children }: { children: ReactNode }) {
  return <ItemDialogProvider kind="disguises">{children}</ItemDialogProvider>
}

/** The Disguises dialog. Throws outside the provider. */
export function useDisguisesDialog(): ItemDialogContextValue<DisguisesDialogContext> {
  return useItemDialog('disguises')
}

/** The Disguises dialog, or null outside the provider. */
export function useDisguisesDialogOptional(): ItemDialogContextValue<DisguisesDialogContext> | null {
  return useItemDialogOptional('disguises')
}
