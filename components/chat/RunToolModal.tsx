'use client'

/**
 * Run Tool Modal
 *
 * Two-phase modal for user-initiated tool execution:
 * Phase 1: Tool selection from available tools list
 * Phase 2: Parameter form + execute button
 *
 * For a built-in tool the form's fields are filled from lists wherever the
 * house knows what a field may be — the character's own objects, the others
 * at the table, the letters in a postbox, the files in a store. The server
 * resolves them for the character the tool runs as
 * (`?action=run-tool-choices`); choosing another character asks again, and
 * so does changing a field another list depends on.
 */

import { useState, useEffect, useCallback, useMemo, useId, useRef, useLayoutEffect } from 'react'
import { BaseModal } from '@/components/ui/BaseModal'
import { AgentRunLog } from '@/components/agent-stream/AgentRunLog'
import { Icon } from '@/components/ui/icon'
import JsonSchemaForm from '@/components/chat/JsonSchemaForm'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { showErrorToast } from '@/lib/toast'
import { apiFetch, apiErrorMessage, ApiFetchError } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { runBuiltInTool, cleanArgs } from '@/components/chat/run-tool-request'
import { buildArguments, schemaDefaults, type ObjectSchema } from '@/components/chat/run-tool/schema-model'
import type { ToolFormChoices } from '@/lib/tools/operator-form/types'
import { toolFormFields, toolFormLabels } from '@/lib/tools/operator-form/fields'
import type { AvailableTool, ToolListResponse } from '@/lib/api/contract/responses/tools'
import type { Participant } from '@/components/chat/types'
import { Spinner } from '@/components/ui/Spinner'

interface RunToolModalProps {
  isOpen: boolean
  onClose: () => void
  chatId: string
  /** Chat participants for character context selection */
  participants: Participant[]
  /** Called after successful tool execution so the chat can refresh */
  onToolExecuted: () => void
  /**
   * Open straight onto this tool's form (the composer's `/<tool id>` command).
   * Re-applied on every open — the nonce changes with each request, so picking
   * the same command twice in a row re-selects.
   */
  initialTool?: { toolId: string; nonce: number } | null
}

/** Category display info */
const CATEGORY_INFO: Record<string, { label: string; icon: string }> = {
  media: { label: 'Media', icon: '🎨' },
  memory: { label: 'Memory', icon: '🧠' },
  search: { label: 'Search', icon: '🔍' },
  project: { label: 'Project', icon: '📋' },
  files: { label: 'Files', icon: '📁' },
  help: { label: 'Help', icon: '📖' },
  utility: { label: 'Utility', icon: '🔧' },
  pascal: { label: "Pascal's Custom Tools", icon: '🎲' },
  shell: { label: 'Shell', icon: '💻' },
  plugin: { label: 'Plugin', icon: '🔌' },
  wardrobe: { label: 'Wardrobe', icon: '👗' },
  inventory: { label: 'Inventory', icon: '🎒' },
  documents: { label: 'Documents', icon: '📄' },
  photos: { label: 'Photos', icon: '🖼️' },
  log: { label: 'Log', icon: '📓' },
}

const NO_CHOICES: ToolFormChoices = {}
const NOTHING_PENDING: ReadonlySet<string> = new Set()

/** The tool's parameters as an object schema, or null when it declares none. */
function parameterSchema(tool: AvailableTool | null): ObjectSchema | null {
  const params = tool?.parameters as { properties?: unknown } | undefined
  if (!params || typeof params !== 'object' || !params.properties || typeof params.properties !== 'object') return null
  return Object.keys(params.properties as Record<string, unknown>).length > 0 ? (params as ObjectSchema) : null
}

