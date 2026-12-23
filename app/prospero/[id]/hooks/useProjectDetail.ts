'use client'

/**
 * useProjectDetail Hook
 *
 * The project record from the query cache, the page's two text drafts, and
 * the writes. The header (name, description) and the instructions editor are
 * separate drafts and each saves only its own fields; a refetch — a tab
 * switch back, a roster change, a realtime `projects` hint — never overwrites
 * a draft the user has edited (#170, `useDraft`).
 *
 * @module app/prospero/[id]/hooks/useProjectDetail
 */

import { useCallback, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useDraft, type SetDraft } from '@/lib/hooks/use-draft'
import { glyphSvgRefusal } from '@/components/ui/glyph-editor'
import {
  PROJECT_SETTING_SAVES,
  projectHeaderPatch,
  type ProjectPatch,
  type ProjectSettingSave,
} from '@/lib/projects/project-page'
import type { Project, HeaderDraft, BackgroundDisplayMode } from '../types'

interface UseProjectDetailReturn {
  project: Project | null
  loading: boolean
  error: string | null
  /** Header draft (name, description, icon) — saved by `handleSaveHeader`. */
  headerDraft: HeaderDraft
  setHeaderDraft: SetDraft<HeaderDraft>
  /** The server's refusal of the icon's SVG on the last save, if that is why it failed. */
  headerSvgError: string | null
  /** Instructions draft — saved by `handleSaveInstructions`. */
  instructionsDraft: string
  setInstructionsDraft: SetDraft<string>
  instructionsDirty: boolean
  isEditing: boolean
  startEditing: () => void
  cancelEditing: () => void
  /** Re-read the project. Drafts with edits are kept. */
  fetchProject: () => Promise<void>
  handleSaveHeader: () => Promise<void>
  handleSaveInstructions: () => Promise<void>
  handleToggleAllowAnyCharacter: () => Promise<void>
  handleSaveAgentMode: (enabled: boolean | null) => Promise<void>
  handleSaveAnswerConfirmationOverride: (value: 'ON' | 'OFF' | null) => Promise<void>
  handleSaveAvatarGeneration: (enabled: boolean | null) => Promise<void>
  handleSaveDefaultImageProfile: (profileId: string | null) => Promise<void>
  handleSaveBrahmaConnectionProfile: (profileId: string | null) => Promise<void>
  handleSaveWebSearchProvider: (providerName: string | null) => Promise<void>
  handleSaveDefaultRoleplayTemplate: (templateId: string | null) => Promise<void>
  handleSaveBackgroundDisplayMode: (mode: BackgroundDisplayMode) => Promise<void>
  handleSaveAlertCharactersOfLanternImages: (enabled: boolean | null) => Promise<void>
  handleAddCharacter: (characterId: string) => Promise<void>
  handleRemoveCharacter: (characterId: string) => Promise<void>
}

