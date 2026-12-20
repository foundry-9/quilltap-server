import { forwardRef } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { SettingsCard, type SettingsCardBadge } from '@/components/ui/SettingsCard'
import { TagBadge } from '@/components/tags/tag-badge'
import { MissingApiKeyBadge } from '@/components/ui/MissingApiKeyBadge'
import { describeProfileAttachmentSupport } from '@/lib/llm/attachment-support'
import { getModelCapability } from '@/lib/llm/model-capability'
import { getModelClass } from '@/lib/llm/model-classes'
import { formatTokenCount } from '@/lib/utils/format-tokens'
import { readProfileUsage, tallyTokens, type UsageTally } from '@/lib/llm/profile-usage'
import type { ConnectionProfile } from './types'

interface ProfileCardProps {
  profile: ConnectionProfile
  cheapDefaultProfileId: string | null
  /** Whether this profile's provider requires an API key */
  providerRequiresApiKey?: boolean
  /** Whether this profile's provider accepts temperature / top_p (default true) */
  providerTakesSamplingParameters?: boolean
  /** The MIME types this profile's provider plugin can send (the providers payload's `attachmentSupport`) */
  providerAttachmentMimeTypes?: string[]
  onEdit: (profile: ConnectionProfile) => void
  onDelete: (profileId: string) => void
  deleteConfirming: string | null
  onDeleteConfirmChange: (profileId: string | null) => void
  isDeleting: boolean
  onAutoConfigure?: (profileId: string) => void
  isAutoConfiguring?: boolean
}

const LEDGER_LABELS = { chat: 'Chat', automatic: 'Automatic' } as const

const NO_MIME_TYPES: string[] = []

function usageBreakdown(tally: UsageTally): string {
  const parts = [
    `${tally.promptTokens.toLocaleString()} in`,
    `${tally.completionTokens.toLocaleString()} out`,
  ]
  if (tally.cacheReadTokens > 0) parts.push(`${tally.cacheReadTokens.toLocaleString()} read from cache`)
  if (tally.cacheWriteTokens > 0) parts.push(`${tally.cacheWriteTokens.toLocaleString()} written to cache`)
  return parts.join(', ')
}

/**
 * The profile's two usage ledgers, one line each, a ledger with no calls
 * left out. Chat is a conversation's own answers; automatic is the errands
 * Quilltap runs on its own (memory, titles, summaries, the classifier…).
 */
function ProfileUsageLines({ profile }: { profile: ConnectionProfile }) {
  const usage = readProfileUsage(profile)
  const ledgers = (['chat', 'automatic'] as const).filter((category) => usage[category].calls > 0)
  if (ledgers.length === 0) return null
  return (
    <div className="text-sm qt-text-brand mt-1 font-medium">
      {ledgers.map((category) => {
        const tally = usage[category]
        return (
          <div key={category} title={usageBreakdown(tally)}>
            <span>{LEDGER_LABELS[category]}: </span>
            <span>{tally.calls.toLocaleString()} call{tally.calls === 1 ? '' : 's'}</span>
            <span className="qt-text-secondary"> • </span>
            <span>{formatTokenCount(tallyTokens(tally))} tokens</span>
          </div>
        )
      })}
    </div>
  )
}

/**
 * Drag handle icon (6-dot grip)
 */
const DragHandle = forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>(
  function DragHandle(props, ref) {
    return (
      <button
        ref={ref}
        className="cursor-grab active:cursor-grabbing p-1 rounded hover:qt-bg-surface-hover qt-text-secondary hover:qt-text transition-colors touch-none"
        aria-label="Drag to reorder"
        {...props}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
          <circle cx="5" cy="3" r="1.5" />
          <circle cx="11" cy="3" r="1.5" />
          <circle cx="5" cy="8" r="1.5" />
          <circle cx="11" cy="8" r="1.5" />
          <circle cx="5" cy="13" r="1.5" />
          <circle cx="11" cy="13" r="1.5" />
        </svg>
      </button>
    )
  }
)

/**
 * Inner profile card content (shared between sortable and non-sortable versions)
 */
