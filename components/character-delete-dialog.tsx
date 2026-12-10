'use client'

import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { BaseModal, ModalTitle } from '@/components/ui/BaseModal'
import { DestructiveActions } from '@/components/ui/DestructiveActions'

interface ExclusiveChat {
  id: string
  title: string
  messageCount: number
  lastMessageAt: string | null
}

interface CascadePreview {
  characterId: string
  characterName: string
  exclusiveChats: ExclusiveChat[]
  exclusiveCharacterImageCount: number
  exclusiveChatImageCount: number
  totalExclusiveImageCount: number
  memoryCount: number
}

function counted(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

/**
 * The red button names everything the click takes: "Delete character",
 * "Delete character and 3 chats", "Delete character and 12 images",
 * "Delete character, 3 chats and 12 images". Memories always go with the
 * character; the body says so, the button does not.
 */
export function characterDeleteLabel(chats: number, images: number): string {
  const extras = [
    chats > 0 ? counted(chats, 'chat') : null,
    images > 0 ? counted(images, 'image') : null,
  ].filter((part): part is string => part !== null)
  if (extras.length === 0) return 'Delete character'
  if (extras.length === 1) return `Delete character and ${extras[0]}`
  return `Delete character, ${extras[0]} and ${extras[1]}`
}

interface CharacterDeleteDialogProps {
  characterId: string
  characterName: string
  onClose: () => void
  /**
   * Runs the delete. Return its promise: the dialog holds both buttons
   * disabled until it settles, so a second click cannot send a second
   * DELETE (#271).
   */
  onConfirm: (options: { cascadeChats: boolean; cascadeImages: boolean }) => void | Promise<void>
}

export function CharacterDeleteDialog({
  characterId,
  characterName,
  onClose,
  onConfirm,
}: CharacterDeleteDialogProps) {
  // Both cascades start unticked: with no undo, taking more than the
  // character must be the user's own act (S13.P3).
  const [deleteChats, setDeleteChats] = useState(false)
  const [deleteImages, setDeleteImages] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // The ref answers a second click that lands before the re-render disables
  // the button; the state drives the markup.
  const deletingRef = useRef(false)

  // Read fresh on every opening (no cache kept, no retry): it is the account
  // of what this delete would take, so it must be current.
  const previewQuery = useQuery({
    queryKey: queryKeys.characters.cascadePreview(characterId),
    queryFn: ({ signal }) =>
      apiFetch<CascadePreview>(`/api/v1/characters/${characterId}?action=cascade-preview`, { signal }),
    gcTime: 0,
    retry: false,
  })
  const loading = previewQuery.isPending
  const preview = previewQuery.data ?? null
  const error = previewQuery.error ? 'Failed to load preview' : null

  const hasExclusiveData = preview &&
    (preview.exclusiveChats.length > 0 || preview.totalExclusiveImageCount > 0 || preview.memoryCount > 0)

  // Cascade only what the preview showed and offered a choice over (#241).
  // When the preview failed, or showed nothing of a kind, the character goes
  // alone and its chats and images stay.
  const cascadeChats = !!preview && preview.exclusiveChats.length > 0 && deleteChats
  const cascadeImages = !!preview && preview.totalExclusiveImageCount > 0 && deleteImages
  const confirmLabel = characterDeleteLabel(
    cascadeChats ? preview!.exclusiveChats.length : 0,
    cascadeImages ? preview!.totalExclusiveImageCount : 0,
  )

  const handleConfirm = async () => {
    if (deletingRef.current) return
    deletingRef.current = true
    setDeleting(true)
    try {
      await onConfirm({ cascadeChats, cascadeImages })
    } finally {
      // On success the caller has usually unmounted the dialog; on failure
      // it stays open and the buttons come back.
      deletingRef.current = false
      setDeleting(false)
    }
  }

  return (
    <BaseModal
      isOpen
      onClose={onClose}
      busy={deleting}
      role="alertdialog"
      headerless
      className="p-6"
      bodyClassName="overflow-y-auto"
    >
      <ModalTitle className="qt-dialog-title text-xl mb-4">
        Delete Character
      </ModalTitle>

      {loading ? (
        <div className="py-8 text-center qt-text-small">
          Loading...
        </div>
      ) : error ? (
        <>
          <div className="py-4 qt-text-destructive">
            {error}
          </div>
          <p className="qt-text-small mb-4">
            Deleting <strong className="qt-text">{characterName}</strong> now removes the character only; its chats and images are kept.
          </p>
        </>
      ) : (
        <>
          <p className="qt-text-small mb-4">
            <strong className="qt-text">{characterName}</strong> is to be shown the door for good, with every memory they hold, and no butler in the land can fetch them back.
          </p>

          {hasExclusiveData && (
            <div className="qt-alert-warning mb-4">
              <p className="font-medium mb-3">
                This character has associated data:
              </p>

              {preview!.exclusiveChats.length > 0 && (
                <div className="mb-3">
                  <p className="text-sm mb-2">
                    <strong>{preview!.exclusiveChats.length}</strong> exclusive chat{preview!.exclusiveChats.length !== 1 ? 's' : ''} (only with this character):
                  </p>
                  <ul className="text-sm opacity-80 ml-4 list-disc max-h-32 overflow-y-auto">
                    {preview!.exclusiveChats.map(chat => (
                      <li key={chat.id}>
                        {chat.title} ({chat.messageCount} message{chat.messageCount !== 1 ? 's' : ''})
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {preview!.totalExclusiveImageCount > 0 && (
                <p className="text-sm">
                  <strong>{preview!.totalExclusiveImageCount}</strong> exclusive image{preview!.totalExclusiveImageCount !== 1 ? 's' : ''} (not used elsewhere)
                </p>
              )}

              {preview!.memoryCount > 0 && (
                <p className="text-sm">
                  <strong>{preview!.memoryCount}</strong> memor{preview!.memoryCount !== 1 ? 'ies' : 'y'} (will always be deleted)
                </p>
              )}
            </div>
          )}

          {hasExclusiveData && (
            <div className="space-y-3 mb-6">
              {preview!.exclusiveChats.length > 0 && (
                <label className="flex items-center gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deleteChats}
                    onChange={(e) => setDeleteChats(e.target.checked)}
                    className="w-4 h-4 rounded qt-border-default qt-text-destructive focus:ring-destructive"
                  />
                  <span className="qt-text-secondary">
                    Delete exclusive chats
                  </span>
                </label>
              )}

              {preview!.totalExclusiveImageCount > 0 && (
                <label className="flex items-center gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deleteImages}
                    onChange={(e) => setDeleteImages(e.target.checked)}
                    className="w-4 h-4 rounded qt-border-default qt-text-destructive focus:ring-destructive"
                  />
                  <span className="qt-text-secondary">
                    Delete exclusive images
                  </span>
                </label>
              )}
            </div>
          )}

          {!hasExclusiveData && (
            <p className="qt-text-small mb-4">
              This character has no exclusive chats or images that would be deleted.
            </p>
          )}
        </>
      )}

      <DestructiveActions
        confirmLabel={confirmLabel}
        onConfirm={() => void handleConfirm()}
        onCancel={onClose}
        busy={deleting}
        confirmDisabled={loading}
      />
    </BaseModal>
  )
}
