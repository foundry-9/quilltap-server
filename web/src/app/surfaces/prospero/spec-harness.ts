/** What the Prospero specs share: a project's answers, and a mount inside a Projects tab. Imported by `*.spec.ts` files only. */

import { signal, type EnvironmentProviders, type Provider, type Type } from '@angular/core';
import { vi } from 'vitest';

import type { Project, ProjectChat } from '@/lib/projects/project-page';
import type { ProsperoTabPayload } from '@/lib/workspace/types';

import { RealtimeService } from '../../data/realtime.service';
import type { RouteAnswer } from '../../testing/query-harness';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { mountAurora } from '../aurora/spec-harness';

export { button, buttons, character, dialog, field, text, type } from '../aurora/spec-harness';

/** A project as its own endpoint sends it, plain unless told otherwise. */
export function project(fields: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: 'The Harbour Almanac',
    description: 'Tides and tempers',
    instructions: 'Mind the tide.',
    allowAnyCharacter: false,
    characterRoster: [],
    backgroundDisplayMode: 'theme',
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...fields,
  };
}

export function chat(id: string, fields: Partial<ProjectChat> = {}): ProjectChat {
  return { id, title: `Chat ${id}`, messageCount: 1, participants: [], createdAt: '', updatedAt: '', ...fields };
}

/** Everything a project's page asks for, over one record that its own writes change. */
export function projectServer(first: Partial<Project> = {}) {
  let record = project(first);
  let chats: ProjectChat[] = [];
  const page = (offset: number) => ({
    chats: chats.slice(offset, offset + 20),
    pagination: { total: chats.length, offset, limit: 20, hasMore: offset + 20 < chats.length },
  });
  const routes: Record<string, RouteAnswer> = {
    'GET /api/v1/projects': () => ({ projects: [{ ...record, _count: { chats: chats.length, files: 1, characters: 0 } }] }),
    'GET /api/v1/projects/p1': () => ({ project: record }),
    'PUT /api/v1/projects/p1': ({ body }) => ({ project: (record = { ...record, ...(body as Partial<Project>) }) }),
    'POST /api/v1/projects/p1?action=add-character': ({ body }) => {
      const { characterId } = body as { characterId: string };
      record = { ...record, characterRoster: [...record.characterRoster, { id: characterId, name: 'Bertram', chatCount: 0 }] };
      return { success: true };
    },
    'DELETE /api/v1/projects/p1?action=remove-character': ({ body }) => {
      const { characterId } = body as { characterId: string };
      record = { ...record, characterRoster: record.characterRoster.filter((one) => one.id !== characterId) };
      return { success: true };
    },
    'GET /api/v1/projects/p1?action=list-chats&limit=20&offset=0': () => page(0),
    'GET /api/v1/projects/p1?action=list-chats&limit=20&offset=20': () => page(20),
    'DELETE /api/v1/projects/p1?action=remove-chat': ({ body }) => {
      chats = chats.filter((one) => one.id !== (body as { chatId: string }).chatId);
      return { success: true };
    },
    'GET /api/v1/projects/p1?action=get-background': { backgroundUrl: null },
    'GET /api/v1/projects/p1/mount-points': { mountPoints: [], officialMountPointId: null },
    'GET /api/v1/projects/p1/scenarios': { scenarios: [], warnings: [] },
    'GET /api/v1/projects/p1?action=aesthetic&kind=lantern': { content: '' },
    'GET /api/v1/projects/p1?action=aesthetic&kind=aurora': { content: 'Long faces, quiet hands.' },
    'GET /api/v1/connection-profiles': { profiles: [{ id: 'cp1', name: 'Prim', provider: 'OPENAI', modelName: 'm', allowToolUse: true }] },
    'GET /api/v1/settings/web-search': {
      providerName: null,
      providers: [{ providerName: 'WIRE', displayName: 'The Wire', ready: true }],
    },
    'GET /api/v1/projects/p1/disguises': { disguises: [] },
    'GET /api/v1/projects/p1/disguises?action=folders': { folders: [] },
    'GET /api/v1/projects/p1/wardrobe': { wardrobeItems: [] },
    'GET /api/v1/projects/p1/wardrobe?action=folders': { folders: [] },
    'GET /api/v1/projects/p1/wardrobe?action=instructions': { content: '' },
    'GET /api/v1/wardrobe?includeArchived=true': { wardrobeItems: [] },
    'GET /api/v1/projects/p1/inventory': { items: [] },
    'GET /api/v1/projects/p1/inventory?action=folders': { folders: [] },
    'GET /api/v1/projects/p1/atlas': { entries: [] },
    'GET /api/v1/projects/p1/atlas?action=folders': { folders: [] },
    'GET /api/v1/image-profiles': { profiles: [{ id: 'i1', name: 'Etchings', provider: 'OPENAI', modelName: 'inkwell' }] },
    'GET /api/v1/roleplay-templates': [{ id: 't1', name: 'Drawing Room' }],
  };
  return {
    routes,
    record: () => record,
    change: (fields: Partial<Project>) => (record = { ...record, ...fields }),
    setChats: (next: ProjectChat[]) => (chats = next),
  };
}

/** jsdom has no `IntersectionObserver`: this one is told when what it watches comes into view. */
export function stubIntersectionObserver(): { reachFoot: () => void } {
  const watching = new Set<(entries: { isIntersecting: boolean }[]) => void>();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        watching.add(this.callback);
      }
      disconnect() {
        watching.delete(this.callback);
      }
    },
  );
  return { reachFoot: () => [...watching].forEach((callback) => callback([{ isIntersecting: true }])) };
}

export async function mountProspero<T>(
  component: Type<T>,
  {
    routes = {},
    inputs,
    providers = [],
    payload: initial,
  }: {
    routes?: Record<string, RouteAnswer>;
    inputs?: Record<string, unknown>;
    providers?: (Provider | EnvironmentProviders)[];
    payload?: ProsperoTabPayload;
  } = {},
) {
  const payload = signal(initial);
  const visible = signal(true);
  const tab = {
    id: 'tab-prospero',
    visible,
    tab: () => ({ id: 'tab-prospero', kind: 'prospero', title: 'Projects · Prospero', icon: 'projects', payload: payload() }),
  };
  const bed = await mountAurora(component, {
    routes,
    inputs,
    providers: [
      { provide: WorkspaceTabRef, useValue: tab },
      { provide: RealtimeService, useValue: { refetchInterval: () => false } },
      ...providers,
    ],
  });
  return { ...bed, payload, visible };
}
