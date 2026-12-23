/** What the data dialogs' specs share. Imported by `*.spec.ts` files only. */

import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { Type } from '@angular/core';
import { vi } from 'vitest';

import { settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';

export const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
export const words = () => (dialog()?.textContent ?? '').replace(/\s+/g, ' ').trim();
export const button = (label: string) =>
  [...dialog().querySelectorAll('button')].filter((one) => (one.getAttribute('aria-label') ?? one.textContent)?.trim() === label).at(-1)!;
/** The checkbox or radio whose label begins with these words. */
export const box = (label: string) =>
  [...dialog().querySelectorAll('label')].find((one) => one.textContent?.trim().startsWith(label))!.querySelector('input')!;

/** Mount a dialog, open, and count what it says to its card. */
export function openDialog<T extends { closed: { subscribe: (fn: () => void) => unknown } }>(component: Type<T>) {
  const fixture: ComponentFixture<T> = TestBed.createComponent(component);
  fixture.componentRef.setInput('open', true);
  const closed = vi.fn(() => fixture.componentRef.setInput('open', false));
  fixture.componentInstance.closed.subscribe(closed);
  fixture.detectChanges();
  return {
    fixture,
    closed,
    reopen: () => fixture.componentRef.setInput('open', true),
    /** Render until `check` stops throwing. */
    until: (check: () => void) =>
      vi.waitFor(async () => {
        await settle(fixture);
        check();
      }),
  };
}

/** Hand a file to the step's file input. */
export function pick(file: File | null): void {
  const input = dialog().querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: file ? [file] : [] });
  input.dispatchEvent(new Event('change'));
}

/** A drag event of jsdom's, which has no `DataTransfer`. */
export function drag(type: string, file?: File): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { files: file ? [file] : [] } });
  return event;
}

/** An answer the spec gives when it chooses to. */
export function later<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export interface Asked {
  url: string;
  method: string;
  body: BodyInit | null | undefined;
}

/** A `fetch` answered by method and address; every request is kept. */
export function answers(routes: Record<string, () => unknown>): Asked[] {
  const asked: Asked[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    asked.push({ url, method, body: init.body });
    const route = routes[`${method} ${url}`];
    if (!route) return jsonResponse({ error: `No route for ${method} ${url}` }, 404);
    const answer = await route();
    return answer instanceof Response ? answer : jsonResponse(answer);
  });
  return asked;
}

/** The one upload the restore dialog makes, driven by the spec (`fetch` cannot say how far an upload has got). */
export class FakeUpload {
  static made: FakeUpload[] = [];
  readonly upload: { onprogress?: (event: Partial<ProgressEvent>) => void } = {};
  readonly headers: Record<string, string> = {};
  status = 0;
  responseText = '';
  sent: unknown;
  address = '';
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;

  constructor() {
    FakeUpload.made.push(this);
  }
  open(method: string, url: string): void {
    this.address = `${method} ${url}`;
  }
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  send(body: unknown): void {
    this.sent = body;
  }
  answer(status: number, body: unknown): void {
    this.status = status;
    this.responseText = typeof body === 'string' ? body : JSON.stringify(body);
    this.onload?.();
  }
}
