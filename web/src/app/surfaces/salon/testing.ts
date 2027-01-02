/**
 * What the Salon's specs share: a server that holds one made-up chat, whose
 * turns a spec feeds frame by frame, and a page to draw a piece of the Salon in.
 * Imported by `*.spec.ts` files only.
 */

import { ChangeDetectionStrategy, Component, inject, signal, type Provider, type Type } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { vi } from 'vitest';

import type { StreamFrame } from '@/lib/chat/stream-frames';
import type { Chat, Message, Participant } from '@/lib/ui/salon/types';

import { DataFeedback } from '../../data/feedback';
import { RealtimeService } from '../../data/realtime.service';
import { mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { SALON_LOADERS, type Loader, type SalonLoaders } from './salon-places';
import { SALON_PROVIDERS, SalonSession } from './salon-session';

export const CHAT_ID = 'chat-1';

export function seat(id: string, name: string, controlledBy: 'llm' | 'user' = 'llm', more: object = {}): Participant {
  return {
    id,
    type: 'CHARACTER',
    controlledBy,
    isActive: true,
    status: 'active',
    displayOrder: 0,
    character: { id: `character-${id}`, name, title: null, avatarUrl: null },
    ...more,
  } as unknown as Participant;
}

let minute = 0;

export function message(id: string, role: 'USER' | 'ASSISTANT' | 'TOOL', content: string, more: Partial<Message> = {}): Message {
  minute += 1;
  return {
    id,
    role,
    content,
    createdAt: new Date(Date.UTC(2026, 10, 1, 9, minute)).toISOString(),
    participantId: role === 'USER' ? 'seat-ada' : 'seat-percival',
    ...more,
  } as Message;
}

const ADA = seat('seat-ada', 'Ada Thimble', 'user');
const PERCIVAL = seat('seat-percival', 'Percival Quoin');

/** A stream a spec writes to, frame by frame. */
export class HeldTurn {
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  readonly response: Response;

  constructor() {
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void (this.controller = controller) });
    this.response = new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  }

  frame(...frames: Array<StreamFrame | Record<string, unknown>>): void {
    for (const frame of frames) this.controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`));
  }

  end(): void {
    this.controller.close();
  }
}

export interface SalonRequest {
  method: string;
  path: string;
  body: unknown;
}

type Answer = unknown | ((request: SalonRequest) => unknown);

/** The server of one chat. `answers` maps `"METHOD path"` (the query string included) to a body or a `Response`. */
export class SalonServer {
  chat: Chat;
  readonly requests: SalonRequest[] = [];
  readonly answers: Record<string, Answer>;

  constructor(messages: Message[] = [], chat: Partial<Chat> = {}, answers: Record<string, Answer> = {}) {
    this.chat = {
      id: CHAT_ID,
      title: 'Tea at Four',
      participants: [ADA, PERCIVAL],
      user: { id: 'user-1', name: 'Local User' },
      isPaused: false,
      ...chat,
      messages,
    } as unknown as Chat;
    this.answers = answers;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => this.fetch(String(input), init));
  }

  asked(method: string, start: string): SalonRequest[] {
    return this.requests.filter((request) => request.method === method && request.path.startsWith(start));
  }

  private async fetch(path: string, init?: RequestInit): Promise<Response> {
    const method = (init?.method ?? 'GET').toUpperCase();
    const request = { method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body };
    this.requests.push(request);
    const given = this.answers[`${method} ${path}`] ?? this.standing(method, path);
    const answer = typeof given === 'function' ? await (given as (r: SalonRequest) => unknown)(request) : given;
    return answer instanceof Response ? answer : jsonResponse(answer);
  }

  private standing(method: string, path: string): unknown {
    if (path === `/api/v1/chats/${CHAT_ID}`) return method === 'GET' ? { chat: this.chat } : {};
    if (path.startsWith(`/api/v1/messages?chatId=${CHAT_ID}&action=transcript`)) return { messages: this.chat.messages };
    if (path === '/api/v1/settings/chat') return this.answers['settings'] ?? {};
    if (path.endsWith('action=avatar-timeline')) return { data: [] };
    if (path.startsWith('/api/v1/memories')) return { memoryCount: 0 };
    return method === 'GET' ? jsonResponse({ error: `No answer for ${path}` }, 404) : {};
  }
}

/** The realtime hints a spec sends by hand. The topic `all` runs every listener, as the service does. */
export class FakeRealtime {
  readonly connected = signal(true);
  private readonly listeners: Array<{ topic: string; onChange: () => void }> = [];

  onTopic(topic: string, onChange: () => void): void {
    this.listeners.push({ topic, onChange });
  }

  hint(topic: string): void {
    for (const listener of this.listeners) if (topic === 'all' || listener.topic === topic) listener.onChange();
  }

  refetchInterval = () => false;
  fallbackPoll = () => {};
  refreshUnlessConnected = () => Promise.resolve();
  subscribe = () => () => {};
}

export interface OpenSalon<T> {
  fixture: ComponentFixture<T>;
  element: HTMLElement;
  host: T;
  session: SalonSession;
  realtime: FakeRealtime;
  toasts: Record<'success' | 'error' | 'info' | 'warning' | 'show' | 'dismiss', ReturnType<typeof vi.fn>>;
  confirm: ReturnType<typeof vi.fn>;
  /** Waits until `check` passes, the page settled each time. */
  until: (check: () => void) => Promise<void>;
}

/** Base of a spec's page: it provides the Salon's services and connects the session. */
export function connectSession(): SalonSession {
  const session = inject(SalonSession);
  session.connect(CHAT_ID, { scrollOnUserMessage: () => {}, scrollOnStreamComplete: () => {}, scrollAfterDelete: () => {} });
  return session;
}

/** A page with nothing on it. */
@Component({ selector: 'qt-bare-salon', changeDetection: ChangeDetectionStrategy.OnPush, template: '', providers: SALON_PROVIDERS })
export class BareSalon {
  readonly session = connectSession();
}

@Component({ selector: 'qt-blank-dialog', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class BlankDialog {}

/** The same loader, whatever is asked for. */
function always<Name extends string>(load: Loader): Record<Name, Loader> {
  return new Proxy({} as Record<Name, Loader>, { get: () => load });
}

/** Pieces whose chunks never come, and dialogs with nothing on them: a spec that is about either provides `SALON_PIECE_PROVIDERS`. */
const BLANK_LOADERS: SalonLoaders = {
  pieces: always(() => new Promise(() => undefined)),
  dialogs: always(() => Promise.resolve(BlankDialog)),
};

/** Draws `component` (which has a `session`) and waits for the chat to be read. */
export async function openSalon<T extends { session: SalonSession }>(component: Type<T>, providers: Provider[] = []): Promise<OpenSalon<T>> {
  const toasts = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), show: vi.fn(), dismiss: vi.fn() };
  const confirm = vi.fn().mockResolvedValue(true);
  const realtime = new FakeRealtime();
  configureQueryTestBed(createTestQueryClient(), [
    { provide: ToastService, useValue: toasts },
    { provide: DataFeedback, useValue: toasts },
    { provide: DialogService, useValue: { confirm } },
    { provide: RealtimeService, useValue: realtime },
    { provide: SALON_LOADERS, useValue: BLANK_LOADERS },
  ]);
  const { fixture, element } = mount(component, providers);
  const until = (check: () => void) =>
    vi.waitFor(async () => {
      await settle(fixture);
      check();
    });
  const session = fixture.componentInstance.session;
  await until(() => {
    if (session.data.loading()) throw new Error('still loading');
  });
  return { fixture, element, host: fixture.componentInstance, session, realtime, toasts, confirm, until };
}

/** A button by its accessible name. */
export function button(root: ParentNode, name: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (candidate) => (candidate.getAttribute('aria-label') ?? candidate.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`No button “${name}”`);
  return found;
}
