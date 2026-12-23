/** What this folder's specs share: a chat with its dialogs, and the presses a person makes. Imported by `*.spec.ts` files only. */

import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import type { Chat, Message } from '@/lib/ui/salon/types';

import { WorkspaceService } from '../../workspace/workspace.service';
import { SalonDialogs, SalonDialogsOutlet } from '../salon/salon-dialogs';
import { SALON_PIECES } from '../salon/salon-pieces';
import { SALON_LOADERS } from '../salon/salon-places';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { SalonServer, button, connectSession, openSalon } from '../salon/testing';

/** A chat with nothing drawn but the dialogs opened from it. */
@Component({
  selector: 'qt-dialogs-only-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SalonDialogsOutlet],
  template: `<qt-salon-dialogs />`,
  providers: [...SALON_PROVIDERS, { provide: SALON_LOADERS, useValue: SALON_PIECES }],
})
export class DialogsOnlySalon {
  readonly session = connectSession();
  readonly dialogs = inject(SalonDialogs);
}

/** Opens the chat, with a server that answers as told and a workspace that notes the tabs asked for. */
export async function openDialogs(answers: Record<string, unknown>, chat: Partial<Chat> = {}, lines: Message[] = []) {
  const server = new SalonServer(lines, chat, answers);
  const tabs: unknown[][] = [];
  const salon = await openSalon(DialogsOnlySalon, [
    { provide: WorkspaceService, useValue: { openTab: (...asked: unknown[]) => tabs.push(asked) } },
  ]);
  return { ...salon, server, tabs };
}

export const dialog = (): HTMLElement => {
  const open = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!open) throw new Error('No dialog is open');
  return open;
};

/** What is written under `root`, the words of each element apart from the next one's. */
export function words(root: ParentNode = document.body): string {
  const said: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) said.push(walker.currentNode.textContent ?? '');
  return said.join(' ').replace(/\s+/g, ' ').trim();
}

export const press = (name: string, root: ParentNode = document.body): void => button(root, name).click();

/** Types over what a field holds. */
export function fill(field: Element | null, value: string): void {
  const input = field as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

export function choose(field: Element | null, value: string): void {
  const select = field as HTMLSelectElement;
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

/** The control of the parameter at `path` in a tool's form. */
export function control<T extends Element = HTMLInputElement>(path: string, tag = 'input, select, textarea'): T {
  const found = document.querySelector(`[data-field="${path}"]`)?.querySelector<T>(tag);
  if (!found) throw new Error(`No control for ${path}`);
  return found;
}

/** The box or button whose own label says `text`. */
export function labelled(text: string, root: ParentNode = document.body): HTMLInputElement {
  const label = [...root.querySelectorAll('label')].find((one) => words(one).startsWith(text) && one.querySelector('input'));
  if (!label) throw new Error(`Nothing labelled “${text}”`);
  return label.querySelector('input')!;
}
