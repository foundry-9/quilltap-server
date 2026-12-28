/** What the Scriptorium specs share: a store, and a test bed over a routed `fetch`, inside a workspace tab. Imported by `*.spec.ts` files only. */

import { signal, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';

import type { DocumentStore } from '@/lib/library/document-stores';
import type { ScriptoriumTabPayload } from '@/lib/workspace/types';

import { settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RecordedRequest, type RouteAnswer } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { ThemeService } from '../../theme/theme.service';
import { windowContainer } from '../../ui/dialog-layer';
import { ToastService } from '../../ui/toast.service';
import { provideSubsystemBackdropReporter } from '../../workspace/workspace-backdrop';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';

export { button, buttons, dialog, field, text, type } from '../aurora/spec-harness';

/** A folder-backed store at rest, unless told otherwise. */
export function store(fields: Partial<DocumentStore> = {}): DocumentStore {
  return {
    id: 's1',
    name: 'Field Notes',
    basePath: '/papers/field-notes',
    mountType: 'filesystem',
    storeType: 'documents',
    includePatterns: ['*.md', '*.txt'],
    excludePatterns: ['.git'],
    enabled: true,
    lastScannedAt: null,
    scanStatus: 'idle',
    lastScanError: null,
    conversionStatus: 'idle',
    conversionError: null,
    fileCount: 3,
    chunkCount: 0,
    totalSizeBytes: 2048,
    embeddedChunkCount: 0,
    mayDeconvert: fields.mountType === 'database',
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...fields,
  };
}

export interface ScriptoriumBed<T> {
  fixture: ComponentFixture<T>;
  element: HTMLElement;
  requests: RecordedRequest[];
  /** The tab's payload: change it as a deep link that re-opens the tab would. */
  payload: ReturnType<typeof signal<ScriptoriumTabPayload | undefined>>;
  /** Whether the tab is in front. */
  visible: ReturnType<typeof signal<boolean>>;
  /** The words of every toast showing. */
  toasts: () => string[];
  /** Render until `check` stops throwing. */
  until: (check: () => void) => Promise<void>;
}

export async function mountScriptorium<T>(
  component: Type<T>,
  {
    routes = {},
    inputs = {},
    payload: initial,
  }: { routes?: Record<string, RouteAnswer>; inputs?: Record<string, unknown>; payload?: ScriptoriumTabPayload } = {},
): Promise<ScriptoriumBed<T>> {
  const { fetchImpl, requests } = routedFetch(routes);
  vi.stubGlobal('fetch', fetchImpl);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const payload = signal(initial);
  const visible = signal(true);
  configureQueryTestBed(createTestQueryClient(), [
    provideRouter([]),
    fakeSession().provider,
    provideSubsystemBackdropReporter(),
    { provide: ThemeService, useValue: { subsystems: signal(null) } },
    {
      provide: WorkspaceTabRef,
      useValue: {
        id: 'tab-scriptorium',
        visible,
        tab: () => ({ id: 'tab-scriptorium', kind: 'scriptorium', title: 'Document Stores', icon: 'database', payload: payload() }),
      },
    },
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
    payload,
    visible,
    toasts: () => toastService.toasts().map((toast) => toast.message),
    until: (check) =>
      vi.waitFor(async () => {
        await settle(fixture);
        check();
      }),
  };
}
