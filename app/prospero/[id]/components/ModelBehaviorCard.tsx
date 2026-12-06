'use client'

/**
 * Model Behavior Card
 *
 * Card displaying agent mode and default tool settings for a project.
 */

import { useId, useState, useCallback, useMemo } from 'react'
import type { Project } from '../types'
import { ProjectToolSettingsModal } from '@/components/tools/tool-settings'
import { CollapsibleCard } from '@/components/ui/CollapsibleCard'
import { Icon } from '@/components/ui/icon'
import { useRoleplayTemplatesQuery } from '@/lib/hooks/use-profiles'
import type { RoleplayTemplate } from '@/lib/schemas/template.types'
import { InlineBrahmaProfileSelect } from '@/components/brahma-console/InlineBrahmaProfileSelect'
import { WebSearchProviderSelect } from '@/components/web-search/WebSearchProviderSelect'

const EMPTY_TEMPLATES: RoleplayTemplate[] = []

interface ModelBehaviorCardProps {
  project: Project
  onAgentModeChange: (enabled: boolean | null) => void
  onAnswerConfirmationOverrideChange: (value: 'ON' | 'OFF' | null) => void
  onDefaultRoleplayTemplateChange: (templateId: string | null) => void
  onBrahmaConnectionProfileChange: (profileId: string | null) => void
  onWebSearchProviderChange: (providerName: string | null) => void
  expanded: boolean
  onToggle: () => void
  onProjectUpdate?: () => void
}


