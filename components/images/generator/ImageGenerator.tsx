'use client'

/**
 * The one "type a prompt, get pictures" surface (#593). The home page's
 * Generate Image tab draws it with no chat; the Salon's Generate Image dialog
 * draws it inside a `BaseModal` with the chat, which adds the `{{me}}` and
 * cast buttons, "Use the scene" (#594), and a tick box on each picture to
 * keep it. Either way it is a session: generate as often as wanted, changing
 * the profile, its options (#592) and the prompt between tries, and every
 * attempt stays in the log below (#595).
 *
 * The session's state is the caller's (`useGenerationSession`), so the
 * dialog's footer can read the ticked pictures.
 *
 * @module components/images/generator/ImageGenerator
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { Spinner } from '@/components/ui/Spinner'
import { ImageProfilePicker } from '@/components/image-profiles/ImageProfilePicker'
import { useImageProfilesQuery, type ImageProfileRow } from '@/lib/hooks/use-profiles'
import { insertAtCursor, type GeneratedImageFile } from '@/components/images/generate-image'
import { useEntitySearch } from '@/components/chat/useEntitySearch'
import { EntitySearchDropdown } from '@/components/chat/EntitySearchDropdown'
import ImageModal from '@/components/chat/ImageModal'
import { showErrorToast } from '@/lib/toast'
import { downloadFetchedFile } from '@/lib/download-utils'
import { getErrorMessage } from '@/lib/error-utils'
import { isParticipantPresent, userSeatOf, type ParticipantStatus } from '@/lib/schemas/chat.types'
import { GenerationOptionsPanel } from './GenerationOptionsPanel'
import { GenerationAttemptLog } from './GenerationAttemptLog'
import type { GenerationSession } from './use-generation-session'

/** A chat seat, as the Salon hands it over. */
export interface GeneratorParticipant {
  id: string
  type: 'CHARACTER'
  controlledBy?: 'llm' | 'user'
  /** Seats removed from (or absent in) the chat are not offered (#632). */
  status?: ParticipantStatus
  character?: {
    id: string
    name: string
  } | null
}

/** The chat the generator works in, when it is the Salon's dialog. */
export interface GeneratorChat {
  chatId: string
  participants: GeneratorParticipant[]
  /** Seats the user is impersonating: one may be the user's seat for `{{me}}`. */
  impersonatingParticipantIds?: readonly string[] | null
}

interface ImageGeneratorProps {
  session: GenerationSession
  chat?: GeneratorChat
  /**
   * Told whether the prompt holds typed text, each time that changes, so a
   * dialog drawing the generator can guard it with `dirty` (#682).
   */
  onPromptTypedChange?: (typed: boolean) => void
}

const NO_PROFILES: ImageProfileRow[] = []

