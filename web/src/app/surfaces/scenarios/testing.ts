import type { ComponentFixture } from '@angular/core/testing';
import { expect, vi } from 'vitest';

import type { BrowserScenario, BrowserSource } from '@/lib/ui/scenario/scenario-browser';
import type { Scenario } from '@/lib/ui/scenario/scenario-file';

import { settle } from '../../testing/dom';
import { routedFetch, type RecordedRequest, type RouteAnswer } from '../../testing/query-harness';

/** Helpers for the scenarios specs: made-up scenarios, a server for them, and the page's parts by name. */

export function scenario(overrides: Partial<Scenario> = {}): Scenario {
  return {
    path: 'Scenarios/tavern.md',
    filename: 'tavern',
    name: 'The Tavern',
    description: 'A cozy inn at the crossroads.',
    isDefault: false,
    rawIsDefault: false,
    archived: false,
    body: 'Once upon a time.',
    lastModified: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function browserScenario(overrides: Partial<BrowserScenario> = {}): BrowserScenario {
  return {
    path: 'Scenarios/the-attic.md',
    filename: 'the-attic.md',
    name: 'The Attic',
    isDefault: false,
    archived: false,
    excerpt: 'Dust, trunks and a single round window.',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

export function browserSource(overrides: Partial<BrowserSource> = {}): BrowserSource {
  return { scope: 'project', id: 'proj-1', name: 'Glasshouse', mountPointId: 'mp-proj-1', scenarios: [], warnings: [], ...overrides };
}

export interface BuilderServer {
  requests: RecordedRequest[];
  /** The bodies of the build requests, in order. */
  builds: Record<string, unknown>[];
}

/**
 * Stub `fetch` with `routes`, and answer each build with the next of `runs`:
 * the frames of its stream. A run given null stays open until it is stopped.
 */
export function stubServer(routes: Record<string, RouteAnswer>, runs: (object[] | null)[] = []): BuilderServer {
  const { fetchImpl, requests } = routedFetch(routes);
  const builds: Record<string, unknown>[] = [];
  const encoder = new TextEncoder();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== '/api/v1/scenario-builder?action=build') return fetchImpl(input, init);
    builds.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const frames = runs.shift();
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const frame of frames ?? []) controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
          if (frames) controller.close();
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
        },
      }),
    );
  });
  return { requests, builds };
}

/** The frame a finished run ends with. */
export const sceneFrame = (text: string) => ({ kind: 'agentResult', result: { scenario: text } });

export const pageText = () => document.documentElement.textContent!.replace(/\s+/g, ' ');

export const button = (name: string, root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent!.replace(/\s+/g, ' ').trim()) === name,
  )!;

export const dialogNamed = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].find(
    (d) => document.getElementById(d.getAttribute('aria-labelledby') ?? '')?.textContent?.trim() === title,
  );

/** The control a visible label names. */
export function labelled<T extends HTMLElement = HTMLInputElement>(label: string): T {
  const found = [...document.querySelectorAll('label')].find((l) => l.textContent!.replace(/\s+/g, ' ').trim() === label)!;
  return (found.htmlFor ? document.getElementById(found.htmlFor) : found.querySelector('input')) as T;
}

export async function type(fixture: ComponentFixture<unknown>, target: HTMLInputElement, value: string): Promise<void> {
  target.value = value;
  target.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(fixture);
}

export async function choose(fixture: ComponentFixture<unknown>, target: HTMLSelectElement, value: string): Promise<void> {
  target.value = value;
  target.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(fixture);
}

/** Let the page settle until `check` passes. */
export const until = (fixture: ComponentFixture<unknown>, check: () => void) =>
  vi.waitFor(async () => {
    await settle(fixture);
    check();
  });

export const sees = (fixture: ComponentFixture<unknown>, words: string) =>
  until(fixture, () => expect(pageText()).toContain(words));
