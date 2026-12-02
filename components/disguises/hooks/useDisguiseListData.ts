'use client'

/**
 * The Disguises browser's data: the disguises on the shelf being browsed. A
 * character's shelf lists only the character's own disguises — the library
 * has no merged view — so every row is managed here; the predicate is kept so
 * the rows and the folder view read as the other browsers' do.
 *
 * @module components/disguises/hooks/useDisguiseListData
 */

import { useCallback } from 'react'
import { useDisguiseList } from '@/lib/hooks/use-disguises'
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import type { DisguiseContainer } from '@/lib/disguises/container'

export function useDisguiseListData(container: DisguiseContainer | null, opts: { includeArchived: boolean }) {
  const { disguises, loading } = useDisguiseList(container, { includeArchived: opts.includeArchived })

  /** True when the disguise lives on the shelf being browsed. */
  const canManage = useCallback(
    (disguise: DisguiseWithOrigin): boolean => {
      if (!container) return false
      if (!disguise.origin) return true
      if (disguise.origin.scope !== container.scope) return false
      return container.scope === 'general' || disguise.origin.id === container.id
    },
    [container],
  )

  return { disguises, loading, canManage }
}

export type DisguiseListData = ReturnType<typeof useDisguiseListData>
