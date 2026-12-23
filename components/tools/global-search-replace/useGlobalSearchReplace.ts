'use client'

/**
 * State and actions for the Library's global Search & Replace page.
 *
 * One preview (searched across every class) is kept until an input that
 * describes it changes; the class checkboxes only choose which classes the
 * replace will touch, so they never make it stale. A replace runs as a
 * blocking POST with live progress read from a side channel.
 *
 * The run belongs to the server, not the tab (#441): on load the page asks
 * what is running (`global-status`) and, if a replace is, re-attaches to its
 * progress and waits for its result; either way it can ask the run to stop
 * (`global-stop`) before its next record.
 *
 * @module components/tools/global-search-replace/useGlobalSearchReplace
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { showConfirmation } from '@/lib/alert'
import { REPLACE_TARGET_IDS, type ReplaceTargetId } from '@/lib/search-replace/targets'
import type {
  GlobalReplacePreview,
  GlobalReplaceProgressEvent,
  GlobalReplaceRequest,
  GlobalReplaceResult,
  TargetPreview,
} from '@/lib/search-replace/types'
import type { GlobalReplaceStatus } from '@/lib/search-replace/run-lock'
import { readReplaceProgress } from './progress-stream'
import { clientUuid } from '@/lib/utils/client-uuid'
// The page's framework-free half, shared with the Angular app (5.0 port, lane L32).
import {
  ALL_CHECKED,
  ALREADY_RUNNING_NOTICE,
  IDLE_PROGRESS,
  PARTIAL_RUN_WARNING,
  REATTACH_POLL_MS,
  REWRITTEN_NAMESPACES,
  summarizeChecked,
  type RunProgress,
} from '@/lib/ui/search-replace/global-replace'

export {
  REATTACH_POLL_MS,
  describeFound,
  summarizeChecked,
  type ReplaceSummary,
  type RunProgress,
} from '@/lib/ui/search-replace/global-replace'

const STATUS_URL = '/api/v1/search-replace?action=global-status'

interface PreviewVars {
  request: GlobalReplaceRequest
  signal: AbortSignal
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
  // A stop has been asked for and the run has not yet ended.
  const [stopping, setStopping] = useState(false)
  // Watching a run this page did not start (it was running when the page loaded).
  const [reattached, setReattached] = useState(false)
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

  /** Everything a run ending does to the page, whoever started the run. */
  const settleRun = useCallback(() => {
    previewAbortRef.current?.abort()
    setPreviewed(null)
    for (const queryKey of REWRITTEN_NAMESPACES) {
      void queryClient.invalidateQueries({ queryKey })
    }
    setRunning(false)
    setStopping(false)
    setReattached(false)
    setProgress(IDLE_PROGRESS)
  }, [queryClient])

  // The watcher of a run this page did not start; replaced by each attach.
  const attachRef = useRef<{ controller: AbortController; pollTimer: ReturnType<typeof setTimeout> | null } | null>(null)

  /**
   * Ask what is running and, if a replace is, show it, follow its progress
   * and read its result when it ends. Runs on mount (a run started in another
   * tab, or before a reload) and again when our own replace is refused with
   * 409 because one is already running. `keepNotice` leaves the page's current
   * message up while it attaches.
   */
  const attachToRunning = useCallback((options: { keepNotice?: boolean } = {}) => {
    if (attachRef.current) {
      attachRef.current.controller.abort()
      if (attachRef.current.pollTimer) clearTimeout(attachRef.current.pollTimer)
    }
    const handle: { controller: AbortController; pollTimer: ReturnType<typeof setTimeout> | null } = {
      controller: new AbortController(),
      pollTimer: null,
    }
    attachRef.current = handle
    const controller = handle.controller

    const readStatus = () => apiFetch<GlobalReplaceStatus>(STATUS_URL, { signal: controller.signal })

    const follow = async () => {
      let status: GlobalReplaceStatus
      try {
        status = await readStatus()
      } catch {
        return
      }
      const run = status.running
      if (!run || controller.signal.aborted) return
      console.debug('[GlobalSearchReplace] Re-attaching to a running replace', { progressId: run.progressId })

      setSearchText(run.searchText)
      setReplaceText(run.replaceText)
      setCaseSensitive(run.caseSensitive)
      setWholeWord(run.wholeWord)
      setResult(null)
      if (!options.keepNotice) setRunError(null)
      setRunning(true)
      setReattached(true)
      setStopping(run.stopRequested)
      setProgress({ ...IDLE_PROGRESS, total: run.targets.length })
      if (run.progressId) {
        // The bus buffers per id, so the reader replays what it missed.
        void readReplaceProgress(run.progressId, controller.signal, applyProgress)
      }

      const poll = async () => {
        if (controller.signal.aborted) return
        try {
          const next = await readStatus()
          if (next.running && next.running.progressId === run.progressId) {
            setStopping(next.running.stopRequested)
            handle.pollTimer = setTimeout(() => void poll(), REATTACH_POLL_MS)
            return
          }
          const last = next.last
          if (last && last.progressId === run.progressId && last.result) {
            setRunError(null)
            setResult(last.result)
          } else if (last && last.progressId === run.progressId && last.error) {
            setRunError(`The replacement failed: ${last.error} ${PARTIAL_RUN_WARNING}`)
          } else {
            setRunError(`The replacement ended, but its result could not be read. ${PARTIAL_RUN_WARNING}`)
          }
          settleRun()
        } catch {
          if (!controller.signal.aborted) handle.pollTimer = setTimeout(() => void poll(), REATTACH_POLL_MS)
        }
      }
      handle.pollTimer = setTimeout(() => void poll(), REATTACH_POLL_MS)
    }

    void follow()
  }, [applyProgress, settleRun])

  // Checked once, on mount; the watcher stops when the page goes away.
  useEffect(() => {
    attachToRunning()
    return () => {
      const handle = attachRef.current
      attachRef.current = null
      if (handle) {
        handle.controller.abort()
        if (handle.pollTimer) clearTimeout(handle.pollTimer)
      }
    }
  }, [attachToRunning])

  const stop = useCallback(async () => {
    if (!running || stopping) return
    setStopping(true)
    try {
      await apiFetch<{ stopRequested: boolean }>('/api/v1/search-replace?action=global-stop', { method: 'POST' })
    } catch (err) {
      // 409: it ended on its own between the click and the request.
      console.debug('[GlobalSearchReplace] Stop request not taken', { error: apiErrorMessage(err, 'unknown') })
    }
  }, [running, stopping])

  const replace = useCallback(async () => {
    if (!canReplace || !preview) return
    const targets = preview.targets
      .filter((t) => checked.has(t.id) && t.records > 0)
      .map((t) => t.id)
    if (targets.length === 0) return

    const records = summary.records
    const confirmed = await showConfirmation({
      body:
        `This will rewrite ${summary.occurrences.toLocaleString('en-US')} ` +
        `${summary.occurrences === 1 ? 'occurrence' : 'occurrences'} in ` +
        `${records.toLocaleString('en-US')} ${records === 1 ? 'record' : 'records'} ` +
        `across ${summary.classes} ${summary.classes === 1 ? 'class' : 'classes'}. ` +
        'It cannot be undone. Continue?',
      confirmLabel: 'Replace all',
      tone: 'danger',
    })
    if (!confirmed) return

    const progressId = clientUuid()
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
      if (err instanceof ApiFetchError && err.status === 409) {
        // Refused before it began: another replace holds the run lock. Nothing
        // of ours was written; follow the one that is running instead.
        console.debug('[GlobalSearchReplace] Replace refused: another is running; attaching to it')
        setRunError(ALREADY_RUNNING_NOTICE)
        attachToRunning({ keepNotice: true })
      } else {
        // No transaction spans the classes, so a run that failed part-way (or
        // whose answer was lost in transit) may already have rewritten some.
        setRunError(`${apiErrorMessage(err, 'The replacement could not be carried out')} ${PARTIAL_RUN_WARNING}`)
      }
    } finally {
      controller.abort()
      if (runAbortRef.current === controller) runAbortRef.current = null
      // Succeeded or not, the text the preview described may have changed.
      settleRun()
    }
  }, [
    canReplace,
    preview,
    checked,
    summary,
    applyProgress,
    attachToRunning,
    executeAsync,
    settleRun,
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
    stopping,
    reattached,
    stop,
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
