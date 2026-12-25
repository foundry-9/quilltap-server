import { computed, inject, signal, type Signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { groupUpdateBody, toGroupForm, type Group, type GroupForm } from '@/lib/groups/group-page';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { draftOf, jsonEqual, type Draft } from '../../../data/draft';
import { glyphSvgRefusal } from '../../../ui/glyph-editor';
import { injectLoadFailure } from '../../../ui/load-failure';
import { ToastService } from '../../../ui/toast.service';

export interface GroupDetailState {
  group: Signal<Group | null>;
  loading: Signal<boolean>;
  error: Signal<string | null>;
  form: Draft<GroupForm>;
  saving: Signal<boolean>;
  /** The server's refusal of the glyph SVG on the last save, if that is why it failed. */
  svgError: Signal<string | null>;
  /** Save the form; says how it went. Resolves true on success. */
  save: () => Promise<boolean>;
}

/**
 * One group's record, the edit form's draft of it, and the save. A refetch (a
 * switch back to the tab, a member change) never overwrites an edited draft
 * (#170). A save writes the answer to the cache and re-reads the group lists,
 * so the shelf and the pickers show the new name and colour.
 */
export function injectGroupDetail(groupId: () => string): GroupDetailState {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);

  const query = injectQuery(() => {
    const id = groupId();
    return {
      queryKey: queryKeys.groups.detail(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<{ group: Group }>(`/api/v1/groups/${id}`, { signal }),
    };
  });
  const group = computed(() => query.data()?.group ?? null);
  const form = draftOf(() => toGroupForm(group()));
  const saving = signal(false);
  const saveError = signal<unknown>(null);

  return {
    group,
    loading: query.isLoading,
    error: injectLoadFailure(query, 'The group', 'Failed to fetch group'),
    form,
    saving: saving.asReadonly(),
    svgError: computed(() => glyphSvgRefusal(saveError())),
    save: async () => {
      const id = groupId();
      const sent = form.value();
      saving.set(true);
      saveError.set(null);
      try {
        const data = await apiFetch<{ group: Group }>(`/api/v1/groups/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(groupUpdateBody(sent)),
        });
        // The server may keep something other than what was sent (a cleaned SVG).
        // The form takes that up, or it would count as edited after its own save;
        // but not over what was typed meanwhile. Before the cache, so that the
        // draft agrees with the answer when it arrives and adopts it.
        if (jsonEqual(form.value(), sent)) form.set(toGroupForm(data.group));
        queryClient.setQueryData(queryKeys.groups.detail(id), data);
        // Names, colours and icons appear in every group list and picker.
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.groups.list() }),
          queryClient.invalidateQueries({ queryKey: queryKeys.groups.byCharactersAll }),
        ]);
        toasts.success('Group updated successfully!');
        return true;
      } catch (err) {
        saveError.set(err);
        const message = apiErrorMessage(err, 'Failed to save group');
        console.error('injectGroupDetail: save error', { groupId: id, message });
        toasts.error(message);
        return false;
      } finally {
        saving.set(false);
      }
    },
  };
}