function ProfileCardContent({
  profile,
  cheapDefaultProfileId,
  providerRequiresApiKey = true,
  providerTakesSamplingParameters = true,
  providerAttachmentMimeTypes = NO_MIME_TYPES,
  onEdit,
  onDelete,
  deleteConfirming,
  onDeleteConfirmChange,
  isDeleting,
  onAutoConfigure,
  isAutoConfiguring,
}: ProfileCardProps) {
  // Check if API key is missing when provider requires one
  const isMissingApiKey = providerRequiresApiKey && !profile.apiKey

  // Build badges array
  const badges: SettingsCardBadge[] = []
  if (profile.isDefault) {
    badges.push({ text: 'Default', variant: 'default' })
  }
  if (profile.id === cheapDefaultProfileId) {
    badges.push({ text: 'Default Cheap', variant: 'cheapDefault' })
  } else if (profile.isCheap) {
    badges.push({ text: 'Cheap', variant: 'cheap' })
  }
  if (profile.isDangerousCompatible) {
    badges.push({ text: 'Uncensored', variant: 'destructive' })
  }
  if (profile.allowToolUse === false) {
    badges.push({ text: 'No Tools', variant: 'destructive' })
  }
  if (profile.modelClass) {
    const mc = getModelClass(profile.modelClass)
    if (mc) {
      badges.push({ text: `${mc.name} (Tier ${mc.tier})`, variant: 'default' })
    }
  }
  const capability = getModelCapability(profile.capability)
  if (capability) {
    badges.push({ text: capability.label, variant: 'default' })
  }

  return (
    <SettingsCard
      title={profile.name}
      subtitle={`${profile.provider} • ${profile.modelName}`}
      badges={badges}
      actions={[
        { label: 'Edit', onClick: () => onEdit(profile), variant: 'primary' },
        ...(onAutoConfigure ? [{
          label: 'Auto-Configure',
          onClick: () => onAutoConfigure(profile.id),
          variant: 'secondary' as const,
          loading: isAutoConfiguring,
          loadingLabel: 'Configuring...',
        }] : []),
      ]}
      deleteConfig={{
        isConfirming: deleteConfirming === profile.id,
        onConfirmChange: (confirming) => onDeleteConfirmChange(confirming ? profile.id : null),
        onConfirm: () => onDelete(profile.id),
        message: 'Delete this profile?',
        confirmLabel: 'Delete profile',
        isDeleting: isDeleting,
      }}
    >
      {/* Missing API key warning */}
      {isMissingApiKey && (
        <div className="mt-1">
          <MissingApiKeyBadge />
        </div>
      )}

      {/* Attachment support description */}
      <p className="qt-text-xs mt-1">
        {describeProfileAttachmentSupport(profile.supportsImageUpload, providerAttachmentMimeTypes)}
      </p>

      {/* Usage: the chat and automatic ledgers */}
      <ProfileUsageLines profile={profile} />

      {/* API Key info */}
      {profile.apiKey && (
        <p className="qt-text-small">
          API Key: {profile.apiKey.label}
        </p>
      )}

      {/* Base URL */}
      {profile.baseUrl && (
        <p className="qt-text-small">
          Base URL: {profile.baseUrl}
        </p>
      )}

      {/* Model parameters */}
      <div className="qt-text-xs mt-2">
        {providerTakesSamplingParameters ? (
          <>
            Temperature: {profile.parameters?.temperature ?? 'provider default'} •
            Max Tokens: {profile.parameters?.max_tokens ?? 'provider default'} •
            Top P: {profile.parameters?.top_p ?? 'provider default'}
          </>
        ) : (
          <>Max Tokens: {profile.parameters?.max_tokens ?? 'provider default'}</>
        )}
      </div>

      {/* Tags */}
      {profile.tags && profile.tags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {profile.tags.map(({ tagId, tag }) => (
            <TagBadge key={tagId} tag={tag} size="sm" />
          ))}
        </div>
      )}
    </SettingsCard>
  )
}

/**
 * Sortable profile card component
 * Wraps profile content with @dnd-kit sortable behavior and a drag handle
 */
export function ProfileCard(props: ProfileCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: props.profile.id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : undefined,
    zIndex: isDragging ? 10 : undefined,
  }

  return (
    <div ref={setNodeRef} style={style} {...attributes} className="relative">
      <div className="absolute left-0 top-3 -ml-1 z-10">
        <DragHandle ref={setActivatorNodeRef} {...listeners} />
      </div>
      <div className="pl-6">
        <ProfileCardContent {...props} />
      </div>
    </div>
  )
}
