/**
 * The state editor's four tiers: what the server answers for each, and the
 * query key and addresses each is read, saved and reset by. Pure.
 *
 * @module lib/ui/state-editor
 */

import { queryKeys } from '@/lib/query/keys'

export type StateEntityType = 'chat' | 'project' | 'group' | 'general'

export interface GroupTier {
  status: 'none' | 'single' | 'ambiguous'
  candidates: Array<{ id: string; name: string }>
  appliedGroupId?: string
}

export interface StateResponse {
  state: Record<string, unknown>
  chatState?: Record<string, unknown>
  projectState?: Record<string, unknown> | null
  groupState?: Record<string, unknown> | null
  generalState?: Record<string, unknown> | null
  groupTier?: GroupTier
  projectId?: string
  /**
   * Chat only: the inherited tiers that could not be read, so what they hold is
   * missing from `state`. Left out when all were read.
   */
  unreadableTiers?: Array<'project' | 'group' | 'general'>
  /**
   * Project, group and General tiers: the store's `state.json` exists but
   * reads as `{}` (not JSON, or not an object) — its raw text and why (#700).
   */
  unreadable?: { raw: string; error: string } | null
}

/**
 * Per-entity-type wiring: the query key and the three action URLs. The chat
 * tier is the only one that surfaces inherited layers (project / group /
 * general) beneath its own state; the others edit a single tier directly.
 */
export function endpointConfig(entityType: StateEntityType, entityId: string) {
  switch (entityType) {
    case 'chat':
      return {
        queryKey: queryKeys.chats.state(entityId),
        getUrl: `/api/v1/chats/${entityId}?action=get-state`,
        setUrl: `/api/v1/chats/${entityId}?action=set-state`,
        resetUrl: `/api/v1/chats/${entityId}?action=reset-state`,
        label: 'Chat',
      }
    case 'project':
      return {
        queryKey: queryKeys.projects.state(entityId),
        getUrl: `/api/v1/projects/${entityId}?action=get-state`,
        setUrl: `/api/v1/projects/${entityId}?action=set-state`,
        resetUrl: `/api/v1/projects/${entityId}?action=reset-state`,
        label: 'Project',
      }
    case 'group':
      return {
        queryKey: queryKeys.groups.state(entityId),
        getUrl: `/api/v1/groups/${entityId}?action=get-state`,
        setUrl: `/api/v1/groups/${entityId}?action=set-state`,
        resetUrl: `/api/v1/groups/${entityId}?action=reset-state`,
        label: 'Group',
      }
    case 'general':
      return {
        queryKey: queryKeys.settings.generalState,
        getUrl: `/api/v1/settings/general-state`,
        setUrl: `/api/v1/settings/general-state`,
        resetUrl: `/api/v1/settings/general-state`,
        label: 'General',
      }
  }
}
