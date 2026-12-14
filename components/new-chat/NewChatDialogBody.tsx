'use client'

/**
 * The New Chat dialog's body — the continuation's project picker, the cast
 * picker (with the mode card) and the form. Everything it shows comes from
 * {@link useNewChatForm}; whether the chat can start is the hook's `blocker`.
 *
 * @module components/new-chat/NewChatDialogBody
 */

import { NewChatForm } from './NewChatForm'
import { CharacterPickerPanel } from './CharacterPickerPanel'
import { useNewChatForm } from './NewChatFormContext'

interface NewChatDialogBodyProps {
  /** Show the cast picker (the modal can collapse it). */
  pickerExpanded: boolean
  /** Opens a folded picker (the form's **Change** beside who the operator chats as). */
  onExpandPicker?: () => void
  /** Focus the picker's search box on mount. */
  autoFocusSearch?: boolean
}

export function NewChatDialogBody({ pickerExpanded, onExpandPicker, autoFocusSearch }: NewChatDialogBodyProps) {
  const { continuationFromChatId, selectedProjectId, setSelectedProjectId, availableProjects, creating } =
    useNewChatForm()

  return (
    <div className="space-y-6">
      {continuationFromChatId && (
        <div className="rounded-xl border qt-border-default qt-bg-card p-4 space-y-2">
          <label htmlFor="continuation-project-select" className="qt-text-small font-medium">
            Project
          </label>
          <select
            id="continuation-project-select"
            value={selectedProjectId ?? ''}
            onChange={(e) => setSelectedProjectId(e.target.value || null)}
            disabled={creating}
            className="qt-select w-full"
          >
            <option value="">— No project —</option>
            {availableProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <p className="qt-text-xs qt-text-muted">
            The new chat will be filed under this project. The original chat is unchanged.
          </p>
        </div>
      )}

      {pickerExpanded && <CharacterPickerPanel autoFocusSearch={autoFocusSearch} />}

      <NewChatForm
        showSingleCharacterControls={!pickerExpanded}
        onExpandPicker={pickerExpanded ? undefined : onExpandPicker}
      />
    </div>
  )
}