export function ModelBehaviorCard({
  project,
  onAgentModeChange,
  onAnswerConfirmationOverrideChange,
  onDefaultRoleplayTemplateChange,
  onBrahmaConnectionProfileChange,
  onWebSearchProviderChange,
  expanded,
  onToggle,
  onProjectUpdate,
}: ModelBehaviorCardProps) {
  const fieldId = useId()
  const [showToolSettingsModal, setShowToolSettingsModal] = useState(false)
  const [localDisabledTools, setLocalDisabledTools] = useState<string[]>(project.defaultDisabledTools || [])
  const [localDisabledToolGroups, setLocalDisabledToolGroups] = useState<string[]>(project.defaultDisabledToolGroups || [])

  const { data: roleplayTemplates = EMPTY_TEMPLATES } = useRoleplayTemplatesQuery<RoleplayTemplate>()

  const toolSummary = useMemo(() => {
    const toolCount = localDisabledTools.length
    const groupCount = localDisabledToolGroups.length
    if (toolCount === 0 && groupCount === 0) {
      return 'All tools enabled'
    }
    const parts: string[] = []
    if (toolCount > 0) {
      parts.push(`${toolCount} tool${toolCount !== 1 ? 's' : ''} disabled`)
    }
    if (groupCount > 0) {
      parts.push(`${groupCount} group${groupCount !== 1 ? 's' : ''} disabled`)
    }
    return parts.join(', ')
  }, [localDisabledTools, localDisabledToolGroups])

  const handleToolSettingsSuccess = useCallback((newDisabledTools: string[], newDisabledToolGroups: string[]) => {
    setLocalDisabledTools(newDisabledTools)
    setLocalDisabledToolGroups(newDisabledToolGroups)
    onProjectUpdate?.()
  }, [onProjectUpdate])

  return (
    <>
      <CollapsibleCard
        icon={<Icon name="cpu" className="w-5 h-5 qt-text-primary" />}
        title="Model Behavior"
        description="Agent mode, roleplay template, inline Brahma, web search & tool defaults"
        isOpen={expanded}
        onOpenChange={() => onToggle()}
      >
        <div className="space-y-4">
          {/* Agent Mode Setting */}
          <div className="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 id={`${fieldId}-f0`} className="qt-label qt-text mb-1">Agent Mode</h4>
            <p className="qt-text-xs qt-text-secondary mb-2">
              Default agent mode for chats in this project. Agent mode allows iterative tool use with self-correction.
            </p>
            <select
              aria-labelledby={`${fieldId}-f0`}
              value={project.defaultAgentModeEnabled === null || project.defaultAgentModeEnabled === undefined ? 'inherit' : project.defaultAgentModeEnabled ? 'enabled' : 'disabled'}
              onChange={(e) => {
                const value = e.target.value
                onAgentModeChange(value === 'inherit' ? null : value === 'enabled')
              }}
              className="qt-input w-full max-w-xs"
            >
              <option value="inherit">Inherit from global/character</option>
              <option value="enabled">Enabled by default</option>
              <option value="disabled">Disabled by default</option>
            </select>
          </div>

          {/* Answer Confirmation */}
          <div className="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 id={`${fieldId}-f1`} className="qt-label qt-text mb-1">Answer Confirmation</h4>
            <p className="qt-text-xs qt-text-secondary mb-2">
              Vet looked-up answers in this project&apos;s chats against what the character actually knew this turn. On enables it for every chat here; individual chats may still overrule.
            </p>
            <select
              aria-labelledby={`${fieldId}-f1`}
              value={project.answerConfirmationOverride ?? 'inherit'}
              onChange={(e) => {
                const value = e.target.value
                onAnswerConfirmationOverrideChange(value === 'inherit' ? null : (value as 'ON' | 'OFF'))
              }}
              className="qt-input w-full max-w-xs"
            >
              <option value="inherit">Inherit from global</option>
              <option value="ON">Enabled by default</option>
              <option value="OFF">Disabled by default</option>
            </select>
          </div>

          {/* Default Roleplay Template */}
          <div className="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 id={`${fieldId}-f2`} className="qt-label qt-text mb-1">Default Roleplay Template</h4>
            <p className="qt-text-xs qt-text-secondary mb-2">
              The roleplay template applied to new chats started in this project. Leave on inherit to use your global default.
            </p>
            <select
              aria-labelledby={`${fieldId}-f2`}
              value={project.defaultRoleplayTemplateId || ''}
              onChange={(e) => onDefaultRoleplayTemplateChange(e.target.value || null)}
              className="qt-input w-full max-w-xs"
            >
              <option value="">Inherit from global default</option>
              {roleplayTemplates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>

          {/* Inline Brahma engine */}
          <div className="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 id={`${fieldId}-f3`} className="qt-label qt-text mb-1">Inline Brahma Engine</h4>
            <p className="qt-text-xs qt-text-secondary mb-2">
              The connection profile Brahma consults on when summoned with <code>@Brahma:</code> or <code>@Brahma?</code> in this project&apos;s chats. Leave on inherit to use the engine named under Settings &rarr; Games &amp; Tools &rarr; Brahma Console.
            </p>
            <InlineBrahmaProfileSelect
              ariaLabelledBy={`${fieldId}-f3`}
              value={project.brahmaConnectionProfileId ?? null}
              onChange={onBrahmaConnectionProfileChange}
              inheritLabel="Inherit from global setting"
              className="qt-input w-full max-w-xs"
            />
          </div>

          {/* Web search provider */}
          <div className="p-3 rounded-lg qt-border qt-bg-surface">
            <h4 id={`${fieldId}-f4`} className="qt-label qt-text mb-1">Web Search Provider</h4>
            <p className="qt-text-xs qt-text-secondary mb-2">
              The wire service the <code>search_web</code> tool sends its queries through in this project&apos;s chats. A chat may name its own; leave on inherit to use the one named under Settings &rarr; Games &amp; Tools &rarr; Web Search Provider. Should it lack a key or fail, the next in line is tried. A profile&apos;s native web search ignores this.
            </p>
            <WebSearchProviderSelect
              ariaLabelledBy={`${fieldId}-f4`}
              value={project.webSearchProviderName ?? null}
              onChange={onWebSearchProviderChange}
              inheritLabel="Inherit from global setting"
              className="qt-input w-full max-w-xs"
            />
          </div>

          {/* Default Tool Settings */}
          <div className="flex items-center justify-between p-3 rounded-lg qt-border qt-bg-surface">
            <div>
              <h4 className="qt-label qt-text">Default Tool Settings</h4>
              <p className="qt-text-xs qt-text-secondary">
                {toolSummary}
              </p>
            </div>
            <button
              onClick={() => setShowToolSettingsModal(true)}
              className="qt-button qt-button-secondary qt-button-sm"
            >
              Configure
            </button>
          </div>
        </div>
      </CollapsibleCard>

      {/* Tool Settings Modal */}
      <ProjectToolSettingsModal
        isOpen={showToolSettingsModal}
        onClose={() => setShowToolSettingsModal(false)}
        projectId={project.id}
        disabledTools={localDisabledTools}
        disabledToolGroups={localDisabledToolGroups}
        onSuccess={handleToolSettingsSuccess}
      />
    </>
  )
}
