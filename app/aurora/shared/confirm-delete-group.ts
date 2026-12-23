/**
 * The Aurora grid's group delete: ask first, naming the group, and send the
 * DELETE only when the operator confirms (#272).
 */

import { showConfirmation } from '@/lib/alert'
import { deleteGroupQuestion } from '@/lib/groups/group-page'

export async function confirmAndDeleteGroup(
  groupId: string,
  groups: ReadonlyArray<{ id: string; name: string }>,
  deleteGroup: (id: string) => Promise<boolean>,
): Promise<boolean> {
  const confirmed = await showConfirmation({
    body: deleteGroupQuestion(groupId, groups),
    confirmLabel: 'Delete group',
    tone: 'danger',
  })
  if (!confirmed) return false
  return deleteGroup(groupId)
}
