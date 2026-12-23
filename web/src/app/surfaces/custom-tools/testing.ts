/** What the Workbench's specs share: definitions, a server, a section over a draft, and a person's hands. Imported by `*.spec.ts` files only. */

import { expect, vi } from 'vitest';

import type { Provider, Type } from '@angular/core';
import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { draftFromDefinition, newDraft, type ToolDraft } from '@/lib/pascal/tool-draft';
import type { CustomToolDestinations } from '@/lib/pascal/workbench.types';

import { mount } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { WorkbenchDraft } from './workbench-draft';

export const DESTINATIONS_READ = 'GET /api/v1/custom-tools?action=destinations';

export const DESTINATIONS: CustomToolDestinations = {
  general: { mountPointId: 'general', mountName: 'Quilltap General', existingToolNames: ['vigour'] },
  projects: [{ projectId: 'p1', projectName: 'Thornfield', stores: [{ mountPointId: 'thorn', mountName: 'Thornfield Papers', existingToolNames: [] }] }],
  groups: [{ groupId: 'g1', groupName: 'The Night Watch', stores: [{ mountPointId: 'watch', mountName: 'Watch House', existingToolNames: [], official: true }] }],
  characters: [{ characterId: 'c1', characterName: 'Cosima', mountPointId: 'vault', mountName: 'Cosima’s Vault', existingToolNames: [] }],
  other: [{ mountPointId: 'annex', mountName: 'The Annex', existingToolNames: [] }],
};

/** A small definition, with whatever a spec adds. */
export const tool = (more: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'vigour',
  description: 'Test the vigour.',
  outcomes: [
    { when: { metadata: { hp: { gte: 5 } } }, message: 'Hale.', state: 'success' },
    { when: { gte: 20 }, message: 'Middling.', state: 'partial' },
    { when: true, message: 'Wan.', state: 'failure' },
  ],
  ...more,
});

export function draftOfTool(definition: Record<string, unknown>): ToolDraft {
  const draft = draftFromDefinition(definition);
  if (!draft) throw new Error('The definition would not load');
  return draft;
}

export interface Workbench<T> {
  fixture: ComponentFixture<T>;
  requests: ReturnType<typeof routedFetch>['requests'];
  toasts: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  /** The titles the view has given its tab. */
  titles: string[];
  /** Asks to close the tab, as its cross does. */
  closeTab: () => Promise<boolean>;
  payload: ReturnType<typeof signal<unknown>>;
  /** Settles the page until `check` holds. */
  until: (check: () => void) => Promise<void>;
}

/** Mounts a component over a server that answers `routes`, in a workspace tab with `payload`. */
export function openAt<T>(component: Type<T>, routes: Record<string, RouteAnswer> = {}, payload?: unknown, providers: Provider[] = []): Workbench<T> {
  const server = routedFetch({ [DESTINATIONS_READ]: DESTINATIONS, ...routes });
  vi.stubGlobal('fetch', server.fetchImpl);
  const toasts = { success: vi.fn(), error: vi.fn() };
  const titles: string[] = [];
  const guards = new Set<() => Promise<boolean>>();
  const payloadNow = signal<unknown>(payload);
  configureQueryTestBed(createTestQueryClient(), [
    { provide: ToastService, useValue: toasts },
    {
      provide: WorkspaceTabRef,
      useValue: { id: 'tab-1', visible: signal(true), tab: () => ({ id: 'tab-1', kind: 'custom-tools', title: '', payload: payloadNow() }) },
    },
    {
      provide: WorkspaceService,
      useValue: {
        setTabTitle: (_id: string, title: string) => titles.push(title),
        registerCloseGuard: (_id: string, guard: () => Promise<boolean>) => {
          guards.add(guard);
          return () => guards.delete(guard);
        },
      },
    },
    ...providers,
  ]);
  const { fixture } = mount(component);
  return {
    fixture,
    requests: server.requests,
    toasts,
    titles,
    payload: payloadNow,
    closeTab: async () => (await Promise.all([...guards].map((guard) => guard()))).every(Boolean),
    until: (check) =>
      vi.waitFor(async () => {
        fixture.detectChanges();
        await Promise.resolve();
        fixture.detectChanges();
        check();
      }),
  };
}

/** Mounts a section of the form over a definition, or over a new one, whose changes a spec can read. */
export async function openSection<T>(component: Type<T>, definition: Record<string, unknown> | null, routes: Record<string, RouteAnswer> = {}) {
  const loaded = () => {
    const store = new WorkbenchDraft();
    store.load(definition ? draftOfTool(definition) : newDraft());
    return store;
  };
  const bench = openAt(component, routes, undefined, [{ provide: WorkbenchDraft, useFactory: loaded }]);
  const store = bench.fixture.debugElement.injector.get(WorkbenchDraft);
  const redraw = () => bench.until(() => {});
  await redraw();
  return { ...bench, store, draft: () => store.draft(), redraw };
}

/** The text under `root`, or of the whole page, dialogs included, as one line. */
export const words = (root: ParentNode = document): string => ((root instanceof Document ? root.querySelector('body') : root)?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** Everything named `name`, by its label, its `aria-label` or its own words. */
export function allNamed<T extends HTMLElement = HTMLInputElement>(name: string, root: ParentNode = document): T[] {
  return [...root.querySelectorAll<HTMLElement>('input, textarea, select, button, [role]')].filter((element) => {
    const aria = element.getAttribute('aria-label');
    if (aria !== null) return aria === name;
    const label = 'labels' in element ? (element as HTMLInputElement).labels?.[0] : undefined;
    // A list inside its label adds its choices to the label's words.
    if (label) return words(label) === name || (element.matches('select') && words(label).startsWith(name));
    return element.matches('button, [role]') && words(element) === name;
  }) as T[];
}

export function named<T extends HTMLElement = HTMLInputElement>(name: string, root: ParentNode = document): T {
  const [found] = allNamed<T>(name, root);
  if (!found) throw new Error(`Nothing is named “${name}”`);
  return found;
}

export const press = (name: string, root?: ParentNode): void => named(name, root).click();

/** Types over what a field holds, leaving the person in it. */
export function type(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  field.focus();
  field.value = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Types a text a key at a time. */
export async function spell(field: HTMLInputElement, text: string, redraw: () => Promise<void>): Promise<void> {
  for (let i = 1; i <= text.length; i++) {
    type(field, text.slice(0, i));
    await redraw();
  }
}

export function choose(select: HTMLElement, value: string): void {
  (select as HTMLSelectElement).value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

export const dialog = (): HTMLElement => {
  const open = [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].at(-1);
  if (!open) throw new Error('No dialog is open');
  return open;
};
