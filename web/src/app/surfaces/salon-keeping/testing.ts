/** What this lane's specs of the Salon share. Imported by `*.spec.ts` files only. */

import { ChangeDetectionStrategy, Component, inject, type Provider } from '@angular/core';
import { vi } from 'vitest';

import type { LLMLog } from '@/lib/schemas/types';

import { MessageReveal } from '../salon/message-reveal';
import { SalonDialogs, SalonDialogsOutlet } from '../salon/salon-dialogs';
import { SALON_PIECES } from '../salon/salon-pieces';
import { SALON_LOADERS } from '../salon/salon-places';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { connectSession, openSalon } from '../salon/testing';
import { fakeSession } from '../../testing/workspace';
import { ChatUpkeep } from './chat-upkeep';
import { SALON_KEEPING } from './salon-keeping';

/** A Salon with nothing on it but the dialogs opened by name. */
@Component({
  selector: 'qt-kept-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SalonDialogsOutlet],
  template: `<qt-salon-dialogs />`,
  providers: [
    ...SALON_PROVIDERS,
    ...SALON_KEEPING,
    { provide: SALON_LOADERS, useValue: SALON_PIECES },
    { provide: MessageReveal, useValue: { reveal: vi.fn() } },
  ],
})
export class KeptSalon {
  readonly session = connectSession();
  readonly dialogs = inject(SalonDialogs);
  readonly upkeep = inject(ChatUpkeep);
  readonly reveal = inject(MessageReveal);
}

export function openKeptSalon(providers: Provider[] = []) {
  return openSalon(KeptSalon, [fakeSession().provider, ...providers]);
}

/** The dialog in front, or null. */
export function dialog(): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('[data-qt-modal]')].at(-1) ?? null;
}

/** An element's words, with runs of white space as one space. */
export function words(element: Element | null | undefined): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Write in a field as a person does. */
export function type(field: Element | null, value: string): void {
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement)) {
    throw new Error('Not a field');
  }
  field.value = value;
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

/** A field by its `aria-label`. */
export function field(root: ParentNode, label: string, nth = 0): HTMLInputElement {
  const found = root.querySelectorAll<HTMLInputElement>(`[aria-label="${label}"]`)[nth];
  if (!found) throw new Error(`No field “${label}”`);
  return found;
}

/** A logged model call, made up. */
export function log(id: string, more: Partial<LLMLog> = {}): LLMLog {
  return {
    id,
    type: 'CHAT_MESSAGE',
    provider: 'STAND_IN',
    modelName: 'stand-in-chat',
    messageId: null,
    createdAt: '2026-11-01T09:00:00.000Z',
    durationMs: 2345,
    request: { messageCount: 1, temperature: null, maxTokens: 900, toolCount: 0, messages: [{ role: 'user', content: 'Is it raining?', contentLength: 14, hasAttachments: true }] },
    response: { content: 'It is not.', contentLength: 10 },
    usage: { promptTokens: 1200, completionTokens: 34, totalTokens: 1234 },
    ...more,
  } as unknown as LLMLog;
}
