import { computed, inject, type Signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { withMemberCount, type Group, type GroupRow } from '@/lib/groups/group-page';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectGroups } from '../../../data/groups';
import { ToastService } from '../../../ui/toast.service';

const NO_GROUPS: Group[] = [];

export interface AuroraGroups {
  groups: Signal<Group[]>;
  /** Make a group; says how it went. Resolves the group, or null. */
  createGroup: (name: string, description?: string | null) => Promise<Group | null>;
  /** Delete a group; says how it went. */
  deleteGroup: (id: string) => Promise<boolean>;
}

/**
 * The shelf's groups (the shared read, with the member count lifted out of
 * `_count`) and their create and delete: the port of `useGroups`
 * (`app/aurora/hooks/useGroups.ts`). Each write invalidates the `groups`
 * prefix, so the list, the pickers and an open group page read again together.
 */
export function injectAuroraGroups(): AuroraGroups {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);
  const query = injectGroups<GroupRow, Group[]>({ select: withMemberCount });
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.groups.all });

  return {
    groups: computed(() => query.data() ?? NO_GROUPS),
    createGroup: async (name, description) => {
      try {
        const data = await apiFetch<{ group: Group }>('/api/v1/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, description }),
        });
        await refresh();
        toasts.success('Group created successfully!');
        // A new group has no members yet.
        return { ...data.group, memberCount: 0 };
      } catch (err) {
        const message = apiErrorMessage(err, 'Failed to create group');
        console.error('injectAuroraGroups: create error', { error: message });
        toasts.error(message);
        return null;
      }
    },
    deleteGroup: async (id) => {
      try {
        await apiFetch(`/api/v1/groups/${id}`, { method: 'DELETE' });
        await refresh();
        toasts.success('Group deleted successfully!');
        return true;
      } catch (err) {
        const message = apiErrorMessage(err, 'Failed to delete group');
        console.error('injectAuroraGroups: delete error', { error: message, groupId: id });
        toasts.error(message);
        return false;
      }
    },
  };
}
