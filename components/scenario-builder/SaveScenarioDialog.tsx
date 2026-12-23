'use client'

/**
 * Save as scenario… — files the Host's scene in one of the four scenario homes:
 * Quilltap General, a project, a group, or one character's own scenarios.
 * Posts to that tier's existing create endpoint; no new storage. A filename
 * collision comes back as a 400 and keeps the dialog open so the user can
 * rename.
 *
 * Which homes are offered depends on where the builder was opened. Beside a
 * chat's scenario box (`targets: 'cast'`) they are the ones that chat could
 * use: General, its project, its cast's groups, its cast. From a scenarios
 * shelf (`targets: 'everywhere'`) every home is offered — every project, every
 * group, every live character — with the shelf's own home preselected.
 */

import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import BaseModal from '@/components/ui/BaseModal'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useCharactersList } from '@/lib/hooks/use-characters-list'
import { useProjectsQuery } from '@/lib/hooks/use-projects'
import { useGroupsQuery } from '@/lib/hooks/use-groups'
import { showSuccessToast } from '@/lib/toast'
import {
  byName,
  saveSceneRequest,
  savedSceneTarget,
  shownSaveTarget,
  type NamedRow,
  type SaveScenarioTargetKey,
  type ScenarioBuilderCastMember,
} from '@/lib/ui/scenario/save-scene'
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'
import type { SavedScenarioTarget } from '@/lib/ui/scenario/saved-target'


export type { SaveScenarioTargetKey, SavedScenarioTarget, ScenarioBuilderCastMember }

interface SaveScenarioDialogProps {
  isOpen: boolean
  onClose: () => void
  /** The scene body to file. */
  body: string
  defaultName: string
  projectId?: string | null
  projectName?: string | null
  /** The cast — their groups and their own scenario lists are offered. */
  cast: ScenarioBuilderCastMember[]
  /** `cast` (default): the homes this chat could use. `everywhere`: every home there is. */
  targets?: 'cast' | 'everywhere'
  /** Preselected home; falls back to General when it is not on offer. */
  defaultTarget?: SaveScenarioTargetKey
  onSaved: (target: SavedScenarioTarget) => void
}

export function SaveScenarioDialog({
  isOpen,
  onClose,
  body,
  defaultName,
  projectId,
  projectName,
  cast,
  targets = 'cast',
  defaultTarget,
  onSaved,
}: SaveScenarioDialogProps) {
  const queryClient = useQueryClient()
  const everywhere = targets === 'everywhere'
  const [name, setName] = useState(defaultName)
  const [description, setDescription] = useState('')
  // Null until the user picks; until then the preselected home stands in (once
  // the lists that offer it have arrived).
  const [chosenTarget, setTarget] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const castKey = useMemo(() => cast.map((c) => c.id).sort().join(','), [cast])

  const { data: castGroupData } = useQuery({
    queryKey: queryKeys.groups.byCharacters(castKey),
    queryFn: ({ signal }) =>
      apiFetch<{ groups: NamedRow[] }>(
        `/api/v1/groups?characterIds=${encodeURIComponent(castKey)}`,
        { signal },
      ),
    enabled: isOpen && !everywhere && castKey.length > 0,
  })
  const { data: allGroupRows } = useGroupsQuery<NamedRow>({ enabled: isOpen && everywhere })
  const { data: projectData } = useProjectsQuery<NamedRow>({ enabled: isOpen && everywhere })
  // The list endpoint already leaves archived characters out: a tombstone takes no new scenarios.
  const { data: characterData } = useCharactersList<NamedRow>(undefined, { enabled: isOpen && everywhere })

  const projects: NamedRow[] = useMemo(() => {
    if (everywhere) return byName(projectData ?? [])
    return projectId ? [{ id: projectId, name: projectName || 'this project' }] : []
  }, [everywhere, projectData, projectId, projectName])
  const groups: NamedRow[] = useMemo(
    () => byName((everywhere ? allGroupRows : castGroupData?.groups) ?? []),
    [everywhere, allGroupRows, castGroupData],
  )
  const characters: NamedRow[] = useMemo(
    () => (everywhere ? byName(characterData ?? []) : cast),
    [everywhere, characterData, cast],
  )

  const target = useMemo(
    () => shownSaveTarget(chosenTarget, defaultTarget, { projects, groups, characters }),
    [chosenTarget, defaultTarget, projects, groups, characters],
  )

  const handleSave = async () => {
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('A scenario wants a name before it can be filed.')
      return
    }
    setSaving(true)
    setError(null)

    try {
      const request = saveSceneRequest(target, { name: trimmedName, description, body })
      if (!request) {
        setError('Choose where the scenario should live.')
        return
      }

      const res = await fetch(request.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request.payload),
      })
      const data = (await res.json().catch(() => ({}))) as {
        error?: string
        path?: string
        scenario?: { id?: string }
      }
      if (!res.ok) {
        setError(errorSentence(data) ?? `The scenario could not be filed (HTTP ${res.status}).`)
        return
      }

      const saved = savedSceneTarget(target, data, { name: trimmedName, body })

      await queryClient.invalidateQueries({ queryKey: queryKeys.scenarios.all })
      showSuccessToast(`“${trimmedName}” has been filed among the scenarios.`)
      if (saved) onSaved(saved)
      onClose()
    } catch (err) {
      setError(getErrorMessage(err, 'The scenario could not be filed.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={saving ? () => {} : onClose}
      title="File this scene as a scenario"
      maxWidth="md"
      closeOnClickOutside={false}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="qt-button-secondary">
            Cancel
          </button>
          <button type="button" onClick={handleSave} disabled={saving} className="qt-button-primary">
            {saving ? 'Filing…' : 'Save'}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div>
          <label htmlFor="save-scenario-name" className="qt-label mb-1 block">
            Name
          </label>
          <input
            id="save-scenario-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            disabled={saving}
            className="qt-input"
          />
        </div>
        <div>
          <label htmlFor="save-scenario-description" className="qt-label mb-1 block">
            Description (optional)
          </label>
          <input
            id="save-scenario-description"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
            disabled={saving || target.startsWith('character:')}
            className="qt-input"
          />
          {target.startsWith('character:') && (
            <p className="mt-1 text-xs qt-text-muted">
              A character&rsquo;s own scenarios keep a title and a body only.
            </p>
          )}
        </div>
        <div>
          <label htmlFor="save-scenario-target" className="qt-label mb-1 block">
            Where it lives
          </label>
          <select
            id="save-scenario-target"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            disabled={saving}
            className="qt-select"
          >
            <option value="general">Quilltap General</option>
            {projects.length > 0 && (
              <optgroup label="Projects">
                {projects.map((p) => (
                  <option key={p.id} value={`project:${p.id}`}>
                    Project: {p.name}
                  </option>
                ))}
              </optgroup>
            )}
            {groups.length > 0 && (
              <optgroup label="Groups">
                {groups.map((g) => (
                  <option key={g.id} value={`group:${g.id}`}>
                    Group: {g.name}
                  </option>
                ))}
              </optgroup>
            )}
            {characters.length > 0 && (
              <optgroup label="Characters">
                {characters.map((c) => (
                  <option key={c.id} value={`character:${c.id}`}>
                    {c.name}&rsquo;s scenarios
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        {error && (
          <p role="alert" className="text-sm qt-text-danger">
            {error}
          </p>
        )}
      </div>
    </BaseModal>
  )
}
