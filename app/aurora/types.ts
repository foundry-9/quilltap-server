/**
 * Aurora Page Types
 *
 * Shared types for Aurora components.
 */

import type { DocumentStore, Group, GroupMember } from '@/lib/groups/group-page'

export type { DocumentStore, Group, GroupMember }

export interface UseGroupsReturn {
  groups: Group[]
  loading: boolean
  error: string | null
  createGroup: (name: string, description?: string | null) => Promise<Group | null>
  deleteGroup: (id: string) => Promise<boolean>
}

export interface UseGroupMembersReturn {
  members: GroupMember[]
  allCharacters: GroupMember[]
  loading: boolean
  addMember: (characterId: string) => Promise<boolean>
  removeMember: (characterId: string) => Promise<boolean>
}
