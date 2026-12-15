'use client'

/**
 * StrayFilesNotice — the Files page (the Quilltap Uploads store) and its word
 * about files found loose in the instance's `files/` directory, in no store:
 * dropped there by hand, or left behind by an older version of Quilltap. It
 * appears only when there are some, and offers to file them into the Quilltap
 * Uploads store under `recovered/` or to discard them. What counts as stray
 * (the survey reads the directory itself), and what each choice does, is
 * `lib/files/stray-files.ts`.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { showConfirmation } from '@/lib/alert'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { formatBytes } from '@/lib/utils/format-bytes'
import type { StrayFileMode, StrayFileOutcome, StrayFileSurvey } from '@/lib/files/stray-files'

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

function outcomeMessage(outcome: StrayFileOutcome): string {
  const parts: string[] = []
  if (outcome.filed > 0) parts.push(`${count(outcome.filed, 'file')} filed under recovered/`)
  if (outcome.discarded > 0) parts.push(`${count(outcome.discarded, 'file')} discarded`)
  return parts.length > 0 ? `Strays settled: ${parts.join(', ')}.` : 'Nothing needed settling after all.'
}

export function StrayFilesNotice() {
  const queryClient = useQueryClient()
  const { data: survey } = useQuery({
    queryKey: queryKeys.mountPoints.strayFiles(),
    queryFn: ({ signal }) => apiFetch<StrayFileSurvey>('/api/v1/mount-points?action=stray-files', { signal }),
  })

  const { mutate: settle, isPending } = useMutation({
    mutationFn: (mode: StrayFileMode) =>
      apiFetch<StrayFileOutcome>('/api/v1/mount-points?action=settle-stray-files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      }),
    onSuccess: (outcome) => {
      if (outcome.errors.length > 0) {
        showErrorToast(`${count(outcome.errors.length, 'stray file')} would not be settled. The logs have the particulars.`)
      } else {
        showSuccessToast(outcomeMessage(outcome))
      }
    },
    onError: (error) => {
      showErrorToast(apiErrorMessage(error, 'The strays could not be settled just now.'))
    },
    // The survey and the store's own listing (which gains recovered/) both changed.
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.all }),
  })

  // Nothing is offered while the start-up filing is still moving older files into stores.
  if (!survey || survey.waitingForStartupFiling || survey.strayCount === 0) return null

  const discard = async () => {
    const losing = survey.uniqueCount > 0
      ? ` ${count(survey.uniqueCount, 'file')} (${formatBytes(survey.uniqueSize)}) exist nowhere else and will be gone for good.`
      : ''
    const confirmed = await showConfirmation({
      body: `Discard ${count(survey.strayCount, 'stray file')}?${losing}`,
      confirmLabel: 'Discard files',
      tone: 'danger',
    })
    if (confirmed) settle('discard')
  }

  return (
    <div className="qt-alert qt-alert-warning mt-6" role="status" data-testid="stray-files-notice">
      <p className="qt-text-small">
        <strong>{count(survey.strayCount, 'stray file')}</strong> ({formatBytes(survey.totalSize)}) turned up loose in
        the files directory, belonging to no store at all.
        {survey.duplicateCount > 0 && (
          <>
            {' '}
            {survey.duplicateCount === 1 ? 'One is a copy' : `${survey.duplicateCount} are copies`} of something
            already on file, and will simply be cleared away.
          </>
        )}
        {survey.uniqueCount > 0 && (
          <>
            {' '}
            {survey.uniqueCount === 1 ? 'One exists' : `${survey.uniqueCount} exist`} nowhere else, and may be filed
            here under <code className="qt-code-inline">recovered/</code> or thrown out.
          </>
        )}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="qt-button-primary qt-button-sm" disabled={isPending} onClick={() => settle('file')}>
          {isPending ? 'Settling…' : 'File them'}
        </button>
        <button type="button" className="qt-button-secondary qt-button-sm" disabled={isPending} onClick={() => void discard()}>
          Discard them
        </button>
      </div>
    </div>
  )
}
