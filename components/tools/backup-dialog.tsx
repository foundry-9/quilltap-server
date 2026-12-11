'use client'

import { useState } from 'react'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import { getErrorMessage } from '@/lib/error-utils'
import { triggerUrlDownload } from '@/lib/download-utils'
import { WizardModal } from '@/components/ui/WizardModal'
import { Spinner } from '@/components/ui/Spinner'
import { errorSentence } from '@/lib/api/contract/errors'

interface BackupDialogProps {
  isOpen: boolean
  onClose: () => void
}

export function BackupDialog({ isOpen, onClose }: BackupDialogProps) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Full fidelity is the default: a backup restores the same instance, so its
  // search indexes are still valid on arrival and rebuilding them costs real
  // time and money exactly when the user is recovering from something.
  const [compact, setCompact] = useState(false)

  const handleClose = () => {
    setError(null)
    onClose()
  }

  if (!isOpen) return null

  const handleCreateBackup = async () => {
    setError(null)
    setLoading(true)

    try {
      const response = await fetch('/api/v1/system/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ compact }),
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(errorSentence(data) ?? 'Failed to create backup')
      }

      if (data.backupId) {
        const downloadUrl = `/api/v1/system/backup/${data.backupId}`
        const filename = data.filename || `quilltap-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`
        await triggerUrlDownload(downloadUrl, filename)

        showSuccessToast('Backup downloaded successfully')
      }

      // Close dialog
      onClose()
    } catch (err) {
      const errorMessage = getErrorMessage(err, 'Failed to create backup')
      setError(errorMessage)
      console.error('Backup creation failed', {
        error: errorMessage,
        errorType: err instanceof Error ? err.name : typeof err,
      })
      showErrorToast(errorMessage)
    } finally {
      setLoading(false)
    }
  }

  return (
    <WizardModal
      onClose={handleClose}
      title="Create Backup"
      description="Create a complete backup of your Quilltap data"
      busy={loading}
      maxWidth="md"
      primary={{
        onClick: handleCreateBackup,
        disabled: loading,
        label: (
          <>
            {loading && (
              <Spinner className="w-4 h-4" />
            )}
            {loading ? 'Creating Backup...' : 'Download Backup'}
          </>
        ),
      }}
    >
      <div className="space-y-4">
        <div className="p-4 qt-bg-muted/50 rounded-lg">
          <p className="text-sm qt-text-primary mb-2">
            Your backup will include:
          </p>
          <ul className="qt-text-small space-y-1 list-disc list-inside">
            <li>All characters, chats, and messages</li>
            <li>Memories and relationships</li>
            <li>All uploaded files and images</li>
            <li>Connection, image, and embedding profiles</li>
            <li>Templates, projects, and character groups</li>
            <li>Plugin configurations and npm plugins</li>
          </ul>
        </div>

        <label className="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={compact}
            onChange={(e) => setCompact(e.target.checked)}
            disabled={loading}
            className="w-4 h-4 mt-0.5"
          />
          <span>
            <span className="text-sm qt-text-primary">Compact backup</span>
            <span className="block qt-text-small qt-text-secondary">
              A considerably slimmer archive — the search indexes are left behind and
              rebuilt after restoring. Everything you have written travels either way.
            </span>
          </span>
        </label>

        {/* Error Display */}
        {error && (
          <div className="p-3 qt-bg-destructive/10 border qt-border-destructive rounded-lg">
            <p className="text-sm qt-text-destructive">{error}</p>
          </div>
        )}
      </div>
    </WizardModal>
  )
}
