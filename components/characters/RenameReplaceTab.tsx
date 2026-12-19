'use client'

import { useState, useCallback, useId } from 'react'
import { Icon } from '@/components/ui/icon'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import { showAlert } from '@/lib/alert'
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'
import { clientUuid } from '@/lib/utils/client-uuid'

interface ReplacementPair {
  id: string
  oldValue: string
  newValue: string
  caseSensitive: boolean
}

interface ReplacementResult {
  field: string
  location: string
  oldText: string
  newText: string
  context?: string
}

interface RenameSummary {
  characterFields: number
  physicalDescriptions: number
  memories: number
  chatTitles: number
  chatMessages: number
  total: number
}

interface RenamePreviewResponse {
  characterId: string
  characterName: string
  dryRun: boolean
  replacements: ReplacementResult[]
  summary: RenameSummary
  errors?: string[]
}

interface RenameReplacementBody {
  oldValue: string
  newValue: string
  caseSensitive: boolean
}

interface RenameRequestBody {
  dryRun: boolean
  additionalReplacements: RenameReplacementBody[]
  primaryRename?: RenameReplacementBody
}

interface RenameReplaceTabProps {
  characterId: string
  characterName: string
  onRenameComplete?: () => void
}

export function RenameReplaceTab({ characterId, characterName, onRenameComplete }: RenameReplaceTabProps) {
  const id = useId()
  // Primary name replacement
  const [newName, setNewName] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)

  // Additional replacements for nicknames/aliases
  const [additionalReplacements, setAdditionalReplacements] = useState<ReplacementPair[]>([])

  // Preview state
  // The preview is kept with the exact request body it was computed from (#240);
  // it is shown (and executable) only while the inputs still produce that body.
  const [previewState, setPreviewState] = useState<{ key: string; data: RenamePreviewResponse } | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isExecuting, setIsExecuting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const addAdditionalReplacement = useCallback(() => {
    setAdditionalReplacements(prev => [
      ...prev,
      { id: clientUuid(), oldValue: '', newValue: '', caseSensitive: false }
    ])
  }, [])

  const removeAdditionalReplacement = useCallback((id: string) => {
    setAdditionalReplacements(prev => prev.filter(r => r.id !== id))
  }, [])

  const updateAdditionalReplacement = useCallback((id: string, field: keyof ReplacementPair, value: string | boolean) => {
    setAdditionalReplacements(prev =>
      prev.map(r => r.id === id ? { ...r, [field]: value } : r)
    )
  }, [])

  /**
   * The `?action=rename` body for the inputs on screen: the filled-in extra
   * pairs, plus the primary rename only when a new name is given.
   */
  const buildRenameBody = useCallback(
    (dryRun: boolean): RenameRequestBody => ({
      dryRun,
      additionalReplacements: additionalReplacements
        .filter(r => r.oldValue.trim() && r.newValue.trim())
        .map(r => ({
          oldValue: r.oldValue,
          newValue: r.newValue,
          caseSensitive: r.caseSensitive,
        })),
      ...(newName.trim() && {
        primaryRename: {
          oldValue: characterName,
          newValue: newName.trim(),
          caseSensitive,
        },
      }),
    }),
    [additionalReplacements, newName, characterName, caseSensitive],
  )

  const currentKey = JSON.stringify(buildRenameBody(true))
  const preview = previewState && previewState.key === currentKey ? previewState.data : null

  const handlePreview = useCallback(async () => {
    const requestKey = JSON.stringify(buildRenameBody(true))
    setIsLoading(true)
    setError(null)
    setPreviewState(null)

    try {
      const res = await fetch(`/api/v1/characters/${characterId}?action=rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildRenameBody(true)),
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(errorSentence(data) ?? 'Failed to preview changes')
      }

      const data: RenamePreviewResponse = await res.json()
      setPreviewState({ key: requestKey, data })
    } catch (err) {
      const message = getErrorMessage(err, 'An error occurred')
      setError(message)
      console.error('Preview failed', { error: message })
    } finally {
      setIsLoading(false)
    }
  }, [characterId, buildRenameBody])

  const handleExecute = useCallback(async () => {
    if (!preview) return

    const result = await showAlert(
      `Are you sure you want to rename this character and update ${preview.summary.total} occurrences? This action cannot be undone.`,
      ['Execute', 'Cancel']
    )

    if (result !== 'Execute') {
      return
    }

    setIsExecuting(true)
    setError(null)

    try {
      const res = await fetch(`/api/v1/characters/${characterId}?action=rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildRenameBody(false)),
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(errorSentence(data) ?? 'Failed to execute rename')
      }

      const data: RenamePreviewResponse = await res.json()
      if (data.errors && data.errors.length > 0) {
        showErrorToast(`Some replacements could not be made: ${data.errors.join(' ')}`)
      } else {
        showSuccessToast(`Successfully updated ${data.summary.total} occurrences!`)
      }

      // Reset form
      setNewName('')
      setAdditionalReplacements([])
      setPreviewState(null)

      // Notify parent component
      if (onRenameComplete) {
        onRenameComplete()
      }
    } catch (err) {
      const message = getErrorMessage(err, 'An error occurred')
      setError(message)
      showErrorToast(message)
      console.error('Rename execution failed', { error: message })
    } finally {
      setIsExecuting(false)
    }
  }, [characterId, buildRenameBody, preview, onRenameComplete])

  const hasValidInput = newName.trim() || additionalReplacements.some(r => r.oldValue.trim() && r.newValue.trim())

  return (
    <div className="space-y-6">
      {/* Primary Name Change Section */}
      <div className="qt-bg-card border qt-border-default rounded-lg p-4">
        <h3 className="qt-text-section mb-4 qt-text">
          Rename Character
        </h3>
        <p className="text-sm qt-text-muted mb-4">
          Change this character&apos;s name across all associated data including details, physical descriptions, memories, and chat conversations.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
          <div>
            <label htmlFor={`${id}-current-name`} className="block qt-text-label mb-2 qt-text">
              Current Name
            </label>
            <input
              id={`${id}-current-name`}
              type="text"
              value={characterName}
              disabled
              className="qt-input qt-bg-muted"
            />
          </div>
          <div>
            <label htmlFor={`${id}-new-name`} className="block qt-text-label mb-2 qt-text">
              New Name
            </label>
            <input
              id={`${id}-new-name`}
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Enter new name"
              className="qt-input"
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-sm qt-text">
          <input
            type="checkbox"
            checked={caseSensitive}
            onChange={(e) => setCaseSensitive(e.target.checked)}
            className="w-4 h-4 rounded qt-border-default qt-text-brand qt-focus-ring"
          />
          Case sensitive matching
        </label>
      </div>

      {/* Additional Replacements Section */}
      <div className="qt-bg-card border qt-border-default rounded-lg p-4">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="qt-text-section qt-text">
              Additional Replacements
            </h3>
            <p className="text-sm qt-text-muted">
              Replace nicknames, aliases, or other terms associated with this character.
            </p>
          </div>
          <button
            type="button"
            onClick={addAdditionalReplacement}
            className="px-3 py-1.5 text-sm qt-button-primary flex items-center gap-1"
          >
            <Icon name="plus" className="w-4 h-4" />
            Add
          </button>
        </div>

        {additionalReplacements.length === 0 ? (
          <p className="text-sm qt-text-secondary italic py-4 text-center">
            No additional replacements. Click &quot;Add&quot; to add nicknames or aliases to replace.
          </p>
        ) : (
          <div className="space-y-3">
            {additionalReplacements.map((replacement, index) => (
              <div
                key={replacement.id}
                className="flex items-start gap-3 p-3 qt-bg-muted rounded-lg"
              >
                <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor={`${id}-find-${replacement.id}`} className="block qt-text-label-xs mb-1 qt-text-muted">
                      Find
                    </label>
                    <input
                      id={`${id}-find-${replacement.id}`}
                      type="text"
                      value={replacement.oldValue}
                      onChange={(e) => updateAdditionalReplacement(replacement.id, 'oldValue', e.target.value)}
                      placeholder="e.g., Snips"
                      className="w-full px-2 py-1.5 text-sm border qt-border-default qt-bg-card qt-text rounded focus:outline-none focus:ring-1 qt-focus-ring"
                    />
                  </div>
                  <div>
                    <label htmlFor={`${id}-replace-${replacement.id}`} className="block qt-text-label-xs mb-1 qt-text-muted">
                      Replace with
                    </label>
                    <input
                      id={`${id}-replace-${replacement.id}`}
                      type="text"
                      value={replacement.newValue}
                      onChange={(e) => updateAdditionalReplacement(replacement.id, 'newValue', e.target.value)}
                      placeholder="e.g., Ace"
                      className="w-full px-2 py-1.5 text-sm border qt-border-default qt-bg-card qt-text rounded focus:outline-none focus:ring-1 qt-focus-ring"
                    />
                  </div>
                </div>
                <div className="flex flex-col items-center gap-2 pt-5">
                  <label className="flex items-center gap-1 text-xs qt-text-muted" title="Case sensitive">
                    <input
                      type="checkbox"
                      checked={replacement.caseSensitive}
                      onChange={(e) => updateAdditionalReplacement(replacement.id, 'caseSensitive', e.target.checked)}
                      className="w-3 h-3 rounded qt-border-default qt-text-brand"
                    />
                    Aa
                  </label>
                  <button
                    type="button"
                    onClick={() => removeAdditionalReplacement(replacement.id)}
                    className="p-1 qt-text-destructive hover:qt-text-destructive/80"
                    title="Remove"
                  >
                    <Icon name="close" className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Error Display */}
      {error && (
        <div className="qt-alert-error px-4 py-3 rounded-lg border">
          {error}
        </div>
      )}

      {/* Preview Button */}
      <div className="flex gap-3">
        <button
          type="button"
          onClick={handlePreview}
          disabled={!hasValidInput || isLoading || isExecuting}
          className="flex-1 px-4 py-2.5 qt-bg-muted qt-text rounded-lg hover:qt-bg-muted disabled:opacity-50 disabled:cursor-not-allowed font-medium"
        >
          {isLoading ? 'Loading Preview...' : 'Preview Changes'}
        </button>
      </div>

      {/* Preview Results */}
      {preview && (
        <div className="qt-bg-card border qt-border-default rounded-lg p-4">
          <h3 className="qt-text-section mb-4 qt-text">
            Preview Results
          </h3>

          {/* Summary */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 mb-4">
            <div className="qt-bg-muted rounded p-3 text-center">
              <div className="qt-heading-2 qt-text-info">{preview.summary.characterFields}</div>
              <div className="text-xs qt-text-muted">Character Fields</div>
            </div>
            <div className="qt-bg-muted rounded p-3 text-center">
              <div className="qt-heading-2 qt-text-brand">{preview.summary.physicalDescriptions}</div>
              <div className="text-xs qt-text-muted">Descriptions</div>
            </div>
            <div className="qt-bg-muted rounded p-3 text-center">
              <div className="qt-heading-2 qt-text-success">{preview.summary.memories}</div>
              <div className="text-xs qt-text-muted">Memories</div>
            </div>
            <div className="qt-bg-muted rounded p-3 text-center">
              <div className="qt-heading-2 qt-text-warning">{preview.summary.chatTitles}</div>
              <div className="text-xs qt-text-muted">Chat Titles</div>
            </div>
            <div className="qt-bg-muted rounded p-3 text-center">
              <div className="qt-heading-2 qt-text-destructive">{preview.summary.chatMessages}</div>
              <div className="text-xs qt-text-muted">Messages</div>
            </div>
            <div className="qt-bg-info/10 rounded p-3 text-center border qt-border-info">
              <div className="qt-heading-2 qt-text-info">{preview.summary.total}</div>
              <div className="text-xs qt-text-info font-medium">Total</div>
            </div>
          </div>

          {/* Detailed Replacements */}
          {preview.replacements.length > 0 ? (
            <div className="mb-4">
              <h4 className="qt-text-label mb-2 qt-text">
                Replacements ({preview.replacements.length})
              </h4>
              <div className="max-h-80 overflow-y-auto border qt-border-default rounded-lg">
                <table className="w-full text-sm">
                  <thead className="qt-bg-muted sticky top-0">
                    <tr>
                      <th className="text-left px-3 py-2 qt-text-muted">Location</th>
                      <th className="text-left px-3 py-2 qt-text-muted">Field</th>
                      <th className="text-left px-3 py-2 qt-text-muted">Change</th>
                      <th className="text-left px-3 py-2 qt-text-muted">Context</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y qt-divide-default">
                    {preview.replacements.slice(0, 100).map((r, i) => (
                      <tr key={i} className="hover:qt-bg-muted">
                        <td className="px-3 py-2 qt-text">{r.location}</td>
                        <td className="px-3 py-2 qt-text-secondary font-mono text-xs">{r.field}</td>
                        <td className="px-3 py-2">
                          <span className="qt-text-destructive line-through">{r.oldText}</span>
                          <span className="mx-1 qt-text-secondary">→</span>
                          <span className="qt-text-success">{r.newText}</span>
                        </td>
                        <td className="px-3 py-2 qt-text-secondary text-xs max-w-xs truncate" title={r.context}>
                          {r.context}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {preview.replacements.length > 100 && (
                  <div className="px-3 py-2 qt-bg-muted text-sm qt-text-muted text-center">
                    ...and {preview.replacements.length - 100} more
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="text-center py-8 qt-text-secondary">
              No occurrences found for the specified replacements.
            </div>
          )}

          {/* Execute Button */}
          {preview.summary.total > 0 && (
            <button
              type="button"
              onClick={handleExecute}
              disabled={isExecuting || isLoading}
              className="w-full px-4 py-3 qt-button-primary rounded-lg disabled:opacity-50 disabled:cursor-not-allowed font-medium"
            >
              {isExecuting ? 'Executing...' : `Execute ${preview.summary.total} Replacements`}
            </button>
          )}
        </div>
      )}

      {/* Info Box */}
      <div className="qt-alert-info border rounded-lg p-4">
        <h4 className="qt-text-label mb-2">
          How this works
        </h4>
        <ul className="text-sm space-y-1 list-disc list-inside">
          <li>Enter a new name to rename the character across all associated data</li>
          <li>Add additional replacements for nicknames or aliases (e.g., &quot;Snips&quot; → &quot;Ace&quot;)</li>
          <li>Click &quot;Preview Changes&quot; to see what will be affected before making changes</li>
          <li>All replacements are made within: character details, physical descriptions, memories, and chat conversations</li>
          <li>Only data directly associated with this character will be modified</li>
        </ul>
      </div>
    </div>
  )
}
