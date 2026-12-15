'use client'

/**
 * The New Chat dialog, as the workspace shows it. Mounted only by
 * `NewChatProvider` — `open(opts)` is the one way it appears — and closed by
 * the provider, which returns the operator wherever they opened it from.
 *
 * @module components/new-chat/NewChatModal
 */

import { useState } from 'react'
import { BaseModal, ModalTitle } from '@/components/ui/BaseModal'
import { NewChatFormProvider, useNewChatForm } from './NewChatFormContext'
import { NewChatDialogBody } from './NewChatDialogBody'
import type { TimestampConfig } from '@/lib/schemas/types'
import type { ConciergeState } from '@/lib/concierge/chat-override'

interface NewChatModalProps {
  onClose: () => void
  characterId?: string
  characterName?: string
  projectId?: string
  /**
   * "Change of venue" continuation: the new chat is created as a continuation
   * of `continuationFromChatId` (the server replays that chat's tail into it).
   */
  continuationFromChatId?: string
  /** LLM characters to pre-select (continuation mode). */
  initialSelectedCharacterIds?: string[]
  /** Characters the operator played in the source chat, ticked (continuation mode). */
  initialUserCharacterIds?: string[]
  /** The source chat's choices, carried over as the operator's own (continuation mode). */
  initialImageProfileId?: string | null
  initialAvatarGenerationEnabled?: boolean
  initialTimestampConfig?: TimestampConfig | null
  initialConciergeState?: ConciergeState | null
  /** Open in autonomous-room creation mode (≥2 LLM cast, no user character). */
  autonomous?: boolean
}

export function NewChatModal({
  onClose,
  characterId,
  characterName,
  projectId,
  continuationFromChatId,
  initialSelectedCharacterIds,
  initialUserCharacterIds,
  initialImageProfileId,
  initialAvatarGenerationEnabled,
  initialTimestampConfig,
  initialConciergeState,
  autonomous,
}: NewChatModalProps) {
  const isContinuation = Boolean(continuationFromChatId)
  return (
    <NewChatFormProvider
      options={{
        initialCharacterId: isContinuation ? undefined : characterId || undefined,
        projectId,
        continuationFromChatId,
        initialSelectedCharacterIds,
        initialUserCharacterIds,
        initialImageProfileId,
        initialAvatarGenerationEnabled,
        initialTimestampConfig,
        initialConciergeState,
        initialAutonomous: autonomous,
      }}
    >
      <NewChatModalFrame
        onClose={onClose}
        characterName={characterName ?? ''}
        // Default the picker open in continuation mode (so the carried-over
        // cast is visible), in autonomous mode (which needs ≥2 characters),
        // and with no seed character (the operator must pick one). A seeded
        // single-character start keeps it folded only while the default seat
        // rule found someone for the operator to play (see the frame).
        initialPickerExpanded={isContinuation || !characterId || Boolean(autonomous)}
      />
    </NewChatFormProvider>
  )
}

function NewChatModalFrame({
  onClose,
  characterName,
  initialPickerExpanded,
}: {
  onClose: () => void
  characterName: string
  initialPickerExpanded: boolean
}) {
  const {
    loading,
    creating,
    selectedCharacters,
    state,
    handleCreateChat,
    continuationFromChatId,
    hasTypedWork,
    blocker,
    castSeeded,
  } = useNewChatForm()
  const isContinuation = Boolean(continuationFromChatId)
  const isAutonomous = state.autonomous.enabled
  const [pickerExpanded, setPickerExpanded] = useState(initialPickerExpanded)
  // A folded picker opens (and stays open) once the seed is known to have left
  // the operator nobody to play: the choice is theirs to make in the picker.
  const hasPlayedSeat = selectedCharacters.some((sc) => sc.controlledBy === 'user')
  if (!pickerExpanded && castSeeded && !isAutonomous && !hasPlayedSeat) {
    setPickerExpanded(true)
  }

  const handleStart = async () => {
    // The chat exists once this returns; the Salon runs its opening, so the
    // dialog closes at once.
    const result = await handleCreateChat()
    if (result) onClose()
  }

  const widthClass = pickerExpanded ? 'md:max-w-5xl' : 'md:max-w-3xl'

  // The shell portals to the document root, so the dialog hovers over the
  // WHOLE workspace rather than being trapped in one split pane's stacking
  // context. The portal preserves React context (form, navigation, theming).
  // The card draws its own header; the form does not close on a stray
  // backdrop click, and Escape asks before it throws typed notes away (#619).
  return (
    <BaseModal
      isOpen
      onClose={onClose}
      headerless
      maxWidth="md"
      busy={creating}
      dirty={hasTypedWork}
      closeOnClickOutside={false}
      overlayClassName="new-chat-modal"
      className={`${widthClass} rounded-2xl border qt-border-default qt-bg-card p-6 qt-shadow-lg`}
      bodyClassName="flex flex-col flex-1 min-h-0"
    >
      <div className="mb-4 flex items-start justify-between gap-4 flex-shrink-0">
        <ModalTitle className="qt-dialog-title">
          {isAutonomous
            ? 'New Autonomous Room'
            : isContinuation
              ? 'Continue Conversation Elsewhere'
              : selectedCharacters.length > 1
                ? `Start Chat (${selectedCharacters.length} characters)`
                : characterName
                  ? `Start Chat with ${characterName}`
                  : 'Start Chat'}
        </ModalTitle>
        <button
          type="button"
          onClick={() => setPickerExpanded((v) => !v)}
          className="qt-action flex-shrink-0"
          disabled={creating}
        >
          {pickerExpanded ? '− Hide character picker' : '+ Add another character'}
        </button>
      </div>

      {loading ? (
        <div className="qt-loading-state">
          <p className="qt-text-secondary">Loading...</p>
        </div>
      ) : (
        <div className="overflow-y-auto flex-1 pr-2 -mr-2">
          <NewChatDialogBody pickerExpanded={pickerExpanded} onExpandPicker={() => setPickerExpanded(true)} />
        </div>
      )}

      <div className="mt-6 flex flex-wrap items-center justify-end gap-3 flex-shrink-0">
        {!loading && blocker && (
          <p id="new-chat-blocker" role="status" className="qt-text-small qt-text-muted mr-auto" data-testid="new-chat-blocker">
            {blocker}
          </p>
        )}
        <button type="button" onClick={onClose} className="qt-button qt-button-secondary">
          Cancel
        </button>
        <button
          type="button"
          onClick={handleStart}
          disabled={creating || Boolean(blocker)}
          aria-describedby={blocker ? 'new-chat-blocker' : undefined}
          className="qt-button-success"
        >
          {creating
            ? (isContinuation ? 'Continuing...' : 'Creating...')
            : (isAutonomous ? 'Create Autonomous Room' : isContinuation ? 'Continue' : 'Start Chat')}
        </button>
      </div>
    </BaseModal>
  )
}
