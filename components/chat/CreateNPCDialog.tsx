'use client'

/**
 * CreateNPCDialog Component
 * Ad-hoc NPC Feature - Phase 2
 *
 * Dialog for creating temporary NPCs directly from a chat.
 * Features:
 * - Simple creation form with essential fields
 * - Automatic addition to current chat
 * - Avatar upload support
 * - Connection profile selection
 */

import { useState, useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { useConnectionProfilesQuery } from '@/lib/hooks/use-profiles'
import { orderProfilesByChatUse, resolveDefaultConnectionProfileId } from '@/lib/llm/profile-usage'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { Icon } from '@/components/ui/icon'
import { BaseModal } from '@/components/ui/BaseModal'
import { jsonEqual } from '@/lib/hooks/use-draft'
import { focusFirstField } from '@/lib/ui/first-field'
import MarkdownLexicalEditor from '@/components/markdown-editor/MarkdownLexicalEditor'
import { Spinner } from '@/components/ui/Spinner'
import { errorSentence } from '@/lib/api/contract/errors'
import type { CharacterCreatedResponse } from '@/lib/api/contract/responses/characters'
import type { ImageCreatedResponse } from '@/lib/api/contract/responses/images'
import { getErrorMessage } from '@/lib/error-utils'

interface ConnectionProfile {
  id: string
  name: string
  provider: string
  modelName: string
}

const EMPTY_PROFILES: ConnectionProfile[] = []

/** The form as it opens: every field blank, no profile picked, no avatar. */
const BLANK_FORM = {
  name: '',
  description: '',
  physicalDescription: '',
  scenario: '',
  systemPrompt: '',
  pickedProfileId: null,
  avatarFileName: null,
}

interface CreateNPCDialogProps {
  isOpen: boolean
  onClose: () => void
  chatId: string
  onNPCCreated: (characterId: string) => void
}

export default function CreateNPCDialog({
  isOpen,
  onClose,
  chatId,
  onNPCCreated,
}: CreateNPCDialogProps) {
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [physicalDescription, setPhysicalDescription] = useState('')
  const [scenario, setScenario] = useState('')
  const [systemPrompt, setSystemPrompt] = useState('')
  // The operator's pick; until there is one, the profile marked default, then
  // the first profile in the list (the shared rule, #246).
  const [pickedProfileId, setSelectedConnectionProfileId] = useState<string | null>(null)
  const [avatarFile, setAvatarFile] = useState<File | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const { data: profilesData, isLoading } = useConnectionProfilesQuery<ConnectionProfile>({ enabled: isOpen, select: orderProfilesByChatUse })
  const connectionProfiles = profilesData ?? EMPTY_PROFILES

  // A stray click must not throw away what was typed (#516).
  const dirty = !jsonEqual(
    {
      name,
      description,
      physicalDescription,
      scenario,
      systemPrompt,
      pickedProfileId,
      avatarFileName: avatarFile?.name ?? null,
    },
    BLANK_FORM,
  )

  const selectedConnectionProfileId =
    pickedProfileId ?? resolveDefaultConnectionProfileId(null, connectionProfiles) ?? connectionProfiles[0]?.id ?? null

  // Load connection profiles when dialog opens and focus name input
  useEffect(() => {
    if (isOpen && !isLoading) {
      focusFirstField(nameInputRef.current)
    } else if (!isOpen) {
      // Reset state when dialog closes (modal-reset pattern)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- modal reset fires only on open; parent renders unconditionally
      setName('')
      setDescription('')
      setPhysicalDescription('')
      setScenario('')
      setSystemPrompt('')
      setSelectedConnectionProfileId(null)
      setAvatarFile(null)
    }
  }, [isOpen, isLoading])

  const handleAvatarFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      // Validate file type
      if (!file.type.startsWith('image/')) {
        showErrorToast('Please select an image file')
        return
      }
      setAvatarFile(file)
    }
  }

  const handleCreateNPC = async () => {
    // Validation
    if (!name.trim()) {
      showErrorToast('Please enter a name for the NPC')
      return
    }

    if (!description.trim()) {
      showErrorToast('Please enter a description for the NPC')
      return
    }

    if (!selectedConnectionProfileId) {
      showErrorToast('Please select a connection profile')
      return
    }

    setIsCreating(true)

    try {
      let uploadedImageId: string | null = null

      // Step 1: Upload avatar if provided
      if (avatarFile) {
        const formData = new FormData()
        formData.append('file', avatarFile)
        formData.append('referenceType', 'CHARACTER')
        formData.append('referenceId', 'pending')

        const uploadResponse = await fetch('/api/v1/images', {
          method: 'POST',
          body: formData,
        })

        if (!uploadResponse.ok) {
          const errorData = await uploadResponse.json()
          throw new Error(errorSentence(errorData) ?? 'Failed to upload avatar')
        }

        // The upload route answers `{ data: { id, … } }` (#243).
        const uploadData = (await uploadResponse.json()) as ImageCreatedResponse
        uploadedImageId = uploadData.data?.id ?? null
        if (!uploadedImageId) {
          throw new Error('The avatar upload returned no image id')
        }
      }

      // Step 2: Create character with npc flag. One create carries everything;
      // the server mints the ids and timestamps, and makes the prompt the
      // default (a character's first prompt always is).
      const characterData: Record<string, unknown> = {
        npc: true,
        name: name.trim(),
        description: description.trim(),
        personality: description.trim(), // Copy description to personality
        defaultConnectionProfileId: selectedConnectionProfileId,
      }
      if (scenario.trim()) {
        characterData.scenarios = [{ title: 'Default', content: scenario.trim() }]
      }
      if (systemPrompt.trim()) {
        characterData.systemPrompts = [{ name: 'Default', content: systemPrompt.trim() }]
      }
      if (physicalDescription.trim()) {
        characterData.physicalDescription = { fullDescription: physicalDescription.trim() }
      }

      const createResponse = await fetch('/api/v1/characters', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(characterData),
      })

      if (!createResponse.ok) {
        const errorData = await createResponse.json()
        throw new Error(errorSentence(errorData) ?? 'Failed to create NPC')
      }

      // `{ character }`, like every character-returning route.
      const { character: createdCharacter } = (await createResponse.json()) as CharacterCreatedResponse
      const characterId = createdCharacter.id

      // Step 3: Set avatar if it was uploaded
      let avatarFailed = false
      if (uploadedImageId) {
        const avatarResponse = await fetch(`/api/v1/characters/${characterId}?action=avatar`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            imageId: uploadedImageId,
          }),
        })

        if (!avatarResponse.ok) {
          // The NPC exists; say the avatar did not take rather than fail the whole operation.
          avatarFailed = true
          const errorData = (await avatarResponse.json().catch(() => ({}))) as { error?: string }
          console.error('[CreateNPCDialog] Failed to set avatar', {
            characterId,
            imageId: uploadedImageId,
            status: avatarResponse.status,
            error: errorData.error,
          })
        }
      }

      if (avatarFailed) {
        showErrorToast(`NPC "${name}" was created, but the avatar could not be set`)
      } else {
        showSuccessToast(`NPC "${name}" created successfully`)
      }
      // Every character picker (Add Character, the Aurora list) shows the new NPC.
      void queryClient.invalidateQueries({ queryKey: queryKeys.characters.all })

      onNPCCreated(characterId)
      onClose()
    } catch (error) {
      console.error('[CreateNPCDialog] Error creating NPC', {
        error: getErrorMessage(error),
      })
      showErrorToast(getErrorMessage(error, 'Failed to create NPC'))
    } finally {
      setIsCreating(false)
    }
  }

  if (!isOpen) return null

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Create Ad-hoc NPC"
      maxWidth="2xl"
      busy={isCreating}
      dirty={dirty}
      // The shell's close button, so it asks before discarding a draft as
      // Escape does.
      showCloseButton
      footerClassName="qt-dialog-footer-default flex items-center justify-end gap-3"
      footer={
        <>
          <button
            onClick={onClose}
            className="qt-button qt-button-secondary"
            disabled={isCreating}
          >
            Cancel
          </button>
          <button
            onClick={handleCreateNPC}
            disabled={isCreating || !name.trim() || !description.trim() || !selectedConnectionProfileId}
            className="qt-button qt-button-primary"
          >
            {isCreating ? (
              <>
                <Spinner className="h-4 w-4" />
                Creating...
              </>
            ) : (
              <>
                <Icon name="plus" className="w-4 h-4" />
                Create NPC
              </>
            )}
          </button>
        </>
      }
    >
      {isLoading ? (
        <div className="qt-loading-state py-12">
          <Spinner className="h-8 w-8 qt-text-brand" />
        </div>
      ) : (
        <div className="space-y-4">
          {/* Name (required) */}
          <div>
            <label htmlFor="npc-name" className="qt-label mb-2">
              Name <span className="qt-text-destructive">*</span>
            </label>
            <input
              ref={nameInputRef}
              data-autofocus=""
              id="npc-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Enter NPC name"
              className="qt-input"
              disabled={isCreating}
            />
          </div>

          {/* Description (required) */}
          <div>
            <label htmlFor="npc-description" className="qt-label mb-2">
              Description <span className="qt-text-destructive">*</span>
            </label>
            <p className="qt-text-xs mb-2">
              Describe the NPC&rsquo;s personality and characteristics. Used as both description and personality.
            </p>
            <MarkdownLexicalEditor
              value={description}
              onChange={setDescription}
              disabled={isCreating}
              namespace="CreateNPCDialog.description"
              ariaLabel="NPC description"
              minHeight="8rem"
            />
          </div>

          {/* Physical Description (optional) */}
          <div>
            <label htmlFor="npc-physical" className="qt-label mb-2">
              Physical Description <span className="qt-text-secondary font-normal">(optional)</span>
            </label>
            <p className="qt-text-xs mb-2">
              Describe the NPC&rsquo;s physical appearance.
            </p>
            <MarkdownLexicalEditor
              value={physicalDescription}
              onChange={setPhysicalDescription}
              disabled={isCreating}
              namespace="CreateNPCDialog.physicalDescription"
              ariaLabel="Physical description"
              minHeight="6rem"
            />
          </div>

          {/* Scenario (optional) */}
          <div>
            <label htmlFor="npc-scenario" className="qt-label mb-2">
              Scenario <span className="qt-text-secondary font-normal">(optional)</span>
            </label>
            <p className="qt-text-xs mb-2">
              Describe the scenario or context for this NPC.
            </p>
            <MarkdownLexicalEditor
              value={scenario}
              onChange={setScenario}
              disabled={isCreating}
              namespace="CreateNPCDialog.scenario"
              ariaLabel="Scenario"
              minHeight="6rem"
            />
          </div>

          {/* System Prompt (optional) */}
          <div>
            <label htmlFor="npc-system-prompt" className="qt-label mb-2">
              System Prompt <span className="qt-text-secondary font-normal">(optional)</span>
            </label>
            <p className="qt-text-xs mb-2">
              Custom system prompt for this NPC.
            </p>
            <MarkdownLexicalEditor
              value={systemPrompt}
              onChange={setSystemPrompt}
              disabled={isCreating}
              namespace="CreateNPCDialog.systemPrompt"
              ariaLabel="System prompt"
              minHeight="6rem"
            />
          </div>

          {/* Connection Profile (required) */}
          <div>
            <label htmlFor="npc-profile" className="qt-label mb-2">
              Connection Profile <span className="qt-text-destructive">*</span>
            </label>
            <select
              id="npc-profile"
              value={selectedConnectionProfileId || ''}
              onChange={(e) => setSelectedConnectionProfileId(e.target.value || null)}
              className="qt-select"
              disabled={isCreating}
            >
              <option value="">Select a connection profile...</option>
              {connectionProfiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name} ({profile.provider}: {profile.modelName})
                </option>
              ))}
            </select>
            {connectionProfiles.length === 0 && (
              <p className="text-sm qt-text-warning mt-1">
                No connection profiles available. Please create one in Settings.
              </p>
            )}
          </div>

          {/* Avatar (optional) */}
          <div>
            <label className="qt-label mb-2">
              Avatar <span className="qt-text-secondary font-normal">(optional)</span>
            </label>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isCreating}
                className="qt-button qt-button-secondary"
              >
                <Icon name="image" className="w-4 h-4 mr-2" />
                Choose Image
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleAvatarFileChange}
                className="hidden"
                disabled={isCreating}
              />
              {avatarFile ? (
                <span className="text-sm qt-text-success flex items-center gap-2">
                  <Icon name="check" className="w-4 h-4" />
                  {avatarFile.name}
                </span>
              ) : (
                <span className="qt-text-muted text-sm">No image selected</span>
              )}
            </div>
          </div>
        </div>
      )}
    </BaseModal>
  )
}
