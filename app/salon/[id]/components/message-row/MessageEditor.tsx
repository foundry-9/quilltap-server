'use client'

import { useId } from 'react'
import { memorySubject, seenSentence } from '@/lib/ui/salon/message-row'
import type { EditImpactState } from '../../hooks/useMessageActions'

interface MessageEditorProps {
  messageId: string
  content: string
  onChange: (content: string) => void
  onSave: (messageId: string) => void
  onCancel: () => void
  /** What the edit disturbs; null when the check has not been asked. */
  impact: EditImpactState | null
  regenerateMemories: boolean
  onRegenerateMemoriesChange: (value: boolean) => void
}

/**
 * The in-place editor for any line of the transcript. When it opens it asks
 * what the edit would disturb, and says so above the text: a model that has
 * already read the old words, and the memories they formed — with the offer
 * (on by default) to retire those memories and draw fresh ones from the edit.
 */
export function MessageEditor({
  messageId,
  content,
  onChange,
  onSave,
  onCancel,
  impact,
  regenerateMemories,
  onRegenerateMemoriesChange,
}: MessageEditorProps) {
  const checkboxId = useId()
  const ready = impact?.messageId === messageId && impact.status === 'ready' ? impact.impact : null
  const memoryCount = ready?.memoryCount ?? 0

  return (
    <div className="qt-chat-message-editor">
      {impact?.messageId === messageId && impact.status === 'loading' && (
        <p className="qt-text-xs qt-text-secondary" role="status">
          Consulting the ledgers to see who has read this line…
        </p>
      )}
      {ready?.seenByLlm && (
        <div className="qt-alert-warning" role="alert">
          {seenSentence(ready)}
        </div>
      )}
      {memoryCount > 0 && (
        <div className="qt-alert-info qt-chat-message-editor-notice">
          <p>
            The Commonplace Book holds {memoryCount} {memoryCount === 1 ? 'memory' : 'memories'} drawn
            from {memorySubject(ready!)}.
          </p>
          {ready!.canRegenerateMemories ? (
            <label htmlFor={checkboxId} className="qt-chat-message-editor-option">
              <input
                id={checkboxId}
                type="checkbox"
                checked={regenerateMemories}
                onChange={(e) => onRegenerateMemoriesChange(e.target.checked)}
              />
              <span>
                Regenerate {memoryCount === 1 ? 'it' : 'them'} on save — retire the old and draw fresh ones from the edited text
              </span>
            </label>
          ) : (
            <p className="qt-text-xs">
              No connection profile is at hand to draw fresh ones, so {memoryCount === 1 ? 'it stays' : 'they stay'} as written.
            </p>
          )}
        </div>
      )}
      <textarea
        value={content}
        onChange={(e) => onChange(e.target.value)}
        className="qt-textarea"
        aria-label="Edit message"
        rows={Math.min(16, Math.max(3, content.split('\n').length + 1))}
      />
      <div className="qt-chat-message-editor-actions">
        <button
          type="button"
          onClick={() => onSave(messageId)}
          disabled={content.trim().length === 0}
          className="qt-button qt-button-primary qt-button-sm"
        >
          Save
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="qt-button qt-button-secondary qt-button-sm"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
