'use client'

/**
 * AddCharacterDialog Component
 * Multi-Character Chat System - Phase 6
 *
 * Dialog for adding a new character to an existing chat.
 * Features:
 * - Searchable character list (excludes characters already in chat)
 * - Connection profile selection
 * - Option to include chat history in context
 * - Optional join scenario text
 */

import { useState, useEffect, useRef, useMemo, useCallback, useId } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { confirmRoomConversion, refreshAfterRoomConversion } from './room-conversion'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { focusFirstField } from '@/lib/ui/first-field'
import { useCharactersList } from '@/lib/hooks/use-characters-list'
import { useConnectionProfilesQuery } from '@/lib/hooks/use-profiles'
import { orderProfilesByChatUse, resolveDefaultConnectionProfileId } from '@/lib/llm/profile-usage'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import Avatar from '@/components/ui/Avatar'
import { ProviderModelBadge } from '@/components/ui/ProviderModelBadge'
import { BaseModal } from '@/components/ui/BaseModal'
import CreateNPCDialog from './CreateNPCDialog'
import SummonFromLoreModal from './SummonFromLoreModal'
import MarkdownLexicalEditor from '@/components/markdown-editor/MarkdownLexicalEditor'
import { OutfitSelector } from '@/components/wardrobe'
import type { OutfitSelection } from '@/components/wardrobe'
import type { OutfitSelectionMode } from '@/lib/schemas/wardrobe.types'
import type { DisguiseSelectionMode } from '@/lib/schemas/disguise.types'
import { DisguiseSelector, type DisguiseSelection, type PreviousDisguises } from '@/components/disguises/disguise-selector'
import { disguisesAsBefore, useDisguiseLedger } from '@/lib/hooks/use-disguise-ledger'
import { Icon } from '@/components/ui/icon'
import { Spinner } from '@/components/ui/Spinner'
import { compareTitles } from '@/lib/utils/title-sort'
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'

interface CharacterOption {
  id: string
  name: string
  title?: string | null
  avatarUrl?: string | null
  defaultConnectionProfileId?: string | null
  npc?: boolean
  defaultImage?: {
    id: string
    filepath: string
    url?: string | null
  } | null
}

interface ConnectionProfile {
  id: string
  name: string
  provider: string
  modelName: string
  isDefault?: boolean
}

interface AddCharacterDialogProps {
  isOpen: boolean
  onClose: () => void
  chatId: string
  existingCharacterIds: string[] // Characters already in the chat
  onCharacterAdded: () => void // Callback to refresh chat data
  /**
   * When given, the join is narrated: the server answers with the Green Room's
   * stream (dressing, packing, the welcome), which this hands to the Salon to
   * read while the dialog closes at once.
   */
  onArrivalStream?: (response: Response, characterName: string) => void
  /**
   * Choose the operator's control for each character picked, rather than the
   * character's connection profile (the seatless chat's "Add a character you
   * play").
   */
  presetUserControl?: boolean
  /**
   * The chat is an autonomous room: adding a character the operator plays
   * makes it an ordinary chat for good, so that asks first (#671).
   */
  isAutonomousRoom?: boolean
}

// Special constant for user impersonation selection
const USER_IMPERSONATION_VALUE = '__user_impersonation__'

