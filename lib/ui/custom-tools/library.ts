/**
 * Pascal's Workbench library and its list of stores, without their markup.
 * Shared by both UIs (5.0 port).
 *
 * @module lib/ui/custom-tools/library
 */

import { MAX_ROSTER_SIZE } from '@/lib/pascal/custom-tool.types'
import type {
  CustomToolDestinations,
  CustomToolLibraryEntry,
  CustomToolLibraryError,
  DestinationStore,
  MountAttachment,
} from '@/lib/pascal/workbench.types'
import { compareTitles } from '@/lib/utils/title-sort'

export const TIER_ADVISORY =
  'Nearest tier wins: character → participant → group → project → global. ' +
  'A disabled definition at a nearer tier suppresses the name outward. ' +
  'Which one a given chat deals depends on who is rolling.'

export function attachmentBadgeClass(kind: MountAttachment['kind']): string {
  switch (kind) {
    case 'general':
      return 'qt-badge qt-badge-primary'
    case 'character':
      return 'qt-badge qt-badge-info'
    case 'group':
      return 'qt-badge qt-badge-secondary'
    case 'project':
      return 'qt-badge qt-badge-success'
    case 'unattached':
      return 'qt-badge qt-badge-outline'
  }
}

export function attachmentLabel(attachment: MountAttachment): string {
  switch (attachment.kind) {
    case 'general':
      return 'The General Store'
    case 'character':
      return `${attachment.label}'s vault`
    case 'group':
      return `Group: ${attachment.label}`
    case 'project':
      return `Project: ${attachment.label}`
    case 'unattached':
      return 'Unattached'
  }
}

/** Tool names that exist in more than one store — the shadowing advisory. */
export function collidingToolNames(tools: readonly CustomToolLibraryEntry[]): Map<string, number> {
  const byName = new Map<string, number>()
  for (const tool of tools) byName.set(tool.name, (byName.get(tool.name) ?? 0) + 1)
  return new Map([...byName].filter(([, count]) => count > 1))
}

/** Stores holding more tools than one chat's roster can seat. */
export function storesOverRoster(tools: readonly CustomToolLibraryEntry[]): Array<{ mountName: string; count: number }> {
  const byMount = new Map<string, { mountName: string; count: number }>()
  for (const tool of tools) {
    const entry = byMount.get(tool.mountPointId) ?? { mountName: tool.mountName, count: 0 }
    entry.count += 1
    byMount.set(tool.mountPointId, entry)
  }
  return [...byMount.values()].filter((s) => s.count > MAX_ROSTER_SIZE)
}

/** The tools a search finds, by title and then by store. */
export function searchLibraryTools(tools: readonly CustomToolLibraryEntry[], search: string): CustomToolLibraryEntry[] {
  const needle = search.trim().toLowerCase()
  const matched = needle
    ? tools.filter(
        (t) =>
          t.name.toLowerCase().includes(needle) ||
          t.title.toLowerCase().includes(needle) ||
          t.description.toLowerCase().includes(needle)
      )
    : tools
  return [...matched].sort((a, b) => compareTitles(a.title, b.title) || compareTitles(a.mountName, b.mountName))
}

export function searchLibraryErrors(errors: readonly CustomToolLibraryError[], search: string): readonly CustomToolLibraryError[] {
  const needle = search.trim().toLowerCase()
  return needle ? errors.filter((e) => e.definitionPath.toLowerCase().includes(needle)) : errors
}

/** The tools under their stores, the stores by name. */
export function groupToolsByStore(
  tools: readonly CustomToolLibraryEntry[],
): Array<[string, { mountName: string; tools: CustomToolLibraryEntry[] }]> {
  const byStore = new Map<string, { mountName: string; tools: CustomToolLibraryEntry[] }>()
  for (const tool of tools) {
    const entry = byStore.get(tool.mountPointId) ?? { mountName: tool.mountName, tools: [] }
    entry.tools.push(tool)
    byStore.set(tool.mountPointId, entry)
  }
  return [...byStore.entries()].sort((a, b) => compareTitles(a[1].mountName, b[1].mountName))
}

/** Every store a definition may be kept in, from every tier. */
export function allDestinationStores(data: CustomToolDestinations): DestinationStore[] {
  return [
    ...(data.general ? [data.general] : []),
    ...data.projects.flatMap((p) => p.stores),
    ...data.groups.flatMap((g) => g.stores),
    ...data.characters.map((c) => ({
      mountPointId: c.mountPointId,
      mountName: c.mountName,
      existingToolNames: c.existingToolNames,
    })),
    ...data.other,
  ]
}
