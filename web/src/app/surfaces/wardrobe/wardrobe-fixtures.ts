/** Made-up garments and a stand-in server for the Wardrobe's specs. Imported by `*.spec.ts` files only. */

import { type ComponentFixture } from '@angular/core/testing';

import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';
import type { WardrobeOrigin } from '@/lib/wardrobe/wardrobe-container';

import { settle } from '../../testing/dom';
import { jsonResponse, type RecordedRequest } from '../../testing/query-harness';

const AT = '2026-10-18T00:00:00.000Z';

export const HERS = 'c1';
export const OWN: WardrobeOrigin = { scope: 'character', id: HERS, name: 'Cosima' };
export const PROJECT: WardrobeOrigin = { scope: 'project', id: 'p1', name: 'Blackwood' };
export const GENERAL: WardrobeOrigin = { scope: 'general', id: null, name: 'Quilltap General' };

/** One of Cosima's own garments, unless `fields` say otherwise. */
export function garment(id: string, title: string, fields: Partial<TierItem> = {}): TierItem {
  return {
    id,
    title,
    characterId: HERS,
    types: ['top'],
    description: null,
    imagePrompt: null,
    appropriateness: null,
    isDefault: false,
    componentItemIds: [],
    replace: false,
    pronounGuidance: [],
    folder: '',
    archivedAt: null,
    imageFileId: null,
    createdAt: AT,
    updatedAt: AT,
    origin: OWN,
    ...fields,
  } as TierItem;
}

/** A garment hanging in a shared wardrobe. */
export function shared(id: string, title: string, origin: WardrobeOrigin, fields: Partial<TierItem> = {}): TierItem {
  return garment(id, title, { characterId: null, origin, ...fields });
}

export const SHIRT = garment('shirt', 'Linen Shirt');
export const HAT = garment('hat', 'Straw Hat', { types: ['accessories'] });
export const BOOTS = garment('boots', 'Walking Boots', { types: ['footwear'] });
export const RAMBLER = garment('rambler', 'Country Rambler', {
  types: ['accessories', 'footwear'],
  componentItemIds: ['hat', 'boots'],
});
export const WORN = { top: ['shirt'], bottom: [], footwear: [], accessories: [], hair: [] };
export const BARE = { top: [], bottom: [], footwear: [], accessories: [], hair: [] };

/** What a request answers with: a body, a `Response`, or a function of the request. */
export type Answers = Record<string, unknown | ((request: RecordedRequest) => unknown)>;

/**
 * A `fetch` that answers by method and address, tried whole and then without
 * the query, so a spec names only what it is about. A read with no answer gets
 * an empty list of everything.
 */
export function wardrobeFetch(answers: Answers = {}) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body ?? undefined);
    const request: RecordedRequest = { url, method, body, signal: init?.signal };
    requests.push(request);
    const address = `${method} ${url}`;
    const key = [address, address.split('?')[0]].find((candidate) => candidate in answers);
    const answer = key ? answers[key] : undefined;
    const given = await (typeof answer === 'function' ? (answer as (r: RecordedRequest) => unknown)(request) : answer);
    if (given instanceof Response) return given.clone();
    return jsonResponse(
      given ?? {
        wardrobeItems: [],
        folders: [],
        images: [],
        current: null,
        characters: [],
        projects: [],
        groups: [],
        profiles: [],
        instructions: null,
      },
    );
  };
  return { fetchImpl, requests, writes: () => requests.filter((request) => request.method !== 'GET') };
}

// ---- finding and working controls -------------------------------------------------

/** What a control is called: its `aria-label`, else its text, else its tooltip. */
const nameOf = (element: HTMLElement): string =>
  (element.getAttribute('aria-label') ?? (element.textContent?.trim() || element.title)).replace(/\s+/g, ' ').trim();

/** Every button (tabs, options and menu entries included) with exactly this name. */
export function buttons(name: string, root: ParentNode = document): HTMLButtonElement[] {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].filter((button) => nameOf(button) === name);
}

/** The first such button; throws when there is none. */
export function button(name: string, root: ParentNode = document): HTMLButtonElement {
  const [found] = buttons(name, root);
  if (!found) throw new Error(`No button named “${name}”`);
  return found;
}

/** The control a `<label>` with this text names, whether it wraps it or points at it. */
export function field<T extends HTMLElement = HTMLInputElement>(label: string, root: ParentNode = document): T {
  const named = root.querySelector<T>(`:is(input, select, textarea)[aria-label="${label}"]`);
  if (named) return named;
  const element = [...root.querySelectorAll('label')].find((candidate) =>
    candidate.textContent!.replace(/\s+/g, ' ').trim().startsWith(label),
  );
  const control = element?.htmlFor
    ? document.getElementById(element.htmlFor)
    : element?.querySelector('input, select, textarea');
  if (!control) throw new Error(`No field labelled “${label}”`);
  return control as T;
}

/** The gestures of a person at one fixture, each settled before it answers. */
export function person<T>(fixture: () => ComponentFixture<T>) {
  const settled = () => settle(fixture());
  return {
    click: async (target: HTMLElement) => {
      target.click();
      await settled();
    },
    type: async (target: HTMLInputElement | HTMLTextAreaElement, text: string) => {
      target.value = text;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      await settled();
    },
    choose: async (target: HTMLSelectElement, value: string) => {
      target.value = value;
      target.dispatchEvent(new Event('change', { bubbles: true }));
      await settled();
    },
  };
}
