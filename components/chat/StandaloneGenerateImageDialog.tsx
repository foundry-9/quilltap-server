'use client'

/**
 * The Salon's Generate Image dialog: the shared `ImageGenerator` in a
 * `BaseModal`, with the chat (#593). It stays open while the user generates
 * as often as they like; every attempt stays in its log, and the pictures
 * ticked are kept with one button — filed for the chat, entered in the
 * transcript and attached to the next message (`onImagesKept`). Pictures not
 * ticked are left where the home page generator's pictures go, unfiled.
 * Closing keeps nothing for the chat.
 */

import { BaseModal } from '@/components/ui/BaseModal'
import { Icon } from '@/components/ui/icon'
import type { KeptPictureGroup } from '@/components/images/generate-image'
import { ImageGenerator, type GeneratorParticipant } from '@/components/images/generator/ImageGenerator'
import { useGenerationSession } from '@/components/images/generator/use-generation-session'

interface StandaloneGenerateImageDialogProps {
  isOpen: boolean
  onClose: () => void
  chatId: string
  participants: GeneratorParticipant[]
  /** Seats the user is impersonating: one may be the user's seat for `{{me}}`. */
  impersonatingParticipantIds?: readonly string[] | null
  /** The ticked pictures, by the attempt they came from; the dialog closes after. */
  onImagesKept?: (groups: KeptPictureGroup[]) => void
}

/** The body, mounted only while the dialog is open: a fresh session each time. */
function GenerateImageSession({
  onClose,
  chatId,
  participants,
  impersonatingParticipantIds,
  onImagesKept,
}: Omit<StandaloneGenerateImageDialogProps, 'isOpen'>) {
  const session = useGenerationSession()
  const chosenCount = session.selected.size

  const keepChosen = () => {
    const groups = session.chosenGroups()
    if (groups.length === 0) return
    onImagesKept?.(groups)
    session.clearSelection()
    onClose()
  }

  const footer = (
    <>
      <span className="qt-text-small qt-text-secondary" aria-live="polite">
        {chosenCount === 0
          ? 'Tick the pictures worth keeping.'
          : `${chosenCount} picture${chosenCount === 1 ? '' : 's'} chosen`}
      </span>
      <div className="flex gap-3">
        <button type="button" onClick={onClose} className="qt-button qt-button-secondary">
          Close
        </button>
        <button
          type="button"
          onClick={keepChosen}
          disabled={chosenCount === 0}
          className="qt-button qt-button-primary"
        >
          <Icon name="paperclip" className="w-4 h-4" />
          Attach Chosen
        </button>
      </div>
    </>
  )

  return (
    <BaseModal
      isOpen
      onClose={onClose}
      title="Generate Image"
      maxWidth="4xl"
      closeOnClickOutside={false}
      // Nothing here is lost by closing: every picture is stored as it is
      // made, and an attempt still running finishes and is stored too. A
      // stray backdrop click is already ignored (closeOnClickOutside).
      dirty={false}
      footerClassName="qt-dialog-footer-default flex items-center justify-between"
      headerActions={
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="qt-button qt-button-ghost p-2"
        >
          <Icon name="close" className="w-6 h-6" />
        </button>
      }
      footer={footer}
    >
      <ImageGenerator
        session={session}
        chat={{ chatId, participants, impersonatingParticipantIds }}
      />
    </BaseModal>
  )
}

export default function StandaloneGenerateImageDialog({ isOpen, ...rest }: StandaloneGenerateImageDialogProps) {
  if (!isOpen) return null
  return <GenerateImageSession {...rest} />
}
