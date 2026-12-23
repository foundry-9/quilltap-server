'use client'

/**
 * useNewChat — the New Chat dialog's data and form state.
 *
 * Reference data rides TanStack Query (shared caches with the rest of the app;
 * keys only from `queryKeys`). What the chat would get if the operator changed
 * nothing comes from the server's `?action=casting-defaults` read, keyed by the
 * cast — the client never re-derives a precedence chain. The form shows
 * `defaults ⊕ overrides`, and the create request carries the cast plus the
 * overrides alone: an absent key means "use the default", which is exactly
 * what the form showed.
 *
 * Design of record: docs/developer/features/complete/refactor-green-room-and-opening.md (D8)
 *
 * @module components/new-chat/hooks/useNewChat
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useWorkspaceNavigate } from '@/components/workspace/useWorkspaceNavigate'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { withArchivedParam } from '@/lib/ui/scenario/archived-query'
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useCharactersList } from '@/lib/hooks/use-characters-list'
import { useProjectsQuery } from '@/lib/hooks/use-projects'
import { useConnectionProfilesQuery, useImageProfilesQuery, useRoleplayTemplatesQuery } from '@/lib/hooks/use-profiles'
import { orderProfilesByChatUse } from '@/lib/llm/profile-usage'
import { useChatSettingsQuery } from '@/hooks/useChatSettingsQuery'
import { useRealtimeTopic } from '@/hooks/useRealtime'
import type {
  Character,
  ConnectionProfile,
  GeneralScenarioOption,
  GroupScenarioOption,
  ImageProfile,
  NewChatAutonomousState,
  NewChatFormState,
  NewChatOverrides,
  Project,
  ProjectScenarioOption,
  RoleplayTemplateOption,
  SelectedCharacter,
} from '../types'
import type { TimestampConfig } from '@/lib/schemas/types'
import type { OutfitSelectionMode } from '@/lib/schemas/wardrobe.types'
import type { DisguiseSelectionMode } from '@/lib/schemas/disguise.types'
import type { ConciergeState } from '@/lib/concierge/chat-override'
import type { CastingDefaults } from '@/lib/chat/opening/defaults.types'
import type { PreviousOutfitSummary } from '@/components/wardrobe'
import type { ScenarioOption } from '@/lib/ui/scenario/scenario-selection'
import { toAutonomousSettingsHint, type AutonomousSettingsHint } from '../autonomous-settings-hint'
import { settingsCardHref } from '@/lib/settings/hrefs'
import { getErrorMessage } from '@/lib/error-utils'
import { newChatBlocker } from '../new-chat-blocker'
import { defaultSeatPlan } from '../default-seat'
import {
  applyDefaultSeatPlan,
  castForRoom,
  castWithPlayed,
  castWithSeatPlayed,
  castingDefaultsFilters,
  castingDefaultsUrl,
  conciergeStateByDefault,
  createChatRequest,
  defaultSeatKey,
  flattenGroupScenarios,
  hasTypedNewChatWork,
  initialOverridesFrom,
  newChatFormState,
  seat,
  seededCast,
  toPickerProject,
  toScenarioOptions,
  toTemplateOption,
  withoutCharacterScenario,
  type CastingDefaultsInput,
  type GroupScenariosResponse,
  type NewChatOptions,
  type RefetchedScenarioTiers,
} from '@/lib/ui/new-chat/new-chat-form'

// The dialog's pure half lives in `lib/ui/new-chat/new-chat-form.ts`, shared
// with the Angular UI.
export { hasTypedNewChatWork, seat }

/** What the dialog may be opened with (`lib/ui/new-chat/new-chat-form.ts`). */
export type UseNewChatOptions = NewChatOptions

/** Slim project record used by the in-form project picker. */
export type ProjectListEntry = Project

export type { RefetchedScenarioTiers }