export default function RunToolModal({
  isOpen,
  onClose,
  chatId,
  participants,
  onToolExecuted,
  initialTool = null,
}: RunToolModalProps) {
  const id = useId()
  const queryClient = useQueryClient()
  const [tools, setTools] = useState<AvailableTool[]>([])
  const [loading, setLoading] = useState(false)
  const [selectedTool, setSelectedTool] = useState<AvailableTool | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [formValues, setFormValues] = useState<Record<string, unknown>>({})
  const [formValid, setFormValid] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [selectedCharacterId, setSelectedCharacterId] = useState<string | null>(null)
  const [isPrivate, setIsPrivate] = useState(false)

  // Active character participants for the character selector
  const activeCharacters = useMemo(() =>
    participants.filter(p => p.type === 'CHARACTER' && p.isActive && !p.removedAt),
    [participants]
  )

  // Stable identifier for the default character (avoids array ref in useEffect deps).
  // The enriched participant doesn't expose a top-level characterId, only `character.id`.
  const defaultCharacterId = activeCharacters[0]?.character?.id || null
  // Read through a ref so a roster change while open never re-runs the reset (#291)
  const defaultCharacterIdRef = useRef(defaultCharacterId)
  useLayoutEffect(() => {
    defaultCharacterIdRef.current = defaultCharacterId
  }, [defaultCharacterId])
  const activeCharacterIds = useMemo(
    () => activeCharacters.map(p => p.character?.id).filter((v): v is string => Boolean(v)),
    [activeCharacters]
  )

  const handleSelectTool = useCallback((tool: AvailableTool) => {
    if (tool.available === false) return
    setSelectedTool(tool)
    // Pre-populate defaults from schema
    const schema = parameterSchema(tool)
    setFormValues(schema ? schemaDefaults(schema) : {})
    setFormValid(false)
  }, [])

  const requestedToolId = initialTool?.toolId ?? null
  const requestNonce = initialTool?.nonce ?? 0

  // Fetch tools when modal opens and reset form state
  useEffect(() => {
    if (!isOpen) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- modal reset on open + data fetch; parent renders unconditionally
    setLoading(true)
    setSelectedTool(null)
    setSearchQuery('')
    setFormValues({})
    setSelectedCharacterId(defaultCharacterIdRef.current)
    setIsPrivate(false)

    // Fresh on every open (staleTime 0), through the same cache entry the
    // composer's `/` menu reads.
    queryClient
      .fetchQuery({
        queryKey: queryKeys.tools.byChat(chatId),
        queryFn: ({ signal }) =>
          apiFetch<ToolListResponse>(`/api/v1/tools?chatId=${chatId}&includeSchemas=true`, { signal }),
        staleTime: 0,
      })
      .then(data => {
        if (data.tools) {
          // Filter to only user-invocable tools
          const invocable = data.tools.filter(t => t.userInvocable !== false)
          setTools(invocable)
          if (requestedToolId) {
            const requested = invocable.find(t => t.id === requestedToolId)
            if (!requested) {
              showErrorToast(`No tool named "${requestedToolId}" is available in this chat`)
            } else if (requested.available === false) {
              showErrorToast(requested.unavailableReason || `"${requested.name}" is not available in this chat`)
            } else {
              handleSelectTool(requested)
            }
          }
        }
      })
      .catch(err => {
        // A refusal that answered in JSON has always left the list as it was,
        // without a toast; only an unreadable or unreachable answer says so.
        if (err instanceof ApiFetchError && err.info !== undefined) return
        console.error('Failed to load tools:', err)
        showErrorToast('Failed to load available tools')
      })
      .finally(() => setLoading(false))
  }, [isOpen, chatId, requestedToolId, requestNonce, handleSelectTool, queryClient])

  // Keep the speaker valid as the roster changes: fill it when unset, or when
  // the chosen character is no longer active. A still-active pick is left alone.
  useEffect(() => {
    if (!isOpen) return
     
    setSelectedCharacterId(prev =>
      prev && activeCharacterIds.includes(prev) ? prev : defaultCharacterIdRef.current
    )
  }, [isOpen, activeCharacterIds])

  const handleBack = useCallback(() => {
    setSelectedTool(null)
    setFormValues({})
    setFormValid(false)
  }, [])

  const schema = useMemo(() => parameterSchema(selectedTool), [selectedTool])
  // What a run would send: empty fields left out, per the form's own rules.
  const runArguments = useMemo(
    () => (schema ? buildArguments(schema, formValues) : cleanArgs(formValues)),
    [schema, formValues],
  )

  // The lists the house can offer for this tool's fields, for the character it
  // runs as. `deps` carries the values some list was computed from (the store
  // a file list is for), so changing one asks again — and nothing else does.
  const [dependsOn, setDependsOn] = useState<string[]>([])
  const deps = useMemo(() => {
    const picked: Record<string, unknown> = {}
    for (const key of dependsOn) if (formValues[key] !== undefined && formValues[key] !== '') picked[key] = formValues[key]
    return Object.keys(picked).length > 0 ? JSON.stringify(picked) : ''
  }, [dependsOn, formValues])
  // The fields of this tool the house keeps a list for (`fields.ts`), among those the schema declares.
  const listedPaths = useMemo(() => {
    if (!schema || selectedTool?.source !== 'built-in') return []
    return Object.keys(toolFormFields(selectedTool.id)).filter((path) => path.split(/[[.]/)[0] in schema.properties)
  }, [schema, selectedTool])
  const fieldLabels = useMemo(
    () => (selectedTool?.source === 'built-in' ? toolFormLabels(selectedTool.id) : undefined),
    [selectedTool],
  )
  const choicesToolId = isOpen && selectedTool && listedPaths.length > 0 ? selectedTool.id : null
  const choicesQuery = useQuery({
    queryKey: queryKeys.tools.choices(chatId, choicesToolId ?? '', selectedCharacterId, deps),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ action: 'run-tool-choices', tool: choicesToolId as string })
      if (selectedCharacterId) params.set('characterId', selectedCharacterId)
      if (deps) params.set('args', deps)
      const data = await apiFetch<{ fields?: ToolFormChoices }>(`/api/v1/chats/${chatId}?${params.toString()}`, { signal })
      return data?.fields ?? NO_CHOICES
    },
    enabled: choicesToolId !== null,
    // The lists are of this moment (what is carried, what is open); never reuse an old answer.
    staleTime: 0,
    gcTime: 0,
    // Keep the lists on screen while a dependent one reloads — but never another tool's or character's.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[3] === choicesToolId && previousQuery?.queryKey[4] === selectedCharacterId ? previous : undefined,
  })
  const choices = choicesToolId ? choicesQuery.data ?? NO_CHOICES : NO_CHOICES
  // Until the lists arrive, their fields say so rather than pose as text boxes.
  const pendingChoices = useMemo(
    () => (choicesToolId !== null && choicesQuery.isLoading ? new Set(listedPaths) : NOTHING_PENDING),
    [choicesToolId, choicesQuery.isLoading, listedPaths],
  )

  useEffect(() => {
    const next = Array.from(new Set(Object.values(choices).flatMap((c) => c.dependsOn ?? []))).sort()
    // eslint-disable-next-line react-hooks/set-state-in-effect -- derived from the server's answer; settles in one pass
    setDependsOn((prev) => (prev.length === next.length && prev.every((key, i) => key === next[i]) ? prev : next))
  }, [choices])

  const handleExecute = useCallback(async () => {
    if (!selectedTool) return
    setExecuting(true)

    try {
      await runBuiltInTool(chatId, {
        toolName: selectedTool.id,
        arguments: runArguments,
        characterId: selectedCharacterId,
        private: isPrivate,
      })

      onToolExecuted()
      onClose()
    } catch (err) {
      showErrorToast(apiErrorMessage(err, '') || 'Tool execution failed')
    } finally {
      setExecuting(false)
    }
  }, [selectedTool, runArguments, chatId, selectedCharacterId, isPrivate, onToolExecuted, onClose])

  // Group tools by category
  const filteredTools = tools.filter(t => {
    if (!searchQuery) return true
    const q = searchQuery.toLowerCase()
    return t.name.toLowerCase().includes(q) ||
      t.description.toLowerCase().includes(q) ||
      t.id.toLowerCase().includes(q)
  })

  const groupedTools = filteredTools.reduce<Record<string, AvailableTool[]>>((acc, tool) => {
    const cat = tool.category || 'other'
    if (!acc[cat]) acc[cat] = []
    acc[cat].push(tool)
    return acc
  }, {})

  // Check if the selected tool has a valid schema for the form
  const hasSchema = schema !== null

  const title = selectedTool
    ? `Run Tool: ${selectedTool.name}`
    : 'Run Tool'

  const footer = selectedTool ? (
    <div className="flex justify-between items-center w-full">
      <button
        type="button"
        onClick={handleBack}
        className="qt-button qt-button-secondary"
        disabled={executing}
      >
        Back
      </button>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onClose}
          className="qt-button qt-button-secondary"
          disabled={executing}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleExecute}
          className="qt-button qt-button-primary"
          disabled={executing || (hasSchema && !formValid)}
        >
          {executing ? (
            <span className="flex items-center gap-2">
              <Spinner className="h-4 w-4" />
              Running...
            </span>
          ) : 'Run Tool'}
        </button>
      </div>
    </div>
  ) : (
    <div className="flex justify-end">
      <button
        type="button"
        onClick={onClose}
        className="qt-button qt-button-secondary"
      >
        Cancel
      </button>
    </div>
  )

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      maxWidth="xl"
      showCloseButton
      footer={footer}
    >
      {/* `ask_carina` and a researching custom tool run a tool loop of their
          own; show its work while the run is out. */}
      {executing && <AgentRunLog scope={chatId} variant="header" />}
      {loading ? (
        <div className="qt-loading-state">
          <Spinner className="h-6 w-6 qt-text-secondary" />
        </div>
      ) : !selectedTool ? (
        /* Phase 1: Tool Selection */
        <div className="space-y-3">
          {/* Search bar */}
          <div className="relative">
            <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 qt-text-secondary" />
            <input
              aria-label="Search tools"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tools..."
              className="qt-input w-full pl-9 text-sm"
              autoFocus
            />
          </div>

          {/* Tool list grouped by category */}
          {Object.keys(groupedTools).length === 0 ? (
            <p className="text-sm qt-text-secondary text-center py-4">
              {searchQuery ? 'No tools match your search.' : 'No tools available.'}
            </p>
          ) : (
            Object.entries(groupedTools).map(([category, categoryTools]) => {
              const catInfo = CATEGORY_INFO[category] || { label: category.charAt(0).toUpperCase() + category.slice(1), icon: '⚙️' }
              return (
                <div key={category}>
                  <div className="text-xs font-semibold qt-text-secondary uppercase tracking-wide mb-1.5 flex items-center gap-1.5">
                    <span>{catInfo.icon}</span>
                    <span>{catInfo.label}</span>
                  </div>
                  <div className="space-y-1">
                    {categoryTools.map((tool) => {
                      const isUnavailable = tool.available === false
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          onClick={() => handleSelectTool(tool)}
                          disabled={isUnavailable}
                          className={`w-full text-left px-3 py-2 rounded-md text-sm transition-colors ${
                            isUnavailable
                              ? 'opacity-50 cursor-not-allowed qt-bg-surface'
                              : 'qt-bg-surface hover:qt-bg-surface-hover cursor-pointer'
                          }`}
                          title={isUnavailable ? tool.unavailableReason : tool.description}
                        >
                          <div className="font-medium qt-text">{tool.name}</div>
                          <div className="text-xs qt-text-secondary mt-0.5">
                            {isUnavailable ? (
                              <span className="qt-text-warning">{tool.unavailableReason}</span>
                            ) : (
                              tool.description
                            )}
                          </div>
                          {tool.source === 'plugin' && (
                            <span className="inline-block mt-1 text-[10px] px-1.5 py-0.5 rounded qt-bg-muted qt-text-secondary">
                              plugin{tool.pluginName ? `: ${tool.pluginName}` : ''}
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })
          )}
        </div>
      ) : (
        /* Phase 2: Parameter Form + Execute */
        <div className="space-y-4">
          {/* Tool description */}
          <div className="text-sm qt-text-secondary">
            {selectedTool.description}
          </div>

          {/* Character selector */}
          {activeCharacters.length > 0 && (
            <div className="border-t qt-border pt-3">
              <label htmlFor={`${id}-character`} className="block text-sm font-medium qt-text mb-1">Run as character</label>
              <p className="text-xs qt-text-secondary mb-1.5">
                The tool acts for this character: the lists below are theirs — their own objects, wardrobe, letters and reach.
              </p>
              <select
                id={`${id}-character`}
                className="qt-input w-full text-sm"
                value={selectedCharacterId || ''}
                onChange={(e) => {
                  setSelectedCharacterId(e.target.value || null)
                  // What was picked from the last character's lists is not this one's to use.
                  const listed = new Set(Object.keys(choices).map((path) => path.split(/[[.]/)[0]))
                  if (listed.size > 0) {
                    setFormValues((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !listed.has(key))))
                  }
                }}
              >
                {activeCharacters.map(p => (
                  <option key={p.id} value={p.character?.id || ''}>
                    {p.character?.name || 'Unknown'}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Private (whisper) toggle */}
          <div className="border-t qt-border pt-3">
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isPrivate}
                onChange={(e) => setIsPrivate(e.target.checked)}
                className="mt-0.5"
              />
              <div className="flex-1">
                <div className="text-sm font-medium qt-text">Private (whisper)</div>
                <div className="text-xs qt-text-secondary">
                  Excluded from every character&apos;s context — the run stays between
                  you and Prospero, and remains in your own view of the salon.
                </div>
              </div>
            </label>
          </div>

          {/* Parameter form */}
          {schema ? (
            <>
              <div className="border-t qt-border pt-3" aria-busy={pendingChoices.size > 0}>
                <h4 className="text-sm font-medium qt-text mb-3">Parameters</h4>
                <JsonSchemaForm
                  // A fresh form per tool: its row and filter state must not carry over.
                  key={selectedTool.id}
                  schema={schema}
                  values={formValues}
                  onChange={setFormValues}
                  onValidChange={setFormValid}
                  choices={choices}
                  pendingChoices={pendingChoices}
                  labels={fieldLabels}
                />
              </div>

              {/* JSON preview */}
              <details className="border-t qt-border pt-3">
                <summary className="text-xs qt-text-secondary cursor-pointer select-none">
                  Arguments preview {formValid ? '(valid)' : '(incomplete)'}
                </summary>
                <pre className="mt-2 text-xs qt-bg-muted p-2 rounded overflow-x-auto font-mono max-h-32">
                  {JSON.stringify(runArguments, null, 2)}
                </pre>
              </details>
            </>
          ) : (
            <p className="text-sm qt-text-secondary italic">
              This tool requires no parameters.
            </p>
          )}
        </div>
      )}
    </BaseModal>
  )
}
