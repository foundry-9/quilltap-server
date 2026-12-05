'use client'

/**
 * State and actions for the Library's global Search & Replace page.
 *
 * One preview (searched across every class) is kept until an input that
 * describes it changes; the class checkboxes only choose which classes the
 * replace will touch, so they never make it stale. A replace runs as a
 * blocking POST with live progress read from a side channel.
 *
 * @module components/tools/global-search-replace/useGlobalSearchReplace
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { showConfirmation } from '@/lib/alert'
import {
  REPLACE_TARGET_IDS,
  countOfTarget,
  type ReplaceTargetId,
} from '@/lib/search-replace/targets'
import type {
  GlobalReplacePreview,
  GlobalReplaceProgressEvent,
  GlobalReplaceRequest,
  GlobalReplaceResult,
  TargetPreview,
} from '@/lib/search-replace/types'
import { readReplaceProgress } from './progress-stream'

export interface RunProgress {
  targetId: ReplaceTargetId | null
  label: string | null
  /** 1-based position of the running class, and how many will run. */
  index: number
  total: number
  done: number
  of: number
}

const IDLE_PROGRESS: RunProgress = { targetId: null, label: null, index: 0, total: 0, done: 0, of: 0 }

const ALL_CHECKED: ReadonlySet<ReplaceTargetId> = new Set(REPLACE_TARGET_IDS)

/** Every cache that can be showing text a replace may have rewritten. */
const REWRITTEN_NAMESPACES = [
  queryKeys.chats.all,
  queryKeys.characters.all,
  queryKeys.memories.all,
  queryKeys.projects.all,
  queryKeys.groups.all,
  queryKeys.mountPoints.all,
  queryKeys.documents.all,
  queryKeys.files.all,
  queryKeys.scenarios.all,
  queryKeys.wardrobe.all,
  queryKeys.inventory.all,
  queryKeys.atlas.all,
  queryKeys.disguises.all,
  queryKeys.mailbox.all,
  queryKeys.home.all,
  queryKeys.uiSearch.all,
] as const

interface PreviewVars {
  request: GlobalReplaceRequest
  signal: AbortSignal
}

/** What a replace will do, over the checked classes only. */
export interface ReplaceSummary {
  occurrences: number
  records: number
  classes: number
}

export function summarizeChecked(
  preview: GlobalReplacePreview | null,
  checked: ReadonlySet<ReplaceTargetId>,
): ReplaceSummary {
  const summary: ReplaceSummary = { occurrences: 0, records: 0, classes: 0 }
  for (const target of preview?.targets ?? []) {
    if (!checked.has(target.id) || target.records <= 0) continue
    summary.occurrences += target.occurrences
    summary.records += target.records
    summary.classes += 1
  }
  return summary
}