export function useProjectDetail(projectId: string): UseProjectDetailReturn {
  const queryClient = useQueryClient()
  const detailKey = queryKeys.projects.detail(projectId)

  const query = useQuery({
    queryKey: detailKey,
    queryFn: ({ signal }) => apiFetch<{ project: Project }>(`/api/v1/projects/${projectId}`, { signal }),
    select: (data) => data.project,
  })
  const project = query.data ?? null

  const serverHeader = useMemo<HeaderDraft>(
    () => ({
      name: project?.name ?? '',
      description: project?.description ?? '',
      icon: project?.icon ?? '',
      iconSvg: project?.iconSvg ?? '',
    }),
    [project?.name, project?.description, project?.icon, project?.iconSvg],
  )
  const [headerDraft, setHeaderDraft, header] = useDraft(serverHeader)
  const [instructionsDraft, setInstructionsDraft, instructions] = useDraft(project?.instructions ?? '')
  const [isEditing, setIsEditing] = useState(false)

  const putMutation = useMutation({
    mutationFn: (patch: ProjectPatch) =>
      apiFetch<{ project: Project }>(`/api/v1/projects/${projectId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(detailKey, data)
      // Names, colours and counts appear in every project list.
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects.lists })
    },
  })
  const { mutateAsync: putProject } = putMutation

  /** Save `patch`; toast the outcome. Resolves true on success. */
  const save = useCallback(
    async (patch: ProjectPatch, success: string | ((p: Project) => string), failure: string): Promise<boolean> => {
      try {
        const data = await putProject(patch)
        showSuccessToast(typeof success === 'function' ? success(data.project) : success)
        return true
      } catch (err) {
        const message = apiErrorMessage(err, failure)
        console.error('useProjectDetail: save error', { projectId, fields: Object.keys(patch), message })
        showErrorToast(message)
        return false
      }
    },
    [putProject, projectId],
  )

  const fetchProject = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: detailKey })
  }, [queryClient, detailKey])

  const startEditing = useCallback(() => setIsEditing(true), [])
  const cancelEditing = useCallback(() => {
    header.reset()
    setIsEditing(false)
  }, [header])

  const handleSaveHeader = useCallback(async () => {
    const ok = await save(
      projectHeaderPatch(headerDraft),
      'Project updated!',
      'Failed to update project',
    )
    if (ok) setIsEditing(false)
  }, [save, headerDraft])

  const handleSaveInstructions = useCallback(async () => {
    await save({ instructions: instructionsDraft || null }, 'Project instructions saved', 'Failed to save the instructions')
  }, [save, instructionsDraft])

  const saveSetting = useCallback(async ({ patch, success, failure }: ProjectSettingSave) => {
    await save(patch, success, failure)
  }, [save])

  const handleToggleAllowAnyCharacter = useCallback(async () => {
    if (!project) return
    await saveSetting(PROJECT_SETTING_SAVES.allowAnyCharacter(!project.allowAnyCharacter))
  }, [project, saveSetting])

  const handleSaveAgentMode = useCallback(
    (enabled: boolean | null) => saveSetting(PROJECT_SETTING_SAVES.agentMode(enabled)),
    [saveSetting],
  )

  const handleSaveAnswerConfirmationOverride = useCallback(
    (value: 'ON' | 'OFF' | null) => saveSetting(PROJECT_SETTING_SAVES.answerConfirmation(value)),
    [saveSetting],
  )

  const handleSaveBrahmaConnectionProfile = useCallback(
    (profileId: string | null) => saveSetting(PROJECT_SETTING_SAVES.brahmaConnectionProfile(profileId)),
    [saveSetting],
  )

  const handleSaveWebSearchProvider = useCallback(
    (providerName: string | null) => saveSetting(PROJECT_SETTING_SAVES.webSearchProvider(providerName)),
    [saveSetting],
  )

  const handleSaveAvatarGeneration = useCallback(
    (enabled: boolean | null) => saveSetting(PROJECT_SETTING_SAVES.avatarGeneration(enabled)),
    [saveSetting],
  )

  const handleSaveDefaultImageProfile = useCallback(
    (profileId: string | null) => saveSetting(PROJECT_SETTING_SAVES.defaultImageProfile(profileId)),
    [saveSetting],
  )

  const handleSaveDefaultRoleplayTemplate = useCallback(
    (templateId: string | null) => saveSetting(PROJECT_SETTING_SAVES.defaultRoleplayTemplate(templateId)),
    [saveSetting],
  )

  const handleSaveAlertCharactersOfLanternImages = useCallback(
    (enabled: boolean | null) => saveSetting(PROJECT_SETTING_SAVES.alertCharactersOfLanternImages(enabled)),
    [saveSetting],
  )

  const handleSaveBackgroundDisplayMode = useCallback(
    (mode: BackgroundDisplayMode) => saveSetting(PROJECT_SETTING_SAVES.backgroundDisplayMode(mode)),
    [saveSetting],
  )

  const rosterAction = useCallback(
    async (action: 'add-character' | 'remove-character', characterId: string, success: string, failure: string) => {
      try {
        await apiFetch(`/api/v1/projects/${projectId}?action=${action}`, {
          method: action === 'add-character' ? 'POST' : 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ characterId }),
        })
        await fetchProject()
        showSuccessToast(success)
      } catch (err) {
        const message = apiErrorMessage(err, failure)
        console.error('useProjectDetail: roster error', { projectId, action, message })
        showErrorToast(message)
      }
    },
    [projectId, fetchProject],
  )

  const handleAddCharacter = useCallback(
    (characterId: string) =>
      rosterAction('add-character', characterId, 'Character added to the roster', 'Failed to add character'),
    [rosterAction],
  )
  const handleRemoveCharacter = useCallback(
    (characterId: string) =>
      rosterAction('remove-character', characterId, 'Character removed from the roster', 'Failed to remove character'),
    [rosterAction],
  )

  return {
    project,
    loading: query.isPending,
    error: query.error ? apiErrorMessage(query.error, 'Failed to load project') : null,
    headerDraft,
    setHeaderDraft,
    headerSvgError: glyphSvgRefusal(putMutation.error),
    instructionsDraft,
    setInstructionsDraft,
    instructionsDirty: instructions.dirty,
    isEditing,
    startEditing,
    cancelEditing,
    fetchProject,
    handleSaveHeader,
    handleSaveInstructions,
    handleToggleAllowAnyCharacter,
    handleSaveAgentMode,
    handleSaveAnswerConfirmationOverride,
    handleSaveAvatarGeneration,
    handleSaveDefaultImageProfile,
    handleSaveBrahmaConnectionProfile,
    handleSaveWebSearchProvider,
    handleSaveDefaultRoleplayTemplate,
    handleSaveBackgroundDisplayMode,
    handleSaveAlertCharactersOfLanternImages,
    handleAddCharacter,
    handleRemoveCharacter,
  }
}