export function ImageGenerator({ session, chat, onPromptTypedChange }: ImageGeneratorProps) {
  const fieldId = useId()
  const [profileId, setProfileId] = useState<string | null>(null)
  const [prompt, setPrompt] = useState('')
  const [count, setCount] = useState(1)
  const [overrides, setOverrides] = useState<Record<string, unknown>>({})
  const [useScene, setUseScene] = useState(false)
  const [preview, setPreview] = useState<GeneratedImageFile | null>(null)
  const promptRef = useRef<HTMLTextAreaElement>(null)

  const entitySearch = useEntitySearch(true)
  const profilesQuery = useImageProfilesQuery<ImageProfileRow>()
  const profiles = profilesQuery.data ?? NO_PROFILES
  const profile = profiles.find((p) => p.id === profileId) ?? null

  // A new profile starts from its own saved options.
  const changeProfile = useCallback((next: string | null) => {
    setProfileId(next)
    setOverrides({})
  }, [])

  const insertPlaceholder = (text: string) => {
    const textarea = promptRef.current
    if (!textarea) return
    setPrompt(insertAtCursor(textarea, text))
    entitySearch.setSearchTerm('')
    entitySearch.setIsDropdownOpen(false)
  }

  const promptTyped = prompt.trim() !== ''
  useEffect(() => {
    onPromptTypedChange?.(promptTyped)
  }, [promptTyped, onPromptTypedChange])

  const canGenerate = Boolean(profile) && prompt.trim() !== '' && !session.isRunning

  const handleGenerate = () => {
    if (!profile) {
      showErrorToast('Please select an image profile')
      return
    }
    if (!prompt.trim()) {
      showErrorToast('Please enter a prompt')
      return
    }
    void session.generate({
      profileId: profile.id,
      profileName: profile.name,
      provider: profile.provider,
      model: profile.modelName,
      prompt: prompt.trim(),
      count,
      options: overrides,
      useScene: Boolean(chat) && useScene,
      chatId: chat?.chatId,
    })
  }

  const handleDownload = useCallback(async (image: GeneratedImageFile) => {
    try {
      await downloadFetchedFile(image.filepath, image.filename || 'generated-image.png')
    } catch (error) {
      console.error('Failed to download generated image:', { error: getErrorMessage(error) })
      showErrorToast('Failed to download image')
    }
  }, [])

  // Quick buttons for the seats still in the chat. `{{me}}` names the seat the
  // server expands it to (`userSeatOf`, the rule its route uses), so a removed
  // seat is never offered by name (#632).
  const participants = chat?.participants ?? []
  const userCharacterParticipant = chat ? userSeatOf(participants, chat.impersonatingParticipantIds) : undefined
  const characterParticipants = participants.filter(p =>
    p.type === 'CHARACTER'
    && isParticipantPresent(p.status ?? 'active')
    && p.controlledBy !== 'user'
    && p.id !== userCharacterParticipant?.id)

  return (
    <div className="space-y-4">
      <div className="space-y-4">
        <div>
          <div className="qt-label mb-2">Image Profile</div>
          <ImageProfilePicker value={profileId} onChange={changeProfile} preselectDefault />
        </div>

        <GenerationOptionsPanel profile={profile} overrides={overrides} onOverridesChange={setOverrides} />

        <div className="flex flex-col sm:flex-row gap-4">
          <div className="sm:w-48 flex-shrink-0 space-y-2">
            <div className="qt-text-small font-medium">Quick Insert</div>

            {userCharacterParticipant?.character && (
              <button
                type="button"
                onClick={() => insertPlaceholder('me')}
                className="w-full px-3 py-2 text-left text-sm qt-bg-primary/10 hover:qt-bg-primary/20 qt-text-brand rounded border qt-border-primary/30 transition-colors"
              >
                <div className="font-medium">{userCharacterParticipant.character.name}</div>
                <div className="text-xs opacity-75">{'{{me}}'}</div>
              </button>
            )}

            {characterParticipants.map(p => (
              p.character && (
                <button
                  type="button"
                  key={p.id}
                  onClick={() => insertPlaceholder(p.character!.name)}
                  className="w-full px-3 py-2 text-left text-sm qt-bg-accent hover:qt-bg-accent/80 qt-text-on-accent rounded border qt-border-accent transition-colors"
                >
                  <div className="font-medium truncate">{p.character.name}</div>
                  <div className="text-xs opacity-75">{`{{${p.character.name}}}`}</div>
                </button>
              )
            ))}

            {/* Every character, for placeholder insertion. Outside a chat there
                are no {{me}} / cast buttons: those placeholders would resolve
                to nobody (#631). */}
            <EntitySearchDropdown
              isDropdownOpen={entitySearch.isDropdownOpen}
              setIsDropdownOpen={entitySearch.setIsDropdownOpen}
              searchTerm={entitySearch.searchTerm}
              setSearchTerm={entitySearch.setSearchTerm}
              filteredEntities={entitySearch.filteredEntities}
              onEntitySelect={(entity) => entitySearch.handleEntitySelect(entity, insertPlaceholder)}
              dropdownRef={entitySearch.dropdownRef}
              disabled={false}
            />
          </div>

          <div className="flex-1 space-y-2">
            <label htmlFor={`${fieldId}-prompt`} className="qt-label mb-2">
              {chat && useScene ? 'Your instructions for the scene' : 'Image Prompt'}
            </label>
            <textarea
              id={`${fieldId}-prompt`}
              ref={promptRef}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={chat && useScene
                ? 'Say what the picture should show; the scene supplies who is there, what they wear and where they are.\n\nExamples:\n- The two of them at the window, seen from outside, at dusk\n- {{me}} alone on the stair, looking back'
                : 'Describe the image you want to generate. Use {{placeholders}} for characters, the ones you play included.\n\nExamples:\n- {{me}} in a forest clearing at sunset\n- {{Alice}} and {{me}} having coffee together\n- A serene mountain landscape'}
              className="qt-textarea h-40"
            />
            {chat ? (
              <label className="flex items-start gap-2 qt-text-small">
                <input
                  type="checkbox"
                  className="qt-checkbox mt-0.5"
                  checked={useScene}
                  onChange={(e) => setUseScene(e.target.checked)}
                />
                <span>
                  <span className="font-medium">Use the scene</span>
                  <span className="block qt-text-xs qt-text-secondary">
                    Build the picture from the chat as it stands — who is here, what each is wearing, where they are —
                    with your prompt as the instructions. {'{{Placeholders}}'} still pin a figure.
                  </span>
                </span>
              </label>
            ) : (
              <div className="qt-text-xs qt-text-secondary">
                Search on the left, or type {'{{name}}'}, to insert a character&apos;s description
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor={`${fieldId}-count`} className="text-sm qt-text-secondary">
              Images:
            </label>
            <select
              id={`${fieldId}-count`}
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
              className="qt-select w-20"
            >
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={handleGenerate}
            disabled={!canGenerate}
            className="qt-button qt-button-primary"
          >
            {session.isRunning ? (
              <>
                <Spinner className="h-4 w-4" />
                Generating...
              </>
            ) : (
              <>
                <Icon name="image" className="w-4 h-4" />
                {session.attempts.length > 0 ? 'Generate Again' : 'Generate Image'}
              </>
            )}
          </button>
        </div>
      </div>

      <section aria-label="Generated pictures" className="space-y-2">
        <h3 className="qt-heading-4">
          Attempts{session.attempts.length > 0 ? ` (${session.attempts.length})` : ''}
        </h3>
        <GenerationAttemptLog
          attempts={session.attempts}
          selectable={Boolean(chat)}
          selected={session.selected}
          onToggleSelected={session.toggleSelected}
          onView={setPreview}
          onDownload={handleDownload}
          emptyMessage={chat
            ? 'Nothing painted yet. Every attempt will wait here; tick the ones worth keeping.'
            : 'Nothing painted yet. Enter a prompt and press Generate.'}
        />
      </section>

      {preview && (
        <ImageModal
          isOpen
          onClose={() => setPreview(null)}
          src={preview.filepath}
          filename={preview.filename}
        />
      )}
    </div>
  )
}
