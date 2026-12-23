import { computed, inject, type Signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import type { GroupMember } from '@/lib/groups/group-page';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectCharactersList } from '../../../data/characters-list';
import { ToastService } from '../../../ui/toast.service';

const NO_MEMBERS: GroupMember[] = [];
const toMembers = (rows: GroupMember[]): GroupMember[] => rows.map((c) => ({ id: c.id, name: c.name }));

type MemberAction = 'addMember' | 'removeMember';

export interface GroupMembers {
  members: Signal<GroupMember[]>;
  /** Every character the group could take in. */
  allCharacters: Signal<GroupMember[]>;
  addMember: (characterId: string) => Promise<boolean>;
  removeMember: (characterId: string) => Promise<boolean>;
}

/**
 * A group's members, the characters it could take in, and the two writes: the
 * port of `useGroupMembers` (`app/aurora/groups/hooks/useGroupMembers.ts`). A
 * change re-reads the `groups` prefix (member counts, the pickers keyed by
 * cast) and the character's own stats, which list its groups.
 */
export function injectGroupMembers(groupId: () => string): GroupMembers {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);

  const members = injectQuery(() => {
    const id = groupId();
    return {
      queryKey: queryKeys.groups.members(id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ members?: GroupMember[] }>(`/api/v1/groups/${id}?action=members`, { signal }),
    };
  });
  const characters = injectCharactersList<GroupMember, GroupMember[]>(undefined, { select: toMembers });

  const write = async (action: MemberAction, characterId: string, success: string, failure: string): Promise<boolean> => {
    const id = groupId();
    try {
      await apiFetch(`/api/v1/groups/${id}?action=${action}`, {
        method: action === 'addMember' ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ characterId }),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.groups.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.characters.stats(characterId) }),
      ]);
      toasts.success(success);
      return true;
    } catch (err) {
      const message = apiErrorMessage(err, failure);
      console.error(`injectGroupMembers: ${action} error`, { groupId: id, characterId, message });
      toasts.error(message);
      return false;
    }
  };

  return {
    members: computed(() => members.data()?.members ?? NO_MEMBERS),
    allCharacters: computed(() => characters.data() ?? NO_MEMBERS),
    addMember: (characterId) => write('addMember', characterId, 'Member added to group!', 'Failed to add member'),
    removeMember: (characterId) =>
      write('removeMember', characterId, 'Member removed from group!', 'Failed to remove member'),
  };
}
