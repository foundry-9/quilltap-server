'use client'

/**
 * useProposalImport — `importProposal` (`lib/ui/wardrobe/proposal-import.ts`)
 * bound to a component, with whether it is under way.
 *
 * It says nothing to the operator: the calling wizard words its own toasts
 * from the result.
 *
 * @module components/wardrobe/proposal-review/useProposalImport
 */

import { useCallback, useState } from 'react'
import {
  importProposal,
  type ProposalImportOptions,
  type ProposalImportRequest,
  type ProposalImportResult,
} from '@/lib/ui/wardrobe/proposal-import'

export type {
  ProposalImportOutfit,
  ProposalImportPiece,
  ProposalImportRequest,
  ProposalImportResult,
  ProposalOutfitOutcome,
} from '@/lib/ui/wardrobe/proposal-import'
export type UseProposalImportOptions = ProposalImportOptions

export function useProposalImport({ container, folder, logLabel }: UseProposalImportOptions) {
  const [importing, setImporting] = useState(false)

  const run = useCallback(
    async (request: ProposalImportRequest): Promise<ProposalImportResult> => {
      setImporting(true)
      try {
        return await importProposal({ container, folder, logLabel }, request)
      } finally {
        setImporting(false)
      }
    },
    [container, folder, logLabel],
  )

  return { importing, run }
}
