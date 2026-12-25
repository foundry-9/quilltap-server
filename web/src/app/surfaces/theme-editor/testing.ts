import { provideZonelessChangeDetection, signal, type EnvironmentProviders, type Provider, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery, type QueryClient } from '@tanstack/angular-query';
import { vi } from 'vitest';

import type { DraftDetail } from '@/lib/themes/drafts/types';
import type { ThemeTokensDocument } from '@/lib/themes/engine/client';
import type { EditorMode, ThemePreview } from '@/lib/themes/editor-model';

import { settle } from '../../testing/dom';
import { createTestQueryClient, jsonResponse } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { ThemeService } from '../../theme/theme.service';
import { windowContainer } from '../../ui/dialog-layer';
import { ToastService } from '../../ui/toast.service';

/** Helpers for the Atelier's specs. */

export const EMPTY_TOKENS: ThemeTokensDocument = { primitives: {}, tokens: {}, choices: {} };

export function draftDetail(overrides: Partial<DraftDetail> = {}): DraftDetail {
  return {
    id: 'my-theme',
    manifest: { id: 'my-theme', name: 'My Theme', version: '0.1.0' },
    tokens: EMPTY_TOKENS,
    revision: 'rev-1',
    uri: 'qtap://Quilltap General/Themes/my-theme',
    compiled: { fontFaces: '', icons: '', custom: '' },
    subsystems: {},
    issues: [],
    images: [],
    manifestRevision: 'mrev-1',
    files: [],
    totals: { files: 2, bytes: 1000, limits: { files: 200, bytes: 26214400, fileBytes: 5242880 } },
    mountPointId: 'mp-general',
    updatedAt: '2026-11-14T12:00:00.000Z',
    version: '0.1.0',
    styles: null,
    ...overrides,
  };
}

/** One request the stand-in server got. A form is given as its fields. */
export interface Asked {
  method: string;
  /** The path and query, such as `/api/v1/theme-drafts/my-theme?action=install`. */
  url: string;
  body: Record<string, unknown>;
  keepalive: boolean;
}

/** Answers a request with a status and a body; undefined lets the next answer try. */
export type Answer = (asked: Asked) => { status?: number; json: unknown } | Response | undefined;

/** A `fetch` that hands each request to `answer` and records it; nothing answered is a 404. */
export function server(answer: Answer): Asked[] {
  const asked: Asked[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const { body } = init ?? {};
    const request: Asked = {
      method: init?.method ?? 'GET',
      url: String(input),
      body: body instanceof FormData ? Object.fromEntries(body.entries()) : typeof body === 'string' ? JSON.parse(body) : {},
      keepalive: init?.keepalive ?? false,
    };
    asked.push(request);
    const reply = answer(request);
    if (reply instanceof Response) return reply;
    return reply ? jsonResponse(reply.json, reply.status) : jsonResponse({ error: `Nothing answers ${request.method} ${request.url}` }, 404);
  });
  return asked;
}

/** A theme a spec steers, recording what is previewed and worn. */
export function fakeAtelierTheme() {
  const setPreview = vi.fn<(preview: ThemePreview | null) => void>();
  const theme = {
    resolvedColorMode: signal<EditorMode>('light'),
    themeRevision: signal(0),
    preview: signal(null),
    activeThemeId: signal<string | null>(null),
    availableThemes: signal([
      { id: 'default', name: 'Professional Neutral', source: 'default' },
      { id: 'earl-grey', name: 'Earl Grey', source: 'bundle' },
    ]),
    setPreview,
    refreshThemes: vi.fn(async () => {}),
    setTheme: vi.fn(async () => {}),
  };
  return {
    ...theme,
    provider: { provide: ThemeService, useValue: theme },
    /** The CSS last previewed; empty when the preview is off. */
    css: () => setPreview.mock.lastCall?.[0]?.css ?? '',
  };
}

/** What was said in toasts, by kind. */
export function fakeToast() {
  const said = { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn(), dismiss: vi.fn() };
  return { ...said, provider: { provide: ToastService, useValue: said } };
}

/** Mount a component of the Atelier with a cache, a session, a theme and toasts of its own. */
export async function mountAtelier<T>(component: Type<T>, options: { inputs?: Record<string, unknown>; providers?: (Provider | EnvironmentProviders)[] } = {}) {
  const theme = fakeAtelierTheme();
  const toast = fakeToast();
  const client: QueryClient = createTestQueryClient();
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), provideTanStackQuery(() => client), fakeSession().provider, theme.provider, toast.provider, ...(options.providers ?? [])],
  });
  const fixture = TestBed.createComponent(component);
  for (const [name, value] of Object.entries(options.inputs ?? {})) fixture.componentRef.setInput(name, value);
  const element = fixture.nativeElement as HTMLElement;
  windowContainer()?.appendChild(element);
  await settle(fixture);
  return { fixture, element, theme, toast, client };
}

const nameOf = (el: Element): string => {
  const labelled = el.getAttribute('aria-labelledby');
  const label = el.getAttribute('aria-label') ?? (labelled ? document.getElementById(labelled)?.textContent : null) ?? (el.id ? document.querySelector(`label[for="${el.id}"]`)?.textContent : null);
  return (label ?? el.closest('label')?.textContent ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
};

/** The first element matching `selector` whose accessible name is `name`. */
export function named<E extends HTMLElement = HTMLElement>(selector: string, name: string, root: ParentNode = document): E {
  const found = [...root.querySelectorAll<E>(selector)].find((el) => nameOf(el) === name);
  if (!found) throw new Error(`No ${selector} named “${name}”`);
  return found;
}

export const hasNamed = (selector: string, name: string, root: ParentNode = document): boolean =>
  [...root.querySelectorAll(selector)].some((el) => nameOf(el) === name);

/** Type `text` in a field, as one input event. */
export function type(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Choose an option of a select. */
export function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Tick or clear a checkbox, or choose a radio button. */
export function tick(box: HTMLInputElement, checked = true): void {
  box.checked = checked;
  box.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Give a file picker files, as the browser does. */
export function pick(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  Object.defineProperty(input, 'value', { value: '', writable: true, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** The words of an element, white space collapsed. */
export const words = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
