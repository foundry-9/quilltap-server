/** What the generators' specs share: an event stream a spec sends by hand, and a mount for a component in the page. Imported by `*.spec.ts` files only. */

import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import '../../editor/spec-harness';
import type { RouteAnswer } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { mountAurora } from '../aurora/spec-harness';

/** The answer to a POST that streams events: `send` puts one on the wire, `end` closes it. */
export function eventStream() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (own) => void (controller = own) });
  const send = (...events: object[]) => {
    for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
  };
  return {
    /** Give it as the route's answer. */
    answer: () => new Response(body, { status: 200 }),
    send,
    end: () => controller.close(),
    /** Send these and close. */
    finish: (...events: object[]) => {
      send(...events);
      controller.close();
    },
  };
}

/** A route that streams these events at once. */
export const streamed =
  (...events: object[]) =>
  (): Response => {
    const stream = eventStream();
    stream.finish(...events);
    return stream.answer();
  };

export const PROFILES = {
  profiles: [
    { id: 'p1', name: 'House model', provider: 'OPENAI', modelName: 'plain-1', isDefault: false },
    { id: 'p2', name: 'Fine model', provider: 'OPENAI', modelName: 'fine-2', isDefault: true, isCheap: true },
  ],
};

/** `component` in the page, over `routes`, with the outputs named recorded in order. */
export async function show<T extends object>(
  component: Type<T>,
  { routes = {}, inputs = {}, outputs = [] }: { routes?: Record<string, RouteAnswer>; inputs?: Record<string, unknown>; outputs?: string[] } = {},
) {
  const bed = await mountAurora(component, { routes: { 'GET /api/v1/connection-profiles': PROFILES, ...routes }, inputs });
  const heard: Array<[name: string, value: unknown]> = [];
  for (const name of outputs) {
    const output = (bed.fixture.componentInstance as Record<string, { subscribe(listen: (value: unknown) => void): unknown }>)[name];
    output!.subscribe((value) => heard.push([name, value]));
  }
  return { ...bed, heard, asked: (address: string) => bed.requests.filter(({ method, url }) => `${method} ${url}` === address) };
}

/** Answer every confirmation with `answer`, and record what was asked. */
export function answerConfirmations(answer: boolean) {
  return vi.spyOn(TestBed.inject(DialogService), 'confirm').mockResolvedValue(answer);
}

/** The checkbox or radio whose label begins with `label`. */
export function tick(label: string, root: ParentNode = document): HTMLInputElement {
  const found = [...root.querySelectorAll<HTMLInputElement>('input[type=checkbox], input[type=radio]')].find((one) =>
    (one.closest('label')?.textContent ?? '').replace(/\s+/g, ' ').trim().startsWith(label),
  );
  if (!found) throw new Error(`Nothing to tick labelled ${label}`);
  return found;
}
