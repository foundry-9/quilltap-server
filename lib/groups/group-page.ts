/**
 * What the Aurora group list and a group's page share with neither UI's
 * framework: the rows they read, the edit form and the body a save sends, and
 * the words that are worked out from a group.
 *
 * Moved from `app/aurora/types.ts`, `app/aurora/hooks/useGroups.ts`,
 * `app/aurora/groups/hooks/useGroupDetail.ts`,
 * `app/aurora/groups/components/GroupMembersCard.tsx` and
 * `app/aurora/shared/confirm-delete-group.ts` (5.0 port, L10). Browser-safe.
 *
 * @module lib/groups/group-page
 */

export interface Group {
  id: string
  name: string
  description?: string | null
  /** Standing instructions ("the group prompt") added to every member character's system prompt. */
  instructions?: string | null
  color?: string | null
  icon?: string | null
  /** An SVG glyph, drawn instead of `icon` wherever a picture can be. */
  iconSvg?: string | null
  officialMountPointId?: string | null
  createdAt: string
  updatedAt: string
  memberCount?: number
}

/** A group as the list endpoint sends it, its member count still in `_count`. */
export type GroupRow = Group & { _count?: { members: number } }

export const withMemberCount = (rows: GroupRow[]): Group[] =>
  rows.map((g) => ({ ...g, memberCount: g._count?.members ?? 0 }))

export interface GroupMember {
  id: string
  name: string
  /** Set when the member is archived — shown as a badge; membership survives archiving. */
  archivedAt?: string | null
}

export interface DocumentStore {
  id: string
  name: string
  description?: string | null
  mountType: string
  fileCount: number
  totalSizeBytes: number
  enabled: boolean
}

export interface GroupForm {
  name: string
  description: string
  instructions: string
  color: string
  icon: string
  iconSvg: string
}

export const toGroupForm = (g: Group | null): GroupForm => ({
  name: g?.name || '',
  description: g?.description || '',
  instructions: g?.instructions || '',
  color: g?.color || '',
  icon: g?.icon || '',
  iconSvg: g?.iconSvg || '',
})

/** The body of `PUT /api/v1/groups/[id]`: a cleared field is sent as null. */
export const groupUpdateBody = (form: GroupForm) => ({
  name: form.name,
  description: form.description || null,
  instructions: form.instructions || null,
  color: form.color || null,
  icon: form.icon || null,
  iconSvg: form.iconSvg.trim() || null,
})

/** The Members card's second line: how many, and how many of them can speak. */
export function groupMembersDescription(members: readonly GroupMember[]): string {
  const archivedCount = members.filter((m) => m.archivedAt).length
  return (
    `${members.length} member${members.length !== 1 ? 's' : ''}` +
    (archivedCount > 0 ? ` / ${members.length - archivedCount} can speak (${archivedCount} archived)` : '')
  )
}

/** What the group delete asks before it sends anything (#272): the group is named. */
export function deleteGroupQuestion(groupId: string, groups: ReadonlyArray<{ id: string; name: string }>): string {
  const name = groups.find((g) => g.id === groupId)?.name ?? 'this group'
  return `Shall the group "${name}" be dissolved? This cannot be undone.`
}