export function useGlobalSearchReplace() {
  const queryClient = useQueryClient()

  const [searchText, setSearchText] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(true)
  const [wholeWord, setWholeWord] = useState(true)
  const [checked, setChecked] = useState<ReadonlySet<ReplaceTargetId>>(ALL_CHECKED)

  // The preview remembers the inputs it describes; a mismatch means stale.
  const [previewed, setPreviewed] = useState<{ preview: GlobalReplacePreview; key: string } | null>(null)
  // A search in flight, or its failure, belongs to the inputs it was made for.
  const [searchingKey, setSearchingKey] = useState<string | null>(null)
  const [failedSearch, setFailedSearch] = useState<{ key: string; message: string } | null>(null)

  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<RunProgress>(IDLE_PROGRESS)
  const [result, setResult] = useState<GlobalReplaceResult | null>(null)
  const [runError, setRunError] = useState<string | null>(null)

  const inputKey = JSON.stringify([searchText, replaceText, caseSensitive, wholeWord])

  // The one preview request that may still land (#324).
  const previewAbortRef = useRef<AbortController | null>(null)

  const { mutateAsync: previewAsync } = useMutation({
    mutationFn: ({ request, signal }: PreviewVars) =>
      apiFetch<GlobalReplacePreview>('/api/v1/search-replace?action=global-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal,
      }),
  })

  const { mutateAsync: executeAsync } = useMutation({
    mutationFn: (request: GlobalReplaceRequest) =>
      apiFetch<GlobalReplaceResult>('/api/v1/search-replace?action=global-execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      }),
  })

  // Any change to what a preview describes makes it stale. The shown preview,
  // search state and error are all keyed to the inputs they were made for, so
  // they vanish at once; this only aborts a request still in flight so a late
  // answer cannot land.
  useEffect(() => {
    return () => {
      previewAbortRef.current?.abort()
      previewAbortRef.current = null
    }
  }, [inputKey])

  // The progress reader of a running replace; closed if the page goes away.
  const runAbortRef = useRef<AbortController | null>(null)
  useEffect(() => () => runAbortRef.current?.abort(), [])

  const searching = searchingKey === inputKey
  const searchError = failedSearch && failedSearch.key === inputKey ? failedSearch.message : null

  const preview = previewed && previewed.key === inputKey ? previewed.preview : null

  const previewById = useMemo(() => {
    const map = new Map<ReplaceTargetId, TargetPreview>()
    for (const target of preview?.targets ?? []) map.set(target.id, target)
    return map
  }, [preview])

  const summary = useMemo(() => summarizeChecked(preview, checked), [preview, checked])

  const canSearch =
    !running && !searching && searchText.trim().length > 0 && searchText !== replaceText

  const canReplace = !running && !searching && preview !== null && summary.occurrences > 0

  const search = useCallback(async () => {
    if (!canSearch) return
    previewAbortRef.current?.abort()
    const controller = new AbortController()
    previewAbortRef.current = controller
    const key = inputKey
    setSearchingKey(key)
    setFailedSearch(null)
    setResult(null)
    setRunError(null)
    try {
      const data = await previewAsync({
        request: { searchText, replaceText, caseSensitive, wholeWord, targets: [...REPLACE_TARGET_IDS] },
        signal: controller.signal,
      })
      if (previewAbortRef.current !== controller) return
      setPreviewed({ preview: data, key })
    } catch (err) {
      if (previewAbortRef.current !== controller) return
      setFailedSearch({ key, message: apiErrorMessage(err, 'The search could not be carried out') })
    } finally {
      if (previewAbortRef.current === controller) previewAbortRef.current = null
      // Cleared by key, not by controller: an input changed mid-search drops
      // the controller, and changing it back must not read as still searching.
      setSearchingKey((current) => (current === key ? null : current))
    }
  }, [canSearch, inputKey, previewAsync, searchText, replaceText, caseSensitive, wholeWord])

  const toggleTarget = useCallback((id: ReplaceTargetId, on: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const selectAll = useCallback(() => setChecked(new Set(REPLACE_TARGET_IDS)), [])
  const selectNone = useCallback(() => setChecked(new Set()), [])

  const applyProgress = useCallback((event: GlobalReplaceProgressEvent) => {
    if (event.kind === 'target') {
      setProgress({
        targetId: event.targetId,
        label: event.label,
        index: event.index,
        total: event.total,
        done: 0,
        of: 0,
      })
    } else if (event.kind === 'progress') {
      setProgress((prev) => ({ ...prev, targetId: event.targetId, done: event.done, of: event.total }))
    }
  }, [])

  const replace = useCallback(async () => {
    if (!canReplace || !preview) return
    const targets = preview.targets
      .filter((t) => checked.has(t.id) && t.records > 0)
      .map((t) => t.id)
    if (targets.length === 0) return

    const records = summary.records
    const confirmed = await showConfirmation(
      `This will rewrite ${summary.occurrences.toLocaleString('en-US')} ` +
        `${summary.occurrences === 1 ? 'occurrence' : 'occurrences'} in ` +
        `${records.toLocaleString('en-US')} ${records === 1 ? 'record' : 'records'} ` +
        `across ${summary.classes} ${summary.classes === 1 ? 'class' : 'classes'}. ` +
        'It cannot be undone. Continue?',
    )
    if (!confirmed) return

    const progressId = crypto.randomUUID()
    const controller = new AbortController()
    runAbortRef.current = controller
    setRunning(true)
    setRunError(null)
    setResult(null)
    setProgress({ ...IDLE_PROGRESS, total: targets.length })

    // Open the reader BEFORE the POST so the first class cannot be missed.
    void readReplaceProgress(progressId, controller.signal, applyProgress)

    try {
      const outcome = await executeAsync({
        searchText,
        replaceText,
        caseSensitive,
        wholeWord,
        targets,
        progressId,
      })
      setResult(outcome)
    } catch (err) {
      // No transaction spans the classes, so a run that failed part-way (or
      // whose answer was lost in transit) may already have rewritten some.
      setRunError(
        `${apiErrorMessage(err, 'The replacement could not be carried out')} ` +
          'Some records may already have been rewritten; search again to see what remains.',
      )
    } finally {
      controller.abort()
      if (runAbortRef.current === controller) runAbortRef.current = null
      // Succeeded or not, the text the preview described may have changed.
      previewAbortRef.current?.abort()
      setPreviewed(null)
      for (const queryKey of REWRITTEN_NAMESPACES) {
        void queryClient.invalidateQueries({ queryKey })
      }
      setRunning(false)
      setProgress(IDLE_PROGRESS)
    }
  }, [
    canReplace,
    preview,
    checked,
    summary,
    applyProgress,
    executeAsync,
    queryClient,
    searchText,
    replaceText,
    caseSensitive,
    wholeWord,
  ])

  const startAgain = useCallback(() => {
    previewAbortRef.current?.abort()
    previewAbortRef.current = null
    setPreviewed(null)
    setResult(null)
    setRunError(null)
    setFailedSearch(null)
    setSearchingKey(null)
  }, [])

  return {
    searchText,
    setSearchText,
    replaceText,
    setReplaceText,
    caseSensitive,
    setCaseSensitive,
    wholeWord,
    setWholeWord,
    checked,
    toggleTarget,
    selectAll,
    selectNone,
    preview,
    previewById,
    summary,
    searching,
    searchError,
    running,
    progress,
    result,
    runError,
    canSearch,
    canReplace,
    search,
    replace,
    startAgain,
  }
}

export type GlobalSearchReplaceState = ReturnType<typeof useGlobalSearchReplace>

/** "12 messages · 31 occurrences", or "Nothing found". */
export function describeFound(id: ReplaceTargetId, found: TargetPreview): string {
  if (found.records === 0) return 'Nothing found'
  const occurrences = `${found.occurrences.toLocaleString('en-US')} ${found.occurrences === 1 ? 'occurrence' : 'occurrences'}`
  return `${countOfTarget(id, found.records)} · ${occurrences}`
}
