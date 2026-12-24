/** What this folder's specs share: a page with the room's services on it. Imported by `*.spec.ts` files only. */

import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Injector, InjectionToken, inject, type Provider, type Type } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { $getRoot } from 'lexical';
import { vi } from 'vitest';

import { MarkdownField } from '../../ui/markdown-field';
import { RichEditor } from '../../editor/rich-editor';

import { fakeSession } from '../../testing/workspace';
import { RoomControls } from '../salon/room-controls';
import { SalonDialogRef, SalonDialogs } from '../salon/salon-dialogs';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { connectSession, openSalon } from '../salon/testing';
import { SALON_KEEPING } from '../salon-keeping/salon-keeping';
import { SALON_ROOM_PROVIDERS, connectSalonRoom } from './providers';

export const PROFILES = [
  { id: 'profile-1', name: 'Slow and Steady', provider: 'OPENAI_COMPATIBLE', modelName: 'tortoise' },
  { id: 'profile-2', name: 'Quicksilver', provider: 'OPENAI_COMPATIBLE', modelName: 'hare', isDefault: true },
];

const DRAWN = new InjectionToken<Type<unknown> | null>('the piece under test');

@Component({
  selector: 'qt-roomed-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgComponentOutlet],
  template: `
    @if (drawn) {
      <ng-container *ngComponentOutlet="drawn" />
    }
  `,
  providers: [...SALON_PROVIDERS, RoomControls, ...SALON_ROOM_PROVIDERS, ...SALON_KEEPING],
})
export class RoomedSalon {
  readonly drawn = inject(DRAWN);
  readonly session = connectSession();
  readonly dialogs = inject(SalonDialogs);
  /** The room's own services, as a piece of it would have them. */
  readonly injector = inject(Injector);

  constructor() {
    connectSalonRoom();
  }
}

/** Draws `piece` in a room; a dialog is opened with `payload`, and `closed` hears it close. */
export async function openRoom(piece: Type<unknown> | null = null, payload?: unknown, providers: Provider[] = []) {
  const closed = vi.fn();
  const salon = await openSalon(RoomedSalon, [
    { provide: DRAWN, useValue: piece },
    { provide: SalonDialogRef, useValue: new SalonDialogRef(payload, closed) },
    fakeSession().provider,
    ...providers,
  ]);
  const opened = vi.spyOn(salon.host.dialogs, 'open').mockResolvedValue();
  return { ...salon, closed, opened, get: <T>(service: Type<T>): T => salon.host.injector.get(service) };
}

/** Chooses in a select, as a person does. */
export function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

/** Types in a field, as a person does. */
export function write(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new Event('input'));
}

/** Writes at the end of a Markdown field, through its editor: jsdom types nothing itself. */
export function writeRich(fixture: ComponentFixture<unknown>, name: string, text: string): void {
  const field = fixture.debugElement
    .queryAll(By.directive(MarkdownField))
    .find((one) => (one.componentInstance as MarkdownField).ariaLabel() === name)!;
  const editor = (field.query(By.directive(RichEditor)).componentInstance as RichEditor).editor()!;
  editor.update(() => $getRoot().selectEnd().insertText(text), { discrete: true });
}