export default function AddCharacterDialog({
  isOpen,
  onClose,
  chatId,
  existingCharacterIds,
  onCharacterAdded,
  onArrivalStream,
  presetUserControl = false,
  isAutonomousRoom = false,
}: AddCharacterDialogProps) {
  const queryClient = useQueryClient()
  const id = useId()
  const [selectedCharacterId, setSelectedCharacterId] = useState<string | null>(null)
  // This can be a profile ID or USER_IMPERSONATION_VALUE for user control
  const [selectedConnectionProfileId, setSelectedConnectionProfileId] = useState<string | null>(null)
  const [hasHistoryAccess, setHasHistoryAccess] = useState(false)
  const [joinScenario, setJoinScenario] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [isAdding, setIsAdding] = useState(false)
  const [isCreateNPCOpen, setIsCreateNPCOpen] = useState(false)
  const [isSummonOpen, setIsSummonOpen] = useState(false)
  const [outfitSelection, setOutfitSelection] = useState<OutfitSelection | null>(null)
  const [disguiseSelection, setDisguiseSelection] = useState<DisguiseSelection | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  // The character the profile default was last applied for, so a background
  // refetch never overwrites the operator's own "Controlled By" pick (#274).
  const defaultedForCharacterRef = useRef<string | null>(null)

  // NOTE: Debug logging during render causes React errors because DevConsoleProvider
  // intercepts console calls and triggers setState. Logging should only happen
  // inside useEffect, event handlers, or other non-render contexts.

  const { data: charactersData, isLoading } = useCharactersList<CharacterOption>(undefined, { enabled: isOpen })
  const { data: profilesData, error: profilesError } = useConnectionProfilesQuery<ConnectionProfile>({ enabled: isOpen, select: orderProfilesByChatUse })

  const characters = useMemo(() => charactersData ?? [], [charactersData])
  const connectionProfiles = useMemo(() => profilesData ?? [], [profilesData])

  // Load characters and connection profiles when dialog opens and focus search input
  useEffect(() => {
    if (isOpen && !isLoading) {
      focusFirstField(searchInputRef.current)
    } else if (!isOpen) {
      // Reset state when dialog closes
      // eslint-disable-next-line react-hooks/set-state-in-effect -- modal reset fires only on open; parent renders unconditionally
      setSelectedCharacterId(null)
      setSelectedConnectionProfileId(null)
      defaultedForCharacterRef.current = null
      setHasHistoryAccess(false)
      setJoinScenario('')
      setSearchTerm('')
      setIsCreateNPCOpen(false)
      setIsSummonOpen(false)
      setOutfitSelection(null)
      setDisguiseSelection(null)
    }
  }, [isOpen, isLoading])

  // Set default connection profile when character is selected.
  // Fall back through: character default → user default → first available,
  // skipping any character default that no longer exists in the user's profiles.
  useEffect(() => {
    if (!selectedCharacterId) return
    // Apply the default only when the character changes, or while nothing is chosen yet
    if (defaultedForCharacterRef.current === selectedCharacterId && selectedConnectionProfileId) return
    const character = characters.find(c => c.id === selectedCharacterId)
    const resolved = presetUserControl
      ? USER_IMPERSONATION_VALUE
      : resolveDefaultConnectionProfileId(character, connectionProfiles) ?? connectionProfiles[0]?.id ?? null
    if (resolved) {
      defaultedForCharacterRef.current = selectedCharacterId
      // eslint-disable-next-line react-hooks/set-state-in-effect -- user-editable local state must re-sync when upstream selectedCharacterId changes (parent renders unconditionally)
      setSelectedConnectionProfileId(resolved)
    }
  }, [selectedCharacterId, selectedConnectionProfileId, characters, connectionProfiles, presetUserControl])

  // Filter out characters already in the chat and apply search
  const { regularCharacters, npcCharacters } = useMemo(() => {
    const existingSet = new Set(existingCharacterIds)
    const filtered = characters
      .filter(c => !existingSet.has(c.id))
      .filter(c =>
        searchTerm === '' ||
        c.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (c.title && c.title.toLowerCase().includes(searchTerm.toLowerCase()))
      )

    // Separate into regular and NPC characters
    const regular = filtered
      .filter(c => c.npc !== true)
      .sort((a, b) => compareTitles(a.name, b.name))

    const npcs = filtered
      .filter(c => c.npc === true)
      .sort((a, b) => compareTitles(a.name, b.name))

    return { regularCharacters: regular, npcCharacters: npcs }
  }, [characters, existingCharacterIds, searchTerm])

  const selectedCharacter = useMemo(() => {
    return characters.find(c => c.id === selectedCharacterId)
  }, [characters, selectedCharacterId])

  const handleAddCharacter = async () => {
    if (!selectedCharacterId || !selectedConnectionProfileId) {
      showErrorToast('Please select a character and connection profile')
      return
    }

    const isUserImpersonation = selectedConnectionProfileId === USER_IMPERSONATION_VALUE
    const converts = isAutonomousRoom && isUserImpersonation
    if (converts && !(await confirmRoomConversion(selectedCharacter?.name ?? 'this character'))) return

    setIsAdding(true)

    try {
      // Build participant data - only include connectionProfileId for LLM-controlled characters
      const participantData: Record<string, unknown> = {
        type: 'CHARACTER',
        characterId: selectedCharacterId,
        controlledBy: isUserImpersonation ? 'user' : 'llm',
        hasHistoryAccess,
      }
      if (converts) participantData.convertToSalon = true

      // Only include connectionProfileId for LLM control (schema doesn't accept null)
      if (!isUserImpersonation) {
        participantData.connectionProfileId = selectedConnectionProfileId
      }

      // Only include joinScenario if provided
      if (joinScenario.trim()) {
        participantData.joinScenario = joinScenario.trim()
      }

      // Forward the chosen starting outfit. When nothing is sent the server
      // applies its one default rule, the same as at a chat's opening.
      if (outfitSelection) {
        participantData.outfitSelection = outfitSelection
      }

      // "Arrives as": sent only when the operator changed it.
      if (disguiseSelection) {
        participantData.disguiseSelection = disguiseSelection
      }

      // The Salon is watching: ask for the arrival to be narrated.
      if (onArrivalStream) {
        participantData.narrate = true
      }

      const response = await fetch(`/api/v1/chats/${chatId}?action=add-participant`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(participantData),
      })

      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorSentence(errorData) ?? 'Failed to add character')
      }

      showSuccessToast(`${selectedCharacter?.name || 'Character'} has joined the chat`)
      if (converts) void refreshAfterRoomConversion(queryClient, chatId)

      if (onArrivalStream && response.headers.get('content-type')?.includes('text/event-stream')) {
        onArrivalStream(response, selectedCharacter?.name || 'A newcomer')
      }

      onCharacterAdded()
      onClose()
    } catch (error) {
      console.error('[AddCharacterDialog] Error adding character', {
        error: getErrorMessage(error),
      })
      showErrorToast(getErrorMessage(error, 'Failed to add character'))
    } finally {
      setIsAdding(false)
    }
  }

  const handleOutfitSelectionsChange = useCallback((selections: OutfitSelection[]) => {
    setOutfitSelection(selections[0] ?? null)
  }, [])

  const handleDisguiseSelectionsChange = useCallback((selections: DisguiseSelection[]) => {
    setDisguiseSelection(selections[0] ?? null)
  }, [])

  // The server's one outfit rule for this arrival (`defaultOutfitMode`), shown
  // as the starting mode; nothing is sent unless the operator changes it.
  const addAsUser = selectedConnectionProfileId === USER_IMPERSONATION_VALUE
  const { data: arrivalDefaults } = useQuery({
    queryKey: queryKeys.casting.defaults({
      characterIds: selectedCharacterId ?? '',
      userCharacterIds: addAsUser ? selectedCharacterId ?? '' : '',
      projectId: null,
      continuationFromChatId: null,
      chatType: 'salon',
    }),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ action: 'casting-defaults', characterIds: selectedCharacterId ?? '' })
      if (addAsUser && selectedCharacterId) params.set('userCharacterIds', selectedCharacterId)
      return apiFetch<{ defaults: { outfitModes: Record<string, OutfitSelectionMode>; disguiseModes?: Record<string, DisguiseSelectionMode> } }>(`/api/v1/chats?${params.toString()}`, { signal })
    },
    select: (data) => data.defaults,
    enabled: isOpen && !!selectedCharacterId,
  })

  // A seat removed while disguised returns in the disguise unless the
  // operator says otherwise (the server's rule): "as before" is the disguise
  // that seat still has on in this chat's ledger.
  const chatDisguises = useDisguiseLedger(isOpen ? chatId : null)
  const returning = useMemo(() => {
    if (!selectedCharacterId) return null
    const asBefore = disguisesAsBefore(chatDisguises, selectedCharacterId)
    return asBefore.previous[selectedCharacterId] ? asBefore : null
  }, [chatDisguises, selectedCharacterId])
  const previousDisguises: PreviousDisguises | null = returning?.previous ?? null
  const disguiseModes = useMemo<Record<string, DisguiseSelectionMode> | null>(() => {
    if (!selectedCharacterId) return null
    if (returning) return returning.modes
    return arrivalDefaults?.disguiseModes ?? null
  }, [selectedCharacterId, returning, arrivalDefaults])

  const outfitCharacters = useMemo(() => {
    if (!selectedCharacter) return []
    return [{
      id: selectedCharacter.id,
      name: selectedCharacter.name,
      isUserControlled: selectedConnectionProfileId === USER_IMPERSONATION_VALUE,
    }]
  }, [selectedCharacter, selectedConnectionProfileId])

  const handleNPCCreated = async (characterId: string) => {
    // Auto-select the new NPC
    setSelectedCharacterId(characterId)

    // Close the create NPC dialog
    setIsCreateNPCOpen(false)
  }

  const handleSummoned = (characterId: string) => {
    // Hand the freshly-summoned character back to the picker, preselected, so
    // the operator can finish adding it (connection profile, outfit) via the
    // usual controls — mirrors handleNPCCreated.
    setSelectedCharacterId(characterId)
    setIsSummonOpen(false)
  }

  if (!isOpen) return null

  // The two child dialogs (Create NPC, Summon from Lore) are BaseModals opened
  // after this one, so they sit on top of it: while either is open, a click
  // inside it or an Escape belongs to it, never to Add Character (#171).
  return (
    <>
      <BaseModal
        isOpen={isOpen}
        onClose={onClose}
        title="Add Character to Chat"
        maxWidth="2xl"
        busy={isAdding}
       
        headerActions={
          <button
            aria-label="Close"
            onClick={onClose}
            className="qt-button qt-button-ghost p-2"
            disabled={isAdding}
          >
            <Icon name="close" className="w-6 h-6" />
          </button>
        }
        footerClassName="qt-dialog-footer-default flex items-center justify-end gap-3"
        footer={
          <>
            <button
              onClick={onClose}
              className="qt-button qt-button-secondary"
              disabled={isAdding}
            >
              Cancel
            </button>
            <button
              onClick={handleAddCharacter}
              disabled={isAdding || !selectedCharacterId || !selectedConnectionProfileId}
              className="qt-button qt-button-primary"
            >
              {isAdding ? (
                <>
                  <Spinner className="h-4 w-4" />
                  Adding...
                </>
              ) : (
                <>
                  <Icon name="plus" className="w-4 h-4" />
                  Add Character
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
          <div className="space-y-6">
            {/* Character Selection */}
            <div>
              <label className="qt-label mb-2">
                Select Character
              </label>

              {/* Search input */}
              <input
                aria-label="Search characters"
                ref={searchInputRef}
                data-autofocus=""
                type="text"
                placeholder="Search characters..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="qt-input mb-3"
                disabled={isAdding}
              />

              {/* Character grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-64 overflow-y-auto p-1">
                {regularCharacters.length === 0 && npcCharacters.length === 0 ? (
                  <div className="col-span-full text-center py-8 qt-text-secondary">
                    {searchTerm ? 'No matching characters found' : 'All your characters are already in this chat'}
                  </div>
                ) : (
                  <>
                    {/* Regular Characters */}
                    {regularCharacters.map((character) => {
                      const isSelected = selectedCharacterId === character.id

                      return (
                        <button
                          key={character.id}
                          onClick={() => setSelectedCharacterId(character.id)}
                          disabled={isAdding}
                          className={`
                            p-3 rounded-lg border text-left transition-all
                            ${isSelected
                              ? 'qt-border-primary qt-bg-primary/10 ring-2 qt-ring-brand'
                              : 'qt-border-default hover:qt-border-primary/50 hover:qt-bg-muted/50'
                            }
                            disabled:opacity-50 disabled:cursor-not-allowed
                          `}
                        >
                          <div className="flex items-center gap-3">
                            {/* Avatar */}
                            <Avatar
                              name={character.name}
                              src={character}
                              size="md"
                              styleOverride="RECTANGULAR"
                            />

                            {/* Info */}
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold qt-text truncate">
                                {character.name}
                              </div>
                              {character.title && (
                                <div className="qt-text-xs italic truncate">
                                  {character.title}
                                </div>
                              )}
                            </div>

                            {/* Selected indicator */}
                            {isSelected && (
                              <Icon name="check-circle" className="w-5 h-5 qt-text-brand flex-shrink-0" />
                            )}
                          </div>
                        </button>
                      )
                    })}

                    {/* NPCs Section */}
                    {npcCharacters.length > 0 && (
                      <>
                        {/* Divider */}
                        <div className="col-span-full flex items-center gap-2 my-2">
                          <div className="flex-1 border-t qt-border-default"></div>
                          <span className="qt-text-xs qt-text-secondary font-medium">NPCs</span>
                          <div className="flex-1 border-t qt-border-default"></div>
                        </div>

                        {/* NPC Characters */}
                        {npcCharacters.map((character) => {
                          const isSelected = selectedCharacterId === character.id

                          return (
                            <button
                              key={character.id}
                              onClick={() => setSelectedCharacterId(character.id)}
                              disabled={isAdding}
                              className={`
                                p-3 rounded-lg border text-left transition-all
                                ${isSelected
                                  ? 'qt-border-primary qt-bg-primary/10 ring-2 qt-ring-brand'
                                  : 'qt-border-default hover:qt-border-primary/50 hover:qt-bg-muted/50'
                                }
                                disabled:opacity-50 disabled:cursor-not-allowed
                              `}
                            >
                              <div className="flex items-center gap-3">
                                {/* Avatar */}
                                <Avatar
                                  name={character.name}
                                  src={character}
                                  size="md"
                                  styleOverride="RECTANGULAR"
                                />

                                {/* Info */}
                                <div className="min-w-0 flex-1">
                                  <div className="font-semibold qt-text truncate">
                                    {character.name}
                                  </div>
                                  {character.title && (
                                    <div className="qt-text-xs italic truncate">
                                      {character.title}
                                    </div>
                                  )}
                                </div>

                                {/* Selected indicator */}
                                {isSelected && (
                                  <Icon name="check-circle" className="w-5 h-5 qt-text-brand flex-shrink-0" />
                                )}
                              </div>
                            </button>
                          )
                        })}
                      </>
                    )}

                    {/* Create New NPC Button */}
                    <button
                      onClick={() => setIsCreateNPCOpen(true)}
                      disabled={isAdding}
                      className="p-3 rounded-lg border border-dashed qt-border-default hover:qt-border-primary/50 hover:qt-bg-primary/5 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <div className="flex items-center gap-3">
                        {/* User Plus Icon */}
                        <div className="w-10 h-10 flex items-center justify-center rounded qt-bg-primary/10 qt-text-brand flex-shrink-0">
                          <Icon name="user-plus" className="w-6 h-6" />
                        </div>

                        {/* Text */}
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold qt-text-brand truncate">
                            Create New NPC
                          </div>
                          <div className="qt-text-xs qt-text-secondary truncate">
                            Add an ad-hoc character
                          </div>
                        </div>
                      </div>
                    </button>

                    {/* Summon from Lore Button */}
                    <button
                      onClick={() => setIsSummonOpen(true)}
                      disabled={isAdding}
                      className="p-3 rounded-lg border border-dashed qt-border-default hover:qt-border-primary/50 hover:qt-bg-primary/5 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <div className="flex items-center gap-3">
                        {/* Sparkles Icon */}
                        <div className="w-10 h-10 flex items-center justify-center rounded qt-bg-primary/10 qt-text-brand flex-shrink-0">
                          <Icon name="sparkles" className="w-6 h-6" />
                        </div>

                        {/* Text */}
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold qt-text-brand truncate">
                            Summon from Lore
                          </div>
                          <div className="qt-text-xs qt-text-secondary truncate">
                            Conjure a soul from your worldbuilding notes
                          </div>
                        </div>
                      </div>
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Connection Profile Selection */}
            {selectedCharacterId && (
              <div>
                <label htmlFor={`${id}-profile`} className="qt-label mb-2">
                  Controlled By
                </label>
                <select
                  id={`${id}-profile`}
                  value={selectedConnectionProfileId || ''}
                  onChange={(e) => setSelectedConnectionProfileId(e.target.value || null)}
                  className="qt-select"
                  disabled={isAdding}
                >
                  <option value="">Select who controls this character...</option>
                  <option value={USER_IMPERSONATION_VALUE}>
                    User (you will type for this character)
                  </option>
                  <optgroup label="LLM Backends">
                    {connectionProfiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name} ({profile.provider}: {profile.modelName})
                      </option>
                    ))}
                  </optgroup>
                </select>
                {selectedConnectionProfileId && selectedConnectionProfileId !== USER_IMPERSONATION_VALUE && (() => {
                  const selectedProfile = connectionProfiles.find(p => p.id === selectedConnectionProfileId)
                  return selectedProfile?.provider ? (
                    <div className="mt-1">
                      <ProviderModelBadge provider={selectedProfile.provider} modelName={selectedProfile.modelName} size="sm" />
                    </div>
                  ) : null
                })()}
                {connectionProfiles.length === 0 && (
                  <p className="text-sm qt-text-warning mt-1">
                    No connection profiles available. Create one in Settings to use LLM control.
                  </p>
                )}
              </div>
            )}

            {/* History Access Option */}
            {selectedCharacterId && (
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  id="hasHistoryAccess"
                  checked={hasHistoryAccess}
                  onChange={(e) => setHasHistoryAccess(e.target.checked)}
                  disabled={isAdding}
                  className="mt-1 qt-checkbox"
                />
                <div>
                  <label htmlFor="hasHistoryAccess" className="text-sm qt-text-primary cursor-pointer">
                    Include chat history in context
                  </label>
                  <p className="qt-text-xs mt-0.5">
                    If checked, this character will see messages from before they joined. If unchecked, they will only see messages from their join point onward.
                  </p>
                </div>
              </div>
            )}

            {/* Join Scenario */}
            {selectedCharacterId && (
              <div>
                <label htmlFor="joinScenario" className="qt-label mb-2">
                  How did they join? <span className="qt-text-secondary font-normal">(optional)</span>
                </label>
                <p className="qt-text-xs mb-2">
                  The Host tells the newcomer how they came to join &mdash; but only one who arrives without the chat&rsquo;s history. Grant history access above and this note is set aside.
                </p>
                <MarkdownLexicalEditor
                  value={joinScenario}
                  onChange={setJoinScenario}
                  disabled={isAdding}
                  remountKey={selectedCharacterId}
                  namespace="AddCharacterDialog.joinScenario"
                  ariaLabel="Join scenario"
                  minHeight="6rem"
                />
              </div>
            )}

            {/* Starting Outfit */}
            {selectedCharacterId && outfitCharacters.length > 0 && (
              <OutfitSelector
                key={selectedCharacterId}
                characters={outfitCharacters}
                onSelectionsChange={handleOutfitSelectionsChange}
                disabled={isAdding}
                chatId={chatId}
                defaultModes={arrivalDefaults?.outfitModes ?? null}
              />
            )}

            {/* Arrives as */}
            {selectedCharacterId && outfitCharacters.length > 0 && (
              <DisguiseSelector
                key={`disguise-${selectedCharacterId}`}
                characters={outfitCharacters}
                onSelectionsChange={handleDisguiseSelectionsChange}
                defaultModes={disguiseModes}
                previousDisguises={previousDisguises}
                disabled={isAdding}
                chatId={chatId}
              />
            )}
          </div>
        )}
      </BaseModal>

      {/* Create NPC Dialog */}
      <CreateNPCDialog
        isOpen={isCreateNPCOpen}
        onClose={() => setIsCreateNPCOpen(false)}
        chatId={chatId}
        onNPCCreated={handleNPCCreated}
      />

      {/* Summon from Lore Dialog */}
      <SummonFromLoreModal
        isOpen={isSummonOpen}
        onClose={() => setIsSummonOpen(false)}
        onSummoned={handleSummoned}
      />
    </>
  )
}