export interface UseNewChatReturn {
  /**
   * True until the roster and connection profiles have loaded and the cast has
   * been seeded. A roster being re-read can be drawn from the cache, but a cast
   * picked from it before the seed would miss the default seat.
   */
  loading: boolean
  creating: boolean
  // Reference data
  characters: Character[]
  profiles: ConnectionProfile[]
  imageProfiles: ImageProfile[]
  project: Project | null
  projectScenarios: ProjectScenarioOption[]
  generalScenarios: GeneralScenarioOption[]
  groupScenarios: GroupScenarioOption[]
  roleplayTemplates: RoleplayTemplateOption[]
  availableProjects: ProjectListEntry[]
  selectedProjectId: string | null
  setSelectedProjectId: (id: string | null) => void
  showArchivedScenarios: boolean
  setShowArchivedScenarios: (next: boolean) => void
  /** Re-read the scenario tiers (e.g. after the Scenario Builder files one). */
  refetchScenarioTiers: () => Promise<RefetchedScenarioTiers>
  // The server's defaults for this cast (null until the cast has one character)
  defaults: CastingDefaults | null
  /** The template the chat would use untouched; labels that option "(default)". */
  defaultRoleplayTemplateId: string | null
  /** The state a chat gets when none is named; labels that option "(default)". */
  conciergeDefaultState: ConciergeState
  /** False when the Concierge is off duty globally: the select is disabled. */
  conciergeOnDuty: boolean
  /** characterId → the outfit mode that seat arrives in untouched. */
  outfitModes: Record<string, OutfitSelectionMode>
  /** A continuation's source-chat outfits, for "Same as last conversation". */
  previousOutfitSummary: PreviousOutfitSummary | null
  /** characterId → how that seat arrives untouched ("Arrives as"). */
  disguiseModes: Record<string, DisguiseSelectionMode>
  /** characterId → the disguise "as before" means (a continuation). */
  previousDisguises: Record<string, { name: string; portraitUrl: string | null }> | null
  autonomousSettingsHint: AutonomousSettingsHint | undefined
  continuationFromChatId: string | null
  // Form state
  selectedCharacters: SelectedCharacter[]
  setSelectedCharacters: React.Dispatch<React.SetStateAction<SelectedCharacter[]>>
  /** What the form shows: defaults ⊕ overrides. */
  state: NewChatFormState
  /** Only what the operator changed. */
  overrides: NewChatOverrides
  setOverrides: React.Dispatch<React.SetStateAction<NewChatOverrides>>
  /**
   * The mode: *Autonomous room* (true) or *Chat as* (false). Switching to a
   * room hands every played seat to the AI and remembers who was ticked;
   * switching back ticks them again.
   */
  setAutonomousEnabled: (enabled: boolean) => void
  /** Tick or untick a cast member as a character the operator plays. */
  setSeatPlayed: (characterId: string, played: boolean) => void
  /** True once the cast has been seeded from the roster (the seat it chose is known). */
  castSeeded: boolean
  /** Why the chat cannot start as it stands, or null ({@link newChatBlocker}). */
  blocker: string | null
  /** Call when the cast changes by hand: a character's own scenario leaves with them. */
  handleCastChanged: () => void
  /**
   * Whether the form holds typed work that closing would throw away — the
   * dialog's `dirty` (#619). See {@link hasTypedNewChatWork}.
   */
  hasTypedWork: boolean
  // Actions
  handleCreateChat: () => Promise<{ chatId: string } | null>
}

const EMPTY_CHARACTERS: Character[] = []
const EMPTY_PROFILES: ConnectionProfile[] = []
const EMPTY_IMAGE_PROFILES: ImageProfile[] = []
const EMPTY_PROJECTS: Project[] = []
const EMPTY_TEMPLATES: RoleplayTemplateOption[] = []
const EMPTY_SCENARIOS: ScenarioOption[] = []
const EMPTY_GROUP_SCENARIOS: GroupScenarioOption[] = []
const EMPTY_MODES: Record<string, OutfitSelectionMode> = {}
const EMPTY_DISGUISE_MODES: Record<string, DisguiseSelectionMode> = {}

