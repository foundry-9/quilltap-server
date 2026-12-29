/** What the settings cards' specs share: a chat-settings row that keeps what is saved to it. Imported by `*.spec.ts` files only. */

import type { Provider, Type } from '@angular/core';

import { laySettingsOver } from '@/lib/settings/chat-settings-row';

import { jsonResponse, type RecordedRequest, type RouteAnswer } from '../../testing/query-harness';
import { DataFeedback } from '../../data/feedback';
import { ToastService } from '../../ui/toast.service';
import { ChatSettingsState } from '../settings/chat-settings-state';
import { mountSettings } from '../settings/spec-harness';

type Json = Record<string, unknown>;

export const CONNECTIONS = [
  { id: 'prim', name: 'Prim', provider: 'OPENAI', modelName: 'gpt-prim', isDefault: true, supportsImageUpload: true },
  { id: 'spare', name: 'Spare', provider: 'OLLAMA', modelName: 'llama', isCheap: true, isDangerousCompatible: true },
];
export const IMAGES = [
  { id: 'brush', name: 'Brush', provider: 'OPENAI', modelName: 'image-1', isDefault: true },
  { id: 'daub', name: 'Daub', provider: 'GROK', modelName: 'image-2', isDangerousCompatible: true },
];

/** The writers' way of speaking, as the app wires it. */
export const SPOKEN: Provider = { provide: DataFeedback, useExisting: ToastService };

/** Mount a card over the chat-settings row `row`. A save is laid over the row, as the server does, and answered with it; `refuse` turns saves away. */
export async function mountChatCard<T>(component: Type<T>, row: Json = {}, { refuse, routes = {} }: { refuse?: string; routes?: Record<string, RouteAnswer> } = {}) {
  let stored: Json = { conciergeSettings: { enabled: true }, ...row };
  const bed = await mountSettings(component, {
    providers: [ChatSettingsState, SPOKEN],
    routes: {
      'GET /api/v1/settings/chat': () => stored,
      'PUT /api/v1/settings/chat': ({ body }: RecordedRequest) => {
        if (refuse) return jsonResponse({ error: refuse }, 400);
        stored = laySettingsOver(stored, body as Json);
        return stored;
      },
      'GET /api/v1/connection-profiles': { profiles: CONNECTIONS },
      'GET /api/v1/image-profiles': { profiles: IMAGES },
      ...routes,
    },
  });
  return { ...bed, saves: () => sent(bed.requests, 'PUT', '/api/v1/settings/chat') };
}

/** The bodies sent to an address. */
export function sent(requests: readonly RecordedRequest[], method: string, address: string): unknown[] {
  return requests.filter((one) => one.method === method && one.url.startsWith(address)).map((one) => one.body);
}

const words = (element: Element) => (element.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The control a label beginning with `name` names, or one whose own `aria-label` it is. */
export function control<E extends HTMLElement = HTMLInputElement>(name: string, root: ParentNode = document): E {
  const labelled = [...root.querySelectorAll('label')].find((one) => words(one).startsWith(name) && one.control)?.control;
  const named = [...root.querySelectorAll<HTMLElement>('input, select, textarea, [role="switch"]')].find((one) => one.getAttribute('aria-label') === name);
  const found = named ?? labelled;
  if (!found) throw new Error(`No control named ${name}`);
  return found as unknown as E;
}

/** Choose an option of a select by its value. */
export function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Leave a field. */
export function blur(element: HTMLElement): void {
  element.dispatchEvent(new FocusEvent('blur'));
}
