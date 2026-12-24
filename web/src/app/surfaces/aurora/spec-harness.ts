/** What the Aurora specs share: a test bed over a routed `fetch`, inside a workspace tab. Imported by `*.spec.ts` files only. */

import { signal, type EnvironmentProviders, type Provider, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { QueryClient } from '@tanstack/angular-query';
import { vi } from 'vitest';

import type { CharacterListRow } from '@/lib/api/contract/responses/characters';
import type { AuroraTabPayload, WorkspaceTab } from '@/lib/workspace/types';

import { DataFeedback } from '../../data/feedback';
import { settle } from '../../testing/dom';
import { imageGenerationDoor, qtapDoors } from '../../testing/doors';
import {
  configureQueryTestBed,
  createTestQueryClient,
  routedFetch,
  type RecordedRequest,
  type RouteAnswer,
} from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { ThemeService } from '../../theme/theme.service';
import { windowContainer } from '../../ui/dialog-layer';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';

/** What every mount asks of its own accord, answered as a quiet instance would. */
const QUIET_ROUTES: Record<string, RouteAnswer> = {
  'GET /api/v1/settings/chat': {},
  'GET /api/v1/connection-profiles': { profiles: [] },
  'GET /api/v1/providers': { providers: [] },
  'GET /api/v1/system/unlock': { state: 'resolved' },
  'GET /api/v1/tags': { tags: [] },
  'GET /api/v1/groups': { groups: [] },
  'GET /api/v1/characters': { characters: [], count: 0 },
  'GET /api/v1/mount-points': { mountPoints: [] },
};

/** A character as the list sends one, plain unless told otherwise. */
export function character(fields: Partial<CharacterListRow> & { id: string; name: string }): CharacterListRow {
  return {
    title: null,
    description: null,
    defaultImageId: null,
    defaultImage: null,
    isFavorite: false,
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    tags: [],
    controlledBy: 'llm',
    canBeCarina: false,
    canChooseOutfit: false,
    canDrawDiagrams: false,
    kind: 'roleplay',
    defaultConnectionProfileId: null,
    defaultPartnerId: null,
    defaultPartnerName: null,
    defaultTimestampConfig: null,
    defaultScenarioId: null,
    defaultSystemPromptId: null,
    defaultImageProfileId: null,
    npc: false,
    archivedAt: null,
    systemPrompts: [],
    scenarios: [],
    _count: { chats: 0 },
    ...fields,
  } as CharacterListRow;
}

export interface AuroraBed<T> {
  fixture: ComponentFixture<T>;
  element: HTMLElement;
  requests: RecordedRequest[];
  client: QueryClient;
  /** The tab's payload: change it as a deep link that re-opens the tab would. */
  payload: ReturnType<typeof signal<AuroraTabPayload | undefined>>;
  /** The words of every toast showing. */
  toasts: () => string[];
  /** Render until `check` stops throwing. */
  until: (check: () => void) => Promise<void>;
}

export async function mountAurora<T>(
  component: Type<T>,
  {
    routes = {},
    inputs = {},
    providers = [],
    payload: initial,
  }: {
    routes?: Record<string, RouteAnswer>;
    inputs?: Record<string, unknown>;
    providers?: (Provider | EnvironmentProviders)[];
    payload?: AuroraTabPayload;
  } = {},
): Promise<AuroraBed<T>> {
  const { fetchImpl, requests } = routedFetch({ ...QUIET_ROUTES, ...routes });
  vi.stubGlobal('fetch', fetchImpl);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const client = createTestQueryClient();
  const payload = signal(initial);
  const tab: Omit<WorkspaceTabRef, 'tab'> & { tab: () => WorkspaceTab } = {
    id: 'tab-aurora',
    visible: signal(true),
    tab: () => ({ id: 'tab-aurora', kind: 'aurora', title: 'Characters · Aurora', icon: 'characters', payload: payload() }),
  };
  configureQueryTestBed(client, [
    provideRouter([]),
    fakeSession().provider,
    { provide: ThemeService, useValue: { subsystems: signal(null) } },
    { provide: WorkspaceTabRef, useValue: tab },
    { provide: DataFeedback, useExisting: ToastService },
    imageGenerationDoor(),
    ...qtapDoors(),
    ...providers,
  ]);
  const fixture = TestBed.createComponent(component);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  const element = fixture.nativeElement as HTMLElement;
  windowContainer()!.appendChild(element);
  await settle(fixture);
  const toastService = TestBed.inject(ToastService);
  return {
    fixture,
    element,
    requests,
    client,
    payload,
    toasts: () => toastService.toasts().map((toast) => toast.message),
    until: (check) =>
      vi.waitFor(async () => {
        await settle(fixture);
        check();
      }),
  };
}

const nameOf = (one: Element) => (one.getAttribute('aria-label') ?? one.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The buttons under `root` whose accessible name (the label, else the words) is `name`. */
export function buttons(name: string, root: ParentNode = document): HTMLButtonElement[] {
  return [...root.querySelectorAll('button')].filter((one) => nameOf(one) === name);
}

export function button(name: string, root: ParentNode = document): HTMLButtonElement {
  const found = buttons(name, root)[0];
  if (!found) throw new Error(`No button named ${name}`);
  return found;
}

/** The control a visible label names. */
export function field<E extends HTMLElement>(label: string, root: ParentNode = document): E {
  const control = [...root.querySelectorAll('label')].find((one) => one.textContent?.trim() === label)?.control;
  if (!control) throw new Error(`No field labelled ${label}`);
  return control as E;
}

export function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

export const dialog = () => document.querySelector<HTMLElement>('[data-qt-modal]');

/** The words of an element as they are read: one space between the words of neighbouring elements. */
export function text(element: Element | null | undefined): string {
  if (!element) return '';
  const words: string[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) words.push(walker.currentNode.textContent ?? '');
  return words.join(' ').replace(/\s+/g, ' ').trim();
}
