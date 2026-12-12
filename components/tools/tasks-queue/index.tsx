'use client'

import { useState } from 'react'
import { TaskFilters } from './TaskFilters'
import { TaskItem } from './TaskItem'
import { TaskDetails } from './TaskDetails'
import { useTasksQueue } from './hooks/useTasksQueue'
import { formatRelativeDate } from '@/lib/format-time'
import { useNow } from '@/hooks/useNow'
import { useCommittedRange } from '@/hooks/useCommittedRange'
import { Icon } from '@/components/ui/icon'
import { formatTokenCount } from '@/lib/utils/format-tokens'
import { Spinner } from '@/components/ui/Spinner'
import { TaskKindFilter, kindFilterFrom, type KindFilter } from './TaskKindFilter'
import { activityKindForJobType } from '@/lib/background-jobs/activity-kinds'

const DEFAULT_CONCURRENCY = 4
const MIN_CONCURRENCY = 1
const MAX_CONCURRENCY = 32

export interface TasksQueueCardProps {
  /**
   * An activity kind the list opens filtered to (a settings deep link's
   * `&kind=`, from a toolbar chip or a "queued" toast). Anything that is not a
   * kind opens the list unfiltered.
   */
  focusKind?: string | null
}

export function TasksQueueCard({ focusKind = null }: TasksQueueCardProps = {}) {
  // The filter follows the link that opened the card: a new `focusKind` resets
  // it (adjusted during render, not in an effect); the select changes it after.
  const [seenFocusKind, setSeenFocusKind] = useState(focusKind)
  const [kindFilter, setKindFilter] = useState<KindFilter>(() => kindFilterFrom(focusKind))
  if (focusKind !== seenFocusKind) {
    setSeenFocusKind(focusKind)
    setKindFilter(kindFilterFrom(focusKind))
  }

  const {
    data,
    loading,
    error,
    autoRefresh,
    setAutoRefresh,
    controlLoading,
    selectedJob,
    jobActionLoading,
    showJobDialog,
    setShowJobDialog,
    fetchQueueStatus,
    controlQueue,
    saveConcurrency,
    viewJob,
    pauseJob,
    resumeJob,
    deleteJob,
  } = useTasksQueue()

  // The concurrency slider shows its value live and saves on release —
  // pointer, touch, pen or keyboard (#259).
  const persistedConcurrency = data?.maxConcurrentJobs ?? DEFAULT_CONCURRENCY
  const concurrencyRange = useCommittedRange({
    persisted: persistedConcurrency,
    normalize: (v) => Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.round(v))),
    commit: saveConcurrency,
  })
  const displayConcurrency = concurrencyRange.value

  // One shared minute tick drives every relative timestamp in the card,
  // including the ones TaskDetails renders through this same callback.
  const nowMs = useNow(60_000)
  const formatDate = (dateString: string | null | undefined) =>
    formatRelativeDate(dateString, nowMs)

  // A job type no chip counts (`JOB_TYPE_ACTIVITY` null) shows only under All.
  const shownJobs = data
    ? kindFilter === 'all'
      ? data.jobs
      : data.jobs.filter((job) => activityKindForJobType(job.type) === kindFilter)
    : []

  return (
    <div className="qt-card p-6">
      {/* Header */}
      <div className="flex items-start gap-4 mb-6">
        <div className="flex-1">
          <h2 className="qt-heading-2 qt-text mb-1">Tasks Queue</h2>
          <p className="qt-text-small">
            Background job queue for memory extraction and other LLM tasks
          </p>
        </div>
        <div className="flex-shrink-0 qt-text-brand">
          <Icon name="layers" className="w-8 h-8" />
        </div>
      </div>

      {/* Simultaneous Labours — global background-job concurrency cap */}
      <div className="qt-card p-4 mb-6">
        <label htmlFor="maxConcurrentJobs" className="qt-body qt-text font-medium">
          Simultaneous Labours — {displayConcurrency}
        </label>
        <input
          id="maxConcurrentJobs"
          type="range"
          min={MIN_CONCURRENCY}
          max={MAX_CONCURRENCY}
          step={1}
          {...concurrencyRange.inputProps}
          className="qt-range w-full mt-2"
        />
        <p className="qt-text-small qt-text-muted mt-1">
          How many background errands the engine may undertake at once. Four suits most
          households; a stouter machine may shoulder up to two-and-thirty. Mind that an errand
          once begun is never turned out for a grander one: the next free hand goes to the
          highest station waiting.
        </p>
      </div>

      {/* Error Message */}
      {error && (
        <div className="qt-bg-destructive/10 border qt-border-destructive qt-text-destructive px-4 py-3 rounded mb-4">
          {error}
        </div>
      )}

      {/* Filters and Controls */}
      <TaskFilters
        data={data}
        loading={loading}
        controlLoading={controlLoading}
        autoRefresh={autoRefresh}
        onRefresh={fetchQueueStatus}
        onStart={() => controlQueue('start')}
        onStop={() => controlQueue('stop')}
        onAutoRefreshChange={setAutoRefresh}
      />

      {/* Stats Summary */}
      {data && (
        <div className="grid grid-cols-3 gap-4 mb-6">
          <div className="qt-card p-3 text-center">
            <div className="qt-heading-2 qt-text">
              {data.stats.activeTotal}
            </div>
            <div className="qt-text-xs">Active Jobs</div>
          </div>
          <div className="qt-card p-3 text-center">
            <div className="qt-heading-2 qt-text">
              ~{formatTokenCount(data.totalEstimatedTokens)}
            </div>
            <div className="qt-text-xs">Est. Tokens</div>
          </div>
          <div className="qt-card p-3 text-center">
            <div className="qt-heading-2 qt-text-success">
              {data.stats.completed}
            </div>
            <div className="qt-text-xs">Completed</div>
          </div>
        </div>
      )}

      {/* Detailed Stats Row */}
      {data && (
        <div className="flex flex-wrap gap-4 qt-text-small mb-4">
          <span>
            <span className="qt-text-info font-medium">
              {data.stats.processing}
            </span>{' '}
            processing
          </span>
          <span>
            <span className="qt-text-warning font-medium">
              {data.stats.pending}
            </span>{' '}
            pending
          </span>
          <span>
            <span className="qt-text-destructive font-medium">
              {data.stats.failed}
            </span>{' '}
            failed
          </span>
          {data.stats.paused > 0 && (
            <span>
              <span className="qt-text-warning font-medium">
                {data.stats.paused}
              </span>{' '}
              paused
            </span>
          )}
          {data.stats.dead > 0 && (
            <span>
              <span className="qt-text-secondary font-medium">{data.stats.dead}</span> dead
            </span>
          )}
        </div>
      )}

      {/* Jobs List */}
      <div>
        <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
          <h3 className="qt-heading-4 qt-text">Queue Items</h3>
          <TaskKindFilter value={kindFilter} onChange={setKindFilter} />
        </div>

        {loading && !data ? (
          <div className="text-center py-6 qt-text-secondary">
            <Spinner className="h-6 w-6 mx-auto mb-2" />
            Loading queue...
          </div>
        ) : !data || data.jobs.length === 0 ? (
          <div className="qt-card p-6 text-center">
            <svg
              className="w-12 h-12 mx-auto mb-3 qt-text-secondary/50"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"
              />
            </svg>
            <p className="qt-text-secondary">Queue is empty. All tasks completed!</p>
          </div>
        ) : shownJobs.length === 0 ? (
          <div className="qt-card p-6 text-center">
            <p className="qt-text-secondary">
              Nothing of that kind waits in the queue. Choose All to see the other {data.jobs.length}{' '}
              {data.jobs.length === 1 ? 'task' : 'tasks'}.
            </p>
          </div>
        ) : (
          <div className="space-y-2 max-h-[300px] overflow-y-auto">
            {shownJobs.map((job) => (
              <TaskItem
                key={job.id}
                job={job}
                jobActionLoading={jobActionLoading}
                onView={viewJob}
                onPause={pauseJob}
                onResume={resumeJob}
                onDelete={deleteJob}
              />
            ))}
          </div>
        )}
      </div>

      {/* Job Detail Dialog */}
      {showJobDialog && selectedJob && (
        <TaskDetails
          job={selectedJob}
          isOpen={showJobDialog}
          jobActionLoading={jobActionLoading}
          onClose={() => setShowJobDialog(false)}
          onDelete={() => {
            deleteJob(selectedJob.id)
          }}
          formatDate={formatDate}
        />
      )}
    </div>
  )
}
