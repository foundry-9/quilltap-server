'use client'

import type { RestoreSummary } from '@/lib/backup/types'
import type { RestorePreview } from './types'
import { Spinner } from '@/components/ui/Spinner'

interface RestoreProgressProps {
  restoring: boolean
  restoreSummary: RestoreSummary | null
  error: string | null
  preview?: RestorePreview | null
  loadingPreview?: boolean
}

function PreviewCard({
  label,
  value,
}: {
  label: string
  value: number | string
}) {
  return (
    <div className="qt-bg-muted p-4 rounded-lg">
      <p className="qt-heading-2 qt-text">{value}</p>
      <p className="qt-text-xs mt-1">{label}</p>
    </div>
  )
}

function PluginsNotRestoredNotice({ names }: { names?: string[] }) {
  if (!names || names.length === 0) return null
  return (
    <div className="qt-bg-muted p-4 rounded-lg">
      <p className="qt-label qt-text">Plugins left at the door</p>
      <p className="qt-text-xs mt-1">
        This backup carries the following plugins. A restore installs no code, so
        you must reinstall any you wish to keep from the Foundry:
      </p>
      <p className="qt-text-small mt-2 break-words">{names.join(', ')}</p>
    </div>
  )
}

function EmbeddingProfilesNeedingKeyNotice({ names }: { names?: string[] }) {
  if (!names || names.length === 0) return null
  return (
    <div className="qt-bg-muted p-4 rounded-lg">
      <p className="qt-label qt-text">Embedding profiles awaiting their keys</p>
      <p className="qt-text-xs mt-1">
        A backup travels without its API keys, so these embedding profiles arrived
        keyless. Their indexing waits politely in the queue, and resumes the moment
        you enter a key for the provider under API Keys in the Foundry:
      </p>
      <p className="qt-text-small mt-2 break-words">{names.join(', ')}</p>
    </div>
  )
}

function LoadingSpinner() {
  return (
    <Spinner className="w-12 h-12 qt-text-brand" />
  )
}

export function RestoreProgress({
  restoring,
  restoreSummary,
  error,
  preview,
  loadingPreview,
}: RestoreProgressProps) {
  // Preview mode (for displaying what will be restored)
  if (preview && !restoring && !restoreSummary) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <PreviewCard label="Characters" value={preview.characters} />
          <PreviewCard label="Chats" value={preview.chats} />
          <PreviewCard label="Messages" value={preview.messages} />
          <PreviewCard label="Tags" value={preview.tags} />
          <PreviewCard label="Memories" value={preview.memories} />
        </div>
        <PluginsNotRestoredNotice names={preview.npmPluginNames} />
      </div>
    )
  }

  // Loading state
  if (restoring) {
    return (
      <div className="space-y-4">
        <div className="text-center py-8">
          <div className="inline-block">
            <LoadingSpinner />
          </div>
          <p className="mt-4 qt-text-small">Restoring your backup...</p>
        </div>
      </div>
    )
  }

  // Success state with summary
  if (restoreSummary) {
    return (
      <div className="space-y-4">
        <div className="qt-bg-success/20 border qt-border-success/30 rounded-lg p-4">
          <p className="qt-label qt-text-success">
            Backup restored successfully!
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <PreviewCard label="Characters" value={restoreSummary.characters} />
          <PreviewCard label="Chats" value={restoreSummary.chats} />
          <PreviewCard label="Messages" value={restoreSummary.messages} />
          <PreviewCard
            label="Connection Profiles"
            value={restoreSummary.profiles.connection}
          />
          <PreviewCard label="Files" value={restoreSummary.files} />
        </div>

        <EmbeddingProfilesNeedingKeyNotice names={restoreSummary.embeddingProfilesNeedingKey} />

        {/* Warnings */}
        {restoreSummary.warnings && restoreSummary.warnings.length > 0 && (
          <div className="qt-bg-warning/20 border qt-border-warning/30 rounded-lg p-4">
            <p className="qt-label qt-text-warning mb-2">
              Warnings ({restoreSummary.warnings.length}):
            </p>
            <ul className="text-sm qt-text-warning space-y-1 max-h-40 overflow-y-auto">
              {restoreSummary.warnings.map((warning, idx) => (
                <li key={idx} className="flex gap-2">
                  <span className="flex-shrink-0">•</span>
                  <span className="break-words">{warning}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    )
  }

  // Error state
  if (error) {
    return (
      <div className="p-4 qt-bg-destructive/10 border qt-border-destructive rounded-lg">
        <p className="text-sm qt-text-destructive">{error}</p>
      </div>
    )
  }

  // Loading preview
  if (loadingPreview) {
    return (
      <div className="text-center py-8 qt-text-secondary">
        Loading preview...
      </div>
    )
  }

  return null
}
