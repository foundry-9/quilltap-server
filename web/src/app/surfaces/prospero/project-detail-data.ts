import { computed, inject, signal, type Signal } from '@angular/core';
import { QueryClient, injectMutation, injectQuery } from '@tanstack/angular-query';

import {
  projectHeaderPatch,
  type HeaderDraft,
  type Project,
  type ProjectPatch,
  type ProjectSettingSave,
} from '@/lib/projects/project-page';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { draftOf, type Draft } from '../../data/draft';
import { glyphSvgRefusal } from '../../ui/glyph-editor';
import { ToastService } from '../../ui/toast.service';

export interface ProjectDetailState {
  project: Signal<Project | null>;
  loading: Signal<boolean>;
  error: Signal<string | null>;
  /** The header's draft (name, description, icon), saved by `saveHeader`. */
  header: Draft<HeaderDraft>;
  /** The server's refusal of the icon's SVG on the last save, if that is why it failed. */
  headerSvgError: Signal<string | null>;
  /** The instructions' draft, saved by `saveInstructions`. */
  instructions: Draft<string>;
  editing: Signal<boolean>;
  startEditing: () => void;
  cancelEditing: () => void;
  saveHeader: () => Promise<void>;
  saveInstructions: () => Promise<void>;
  /** Save one setting as it is chosen. */
  saveSetting: (setting: ProjectSettingSave) => Promise<void>;
  addCharacter: (characterId: string) => Promise<void>;
  removeCharacter: (characterId: string) => Promise<void>;
}

/**
 * One project's record, the page's two drafts of it, and its writes: the port
 * of `useProjectDetail` (`app/prospero/[id]/hooks/useProjectDetail.ts`). The
 * header and the instructions are separate drafts and each saves only its own
 * fields; a refetch (a switch back to the tab, a roster change, a realtime
 * hint) never overwrites a draft that was edited (#170). Every write says how
 * it went.
 */
export function injectProjectDetail(projectId: () => string): ProjectDetailState {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);

  const query = injectQuery(() => {
    const id = projectId();
    return {
      queryKey: queryKeys.projects.detail(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<{ project: Project }>(`/api/v1/projects/${id}`, { signal }),
    };
  });
  const project = computed(() => query.data()?.project ?? null);
  const header = draftOf<HeaderDraft>(() => {
    const saved = project();
    return {
      name: saved?.name ?? '',
      description: saved?.description ?? '',
      icon: saved?.icon ?? '',
      iconSvg: saved?.iconSvg ?? '',
    };
  });
  const instructions = draftOf(() => project()?.instructions ?? '');
  const editing = signal(false);

  const put = injectMutation(() => {
    const id = projectId();
    return {
      mutationFn: (patch: ProjectPatch) =>
        apiFetch<{ project: Project }>(`/api/v1/projects/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        }),
      onSuccess: (data: { project: Project }) => {
        queryClient.setQueryData(queryKeys.projects.detail(id), data);
        // Names, colours and counts appear in every project list.
        void queryClient.invalidateQueries({ queryKey: queryKeys.projects.lists });
      },
    };
  });

  /** Resolves true on success. */
  const save = async ({ patch, success, failure }: ProjectSettingSave): Promise<boolean> => {
    try {
      const data = await put.mutateAsync(patch);
      toasts.success(typeof success === 'function' ? success(data.project) : success);
      return true;
    } catch (err) {
      const message = apiErrorMessage(err, failure);
      console.error('injectProjectDetail: save error', { projectId: projectId(), fields: Object.keys(patch), message });
      toasts.error(message);
      return false;
    }
  };

  const changeRoster = async (
    action: 'add-character' | 'remove-character',
    characterId: string,
    success: string,
    failure: string,
  ): Promise<void> => {
    const id = projectId();
    try {
      await apiFetch(`/api/v1/projects/${id}?action=${action}`, {
        method: action === 'add-character' ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ characterId }),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.projects.detail(id) });
      toasts.success(success);
    } catch (err) {
      const message = apiErrorMessage(err, failure);
      console.error('injectProjectDetail: roster error', { projectId: id, action, message });
      toasts.error(message);
    }
  };

  return {
    project,
    loading: query.isPending,
    error: computed(() => {
      const err = query.error();
      return err ? apiErrorMessage(err, 'Failed to load project') : null;
    }),
    header,
    headerSvgError: computed(() => glyphSvgRefusal(put.error())),
    instructions,
    editing: editing.asReadonly(),
    startEditing: () => editing.set(true),
    cancelEditing: () => {
      header.reset();
      editing.set(false);
    },
    saveHeader: async () => {
      const saved = await save({
        patch: projectHeaderPatch(header.value()),
        success: 'Project updated!',
        failure: 'Failed to update project',
      });
      if (saved) editing.set(false);
    },
    saveInstructions: async () => {
      await save({
        patch: { instructions: instructions.value() || null },
        success: 'Project instructions saved',
        failure: 'Failed to save the instructions',
      });
    },
    saveSetting: async (setting) => {
      await save(setting);
    },
    addCharacter: (id) =>
      changeRoster('add-character', id, 'Character added to the roster', 'Failed to add character'),
    removeCharacter: (id) =>
      changeRoster('remove-character', id, 'Character removed from the roster', 'Failed to remove character'),
  };
}
