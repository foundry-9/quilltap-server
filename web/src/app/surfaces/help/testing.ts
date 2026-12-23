import { provideZonelessChangeDetection, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideTanStackQuery } from '@tanstack/angular-query';
import { vi } from 'vitest';

import { settle } from '../../testing/dom';
import { createTestQueryClient, jsonResponse } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { windowContainer } from '../../ui/dialog-layer';
import { WorkspaceService } from '../../workspace/workspace.service';

/** Helpers for Help's specs. */

export const ADA = { id: 'c1', name: 'Ada', avatarUrl: null, hasToolCapableProfile: true };
export const BASIL = { id: 'c2', name: 'Basil', avatarUrl: '/basil.png', hasToolCapableProfile: true };

export interface Asked {
  method: string;
  url: string;
  body: unknown;
}

/** An answer: a body, a `Response`, or a function of the request that gives (or promises) either. */
export type Answer = object | ((asked: Asked) => unknown);

/** What the server says where a spec does not care. */
const PLAIN: Record<string, Answer> = {
  'GET /api/v1/help-chats?action=eligibility': { characters: [ADA, BASIL] },
  'GET /api/v1/help-chats': { chats: [] },
  'GET /api/v1/help-docs': {
    documents: [
      { slug: 'homepage', title: 'Homepage', url: '/' },
      { slug: 'characters', title: 'Characters', url: '/aurora' },
      { slug: 'character-creation', title: 'Creating Characters', url: '/aurora/new' },
      { slug: 'settings', title: 'Settings', url: '/settings' },
    ],
  },
  'GET /api/v1/help-docs?action=chat-count': { count: 9 },
};

/** A `fetch` answered by method and address (`"GET /api/v1/x"`), recording what was asked. A route may be changed later. */
export function server(routes: Record<string, Answer> = {}) {
  const table: Record<string, Answer> = { ...PLAIN, ...routes };
  const asked: Asked[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request: Asked = {
      method: init?.method ?? 'GET',
      url: String(input),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    asked.push(request);
    const route = table[`${request.method} ${request.url}`];
    if (route === undefined) return jsonResponse({ error: `Nothing answers ${request.method} ${request.url}` }, 404);
    const answer: unknown = typeof route === 'function' ? await (route as (asked: Asked) => unknown)(request) : route;
    return answer instanceof Response ? answer : jsonResponse(answer);
  });
  return { asked, table, to: (key: string) => asked.filter((one) => `${one.method} ${one.url}` === key) };
}

/** A whole reply: its frames, one after another. */
export const reply = (...frames: object[]): Response =>
  new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });

/** A reply whose frames a spec sends one at a time. */
export function heldReply() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start: (own) => void (controller = own) }));
  return {
    response,
    frame: (frame: object) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`)),
    close: () => controller.close(),
    fail: () => controller.error(new TypeError('network error')),
  };
}

/** The `done` frame that closes one character's line. */
export const done = (messageId: string | null): object => ({
  kind: 'done',
  outcome: 'finished',
  messageId,
  usage: null,
  cacheUsage: null,
  attachmentResults: null,
  toolsExecuted: false,
});

export function configureHelp() {
  const openTab = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideTanStackQuery(() => createTestQueryClient()),
      fakeSession().provider,
      { provide: WorkspaceService, useValue: { openTab } },
    ],
  });
  return { openTab };
}

/** Mount a piece of Help in the page. Call {@link configureHelp} first. */
export async function mountHelp<T>(component: Type<T>, inputs: Record<string, unknown> = {}): Promise<{ fixture: ComponentFixture<T>; element: HTMLElement }> {
  const fixture = TestBed.createComponent(component);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  windowContainer()?.appendChild(fixture.nativeElement as HTMLElement);
  await settle(fixture);
  return { fixture, element: fixture.nativeElement as HTMLElement };
}

/** Wait until `read` stops throwing, and answer what it reads. */
export const seen = <T>(read: () => T): Promise<T> => vi.waitFor(read, { timeout: 4000, interval: 10 });

export function buttonNamed(name: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find(
    (button) => (button.getAttribute('aria-label') ?? (button.textContent?.trim() || button.title)).replace(/\s+/g, ' ').trim() === name,
  );
  if (!found) throw new Error(`No button named “${name}”`);
  return found;
}

/** Type `text` in a field, as one input event. */
export function type(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