/** The casting-defaults read for a prospective cast. */
export function useCastingDefaults(input: CastingDefaultsInput) {
  const filters = castingDefaultsFilters(input)
  return useQuery({
    queryKey: queryKeys.casting.defaults(filters),
    queryFn: ({ signal }) => apiFetch<{ defaults: CastingDefaults }>(castingDefaultsUrl(filters), { signal }),
    select: (data) => data.defaults,
    enabled: filters.characterIds.length > 0,
    // A cast change keeps the last defaults on screen until the new ones land.
    placeholderData: keepPreviousData,
  })
}

export function useNewChat(options: UseNewChatOptions = {}): UseNewChatReturn {
  const {
    initialCharacterId,
    projectId,
    continuationFromChatId,
    initialSelectedCharacterIds,
    initialUserCharacterIds,
    initialAutonomous = false,
  } = options
  const navigate = useWorkspaceNavigate()
  const queryClient = useQueryClient()

  // selectedProjectId is the live picker value; it follows the `projectId`
  // prop when that changes (props-as-state, adjusted during render).
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(projectId ?? null)
  const [lastSeenProjectIdProp, setLastSeenProjectIdProp] = useState<string | undefined>(projectId)
  if (projectId !== lastSeenProjectIdProp) {
    setLastSeenProjectIdProp(projectId)
    setSelectedProjectId(projectId ?? null)
  }
  const [showArchivedScenarios, setShowArchivedScenarios] = useState(false)

  const [selectedCharacters, setSelectedCharacters] = useState<SelectedCharacter[]>([])
  const [overrides, setOverrides] = useState<NewChatOverrides>(() => initialOverridesFrom(options))
  const [autonomousEnabled, setAutonomousEnabledState] = useState(initialAutonomous)
  const [castSeeded, setCastSeeded] = useState(false)

  // --- Reference data ------------------------------------------------------

  const charactersQuery = useCharactersList<Character>()
  // Most used for chat first (lib/llm/profile-usage.ts).
  const profilesQuery = useConnectionProfilesQuery<ConnectionProfile>({ select: orderProfilesByChatUse })
  const imageProfilesQuery = useImageProfilesQuery<ImageProfile>()
  const projectsQuery = useProjectsQuery<Project>()
  const templatesQuery = useRoleplayTemplatesQuery<{ id: string; name: string; description?: string | null; isBuiltIn?: boolean }>()
  const { data: chatSettings } = useChatSettingsQuery()

  const characters = charactersQuery.data ?? EMPTY_CHARACTERS
  const profiles = profilesQuery.data ?? EMPTY_PROFILES
  const imageProfiles = imageProfilesQuery.data ?? EMPTY_IMAGE_PROFILES
  const availableProjects = useMemo<ProjectListEntry[]>(
    () => (projectsQuery.data ?? EMPTY_PROJECTS).map(toPickerProject),
    [projectsQuery.data],
  )
  const roleplayTemplates = useMemo<RoleplayTemplateOption[]>(
    () => (templatesQuery.data ?? []).map(toTemplateOption),
    [templatesQuery.data],
  )
  const project = useMemo(
    () => availableProjects.find((p) => p.id === selectedProjectId) ?? null,
    [availableProjects, selectedProjectId],
  )

  // --- Scenario tiers -----------------------------------------------------

  const selectedLlmCharacterIds = useMemo(
    () => selectedCharacters.filter((sc) => sc.controlledBy === 'llm').map((sc) => sc.character.id),
    [selectedCharacters],
  )
  const groupCharacterIdsKey = useMemo(() => [...selectedLlmCharacterIds].sort().join(','), [selectedLlmCharacterIds])

  const generalScenariosQueryOptions = {
    queryKey: queryKeys.scenarios.general(showArchivedScenarios),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<{ scenarios: ScenarioOption[] }>(withArchivedParam('/api/v1/scenarios', showArchivedScenarios), { signal }),
  }
  const projectScenariosQueryOptions = {
    queryKey: queryKeys.scenarios.project(selectedProjectId ?? '', showArchivedScenarios),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<{ scenarios: ScenarioOption[] }>(
        withArchivedParam(`/api/v1/projects/${selectedProjectId}/scenarios`, showArchivedScenarios),
        { signal },
      ),
  }
  const groupScenariosQueryOptions = {
    queryKey: queryKeys.scenarios.group(groupCharacterIdsKey, showArchivedScenarios),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<GroupScenariosResponse>(
        withArchivedParam(
          `/api/v1/groups?action=scenarios&characterIds=${encodeURIComponent(groupCharacterIdsKey)}`,
          showArchivedScenarios,
        ),
        { signal },
      ),
  }
  const generalScenariosQuery = useQuery({ ...generalScenariosQueryOptions, select: toScenarioOptions })
  const projectScenariosQuery = useQuery({
    ...projectScenariosQueryOptions,
    select: toScenarioOptions,
    enabled: Boolean(selectedProjectId),
  })
  const groupScenariosQuery = useQuery({
    ...groupScenariosQueryOptions,
    select: flattenGroupScenarios,
    enabled: groupCharacterIdsKey.length > 0,
  })
  const generalScenarios = generalScenariosQuery.data ?? EMPTY_SCENARIOS
  const projectScenarios = (selectedProjectId ? projectScenariosQuery.data : undefined) ?? EMPTY_SCENARIOS
  const groupScenarios = (groupCharacterIdsKey ? groupScenariosQuery.data : undefined) ?? EMPTY_GROUP_SCENARIOS

  const refetchScenarioTiers = useCallback(async (): Promise<RefetchedScenarioTiers> => {
    const read = async <T, R>(
      opts: { queryKey: readonly unknown[]; queryFn: (ctx: { signal: AbortSignal }) => Promise<T> },
      pick: (data: T) => R,
    ): Promise<R | null> => {
      try {
        const data = await queryClient.fetchQuery({ ...opts, staleTime: 0 })
        return pick(data)
      } catch (error) {
        console.warn('[useNewChat] Scenario tier refetch failed', {
          queryKey: opts.queryKey,
          error: getErrorMessage(error),
        })
        return null
      }
    }
    const [general, projectTier, group] = await Promise.all([
      read(generalScenariosQueryOptions, toScenarioOptions),
      selectedProjectId ? read(projectScenariosQueryOptions, toScenarioOptions) : Promise.resolve(null),
      groupCharacterIdsKey ? read(groupScenariosQueryOptions, flattenGroupScenarios) : Promise.resolve(null),
    ])
    return { general, project: projectTier, group }
    // The option objects are rebuilt each render from the three values below.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the scenario query option objects are rebuilt each render from the listed values, which are the real inputs
  }, [queryClient, showArchivedScenarios, selectedProjectId, groupCharacterIdsKey])

  // --- The casting defaults ------------------------------------------------

  const castingDefaultsQuery = useCastingDefaults({
    selectedCharacters,
    projectId: selectedProjectId,
    continuationFromChatId: continuationFromChatId ?? null,
    chatType: autonomousEnabled ? 'autonomous' : 'salon',
  })
  const defaults = selectedCharacters.length > 0 ? castingDefaultsQuery.data ?? null : null

  // A character's, project's or wardrobe's change can move a default (a new
  // default scenario, a changed outfit); re-read rather than poll.
  const refreshCasting = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.casting.all })
  }, [queryClient])
  const refreshCharacters = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.characters.list() })
    refreshCasting()
  }, [queryClient, refreshCasting])
  const refreshProjects = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects.list() })
    refreshCasting()
  }, [queryClient, refreshCasting])
  useRealtimeTopic('characters', refreshCharacters)
  useRealtimeTopic('projects', refreshProjects)
  useRealtimeTopic('wardrobe', refreshCasting)

  // --- Seeding the cast (once, when the roster lands) ----------------------

  const castSeededRef = useRef(false)
  const referencePending = charactersQuery.isPending || profilesQuery.isPending
  const initialSelectedKey = (initialSelectedCharacterIds || []).join(',')
  const initialUserKey = (initialUserCharacterIds || []).join(',')
  const isContinuationSeed = Boolean(initialSelectedKey || initialUserKey)
  // The seat is chosen once, from the roster as it stands when the dialog
  // opens. A cached roster with a re-read in flight (a partner or "You play
  // this character" just changed on the character page) is waited out, or the
  // seed would latch the old answer.
  const rosterSettling = charactersQuery.isFetching
  useEffect(() => {
    if (castSeededRef.current || referencePending || rosterSettling) return
    castSeededRef.current = true
    const seeded = seededCast({
      characters,
      profiles,
      selectedIds: initialSelectedKey ? initialSelectedKey.split(',') : [],
      playedIds: initialUserKey ? initialUserKey.split(',') : [],
      characterId: initialCharacterId,
      autonomous: initialAutonomous,
    })
    if (!isContinuationSeed && initialCharacterId && seeded.length === 0) {
      console.warn('[useNewChat] Seed character not in the roster', { initialCharacterId })
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a one-time seed from the asynchronously loaded roster, latched by castSeededRef
    if (seeded.length > 0) setSelectedCharacters(seeded)
    setCastSeeded(true)
  }, [referencePending, rosterSettling, characters, profiles, initialSelectedKey, initialUserKey, isContinuationSeed, initialCharacterId, initialAutonomous])

  // The default seat rule (`default-seat.ts`) for a cast changed by hand. It
  // fires once per (cast, mode, roster facts) key, so a seat the operator
  // unticked stays unticked until the cast or the mode changes, and it never
  // adds back a character the operator removed. A continuation brings its own
  // seats, so the rule stands aside there.
  const prevDefaultSeatKeyRef = useRef('')
  const prevCastIdsRef = useRef<string[]>([])
  const dismissedIdsRef = useRef(new Set<string>())
  useEffect(() => {
    if (!castSeeded) return
    const currentIds = selectedCharacters.map((sc) => sc.character.id)
    for (const gone of prevCastIdsRef.current) {
      if (!currentIds.includes(gone)) dismissedIdsRef.current.add(gone)
    }
    prevCastIdsRef.current = currentIds
    const key = defaultSeatKey(selectedCharacters, characters, autonomousEnabled)
    if (key === prevDefaultSeatKeyRef.current) return
    prevDefaultSeatKeyRef.current = key
    if (autonomousEnabled || isContinuationSeed) return
    if (selectedCharacters.some((sc) => sc.controlledBy === 'user')) return
    const plan = defaultSeatPlan(selectedCharacters, characters, dismissedIdsRef.current)
    if (!plan) return
    console.debug('[useNewChat] Applying the default seat', {
      kind: plan.kind,
      characterIds: plan.kind === 'tick' ? plan.characterIds : [plan.character.id],
    })
    setSelectedCharacters((prev) =>
      prev.some((sc) => sc.controlledBy === 'user') ? prev : applyDefaultSeatPlan(prev, plan, profiles))
  }, [castSeeded, selectedCharacters, characters, autonomousEnabled, isContinuationSeed, profiles])

  // --- The mode and the ticks ---------------------------------------------

  // Who was ticked when the operator switched to an autonomous room, for the
  // life of the dialog: switching back ticks them again.
  const rememberedPlayedIdsRef = useRef<string[]>([])
  const setAutonomousEnabled = useCallback(
    (enabled: boolean) => {
      if (enabled === autonomousEnabled) return
      if (enabled) {
        const played = selectedCharacters.filter((sc) => sc.controlledBy === 'user').map((sc) => sc.character.id)
        if (played.length > 0) rememberedPlayedIdsRef.current = played
        setSelectedCharacters((prev) => castForRoom(prev, profiles))
      } else {
        setSelectedCharacters((prev) => castWithPlayed(prev, rememberedPlayedIdsRef.current, profiles))
      }
      console.debug('[useNewChat] Mode switched', { autonomous: enabled })
      setAutonomousEnabledState(enabled)
    },
    [autonomousEnabled, selectedCharacters, profiles],
  )

  const setSeatPlayed = useCallback(
    (characterId: string, played: boolean) => {
      setSelectedCharacters((prev) => castWithSeatPlayed(prev, characterId, played, profiles))
    },
    [profiles],
  )

  const blocker = newChatBlocker(selectedCharacters, autonomousEnabled, profiles)

  // --- defaults ⊕ overrides ----------------------------------------------

  const autonomousSettingsHint = useMemo(() => toAutonomousSettingsHint(chatSettings), [chatSettings])
  const conciergeOnDuty = chatSettings?.conciergeSettings?.enabled !== false
  const conciergeDefaultState: ConciergeState = conciergeStateByDefault(defaults)
  const defaultRoleplayTemplateId = defaults?.roleplayTemplateId ?? null

  const state = useMemo<NewChatFormState>(
    () => newChatFormState(overrides, defaults, autonomousEnabled),
    [overrides, defaults, autonomousEnabled],
  )

  const hasTypedWork = hasTypedNewChatWork(state, options.initialTimestampConfig ?? defaults?.timestampConfig ?? null)

  const handleCastChanged = useCallback(() => {
    setOverrides(withoutCharacterScenario)
  }, [])

  // --- Create ----------------------------------------------------------------

  const createMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<{ chat: { id: string } }>('/api/v1/chats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
  })

  const handleCreateChat = async (): Promise<{ chatId: string } | null> => {
    if (blocker) {
      console.warn('[useNewChat] Start refused by the dialog\'s rules', { blocker })
      return null
    }

    const body = createChatRequest({
      selectedCharacters,
      projectId: selectedProjectId,
      continuationFromChatId,
      autonomous: autonomousEnabled,
      overrides,
    })

    try {
      const data = await createMutation.mutateAsync(body)
      if (autonomousEnabled) {
        showSuccessToast('Autonomous room created!')
        navigate(settingsCardHref('autonomous-rooms'))
      } else {
        showSuccessToast(continuationFromChatId ? 'Conversation continued in a new chat!' : 'Chat created!')
        // In the workspace this opens the new chat as a tab in place; the
        // Salon runs the opening when it opens a chat that has not had one.
        navigate(`/salon/${data.chat.id}`)
      }
      return { chatId: data.chat.id }
    } catch (err) {
      const msg = apiErrorMessage(err, 'Failed to create chat')
      showErrorToast(msg)
      console.error('[useNewChat] Failed to create chat', { error: msg })
      return null
    }
  }

  return {
    loading: referencePending || !castSeeded,
    creating: createMutation.isPending,
    characters,
    profiles,
    imageProfiles,
    project,
    projectScenarios,
    generalScenarios,
    groupScenarios,
    roleplayTemplates,
    availableProjects,
    selectedProjectId,
    setSelectedProjectId,
    showArchivedScenarios,
    setShowArchivedScenarios,
    refetchScenarioTiers,
    defaults,
    defaultRoleplayTemplateId,
    conciergeDefaultState,
    conciergeOnDuty,
    outfitModes: defaults?.outfitModes ?? EMPTY_MODES,
    previousOutfitSummary: defaults?.previousOutfits ?? null,
    disguiseModes: defaults?.disguiseModes ?? EMPTY_DISGUISE_MODES,
    previousDisguises: defaults?.previousDisguises ?? null,
    autonomousSettingsHint,
    continuationFromChatId: continuationFromChatId ?? null,
    selectedCharacters,
    setSelectedCharacters,
    state,
    overrides,
    setOverrides,
    setAutonomousEnabled,
    setSeatPlayed,
    castSeeded,
    blocker,
    handleCastChanged,
    hasTypedWork,
    handleCreateChat,
  }
}
