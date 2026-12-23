/** Made-up objects and a stand-in server for the Inventory's specs. Imported by `*.spec.ts` files only. */

import type { InventoryOrigin, ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { jsonResponse, type RecordedRequest } from '../../testing/query-harness';

const AT = '2026-10-18T00:00:00.000Z';

export const OWN: InventoryOrigin = { scope: 'character', id: 'c1', name: 'Bertram' };
export const PROJECT: InventoryOrigin = { scope: 'project', id: 'p1', name: 'The Quest' };

export function thing(id: string, fields: Partial<ResolvedInventoryItem> = {}): ResolvedInventoryItem {
  return {
    id,
    kind: 'item',
    name: id,
    title: null,
    description: null,
    imageDescription: null,
    showInAvatar: false,
    equippedByDefault: false,
    maxEquipped: 1,
    canCopy: false,
    isArchetype: false,
    parentId: null,
    itemIds: [],
    metadata: {},
    folder: '',
    archivedAt: null,
    createdAt: AT,
    updatedAt: AT,
    origin: OWN,
    ...fields,
  };
}

export const SWORD = thing('sword', { title: 'Excalibur', svg: '<svg viewBox="0 0 1 1"><rect/></svg>', imageFileId: 'f1' });
export const RING = thing('ring', { name: 'signet ring', emoji: '💍', equippedByDefault: true });
export const LAMP = thing('lamp', { name: 'lantern', canCopy: true });
export const BOW = thing('bow', { name: 'magic bow', isArchetype: true, origin: PROJECT, description: 'Never misses.' });
export const KIT = thing('kit', { name: "ranger's loadout", kind: 'kit', itemIds: ['bow', 'lamp'] });
export const THINGS = [SWORD, RING, LAMP, BOW, KIT];

/** A refusal as the server words one. */
export function refusal(message: string, code: string, details: Record<string, unknown> = {}, status = 409): Response {
  return jsonResponse({ error: message, details: { code, ...details } }, status);
}

/**
 * A `fetch` that answers by method and address, the query left out, so a spec
 * names only what it is about. `answers` is tried first; a read with no answer
 * gets an empty list of everything.
 */
export function inventoryFetch(answers: Record<string, unknown | ((request: RecordedRequest) => unknown)> = {}) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const request: RecordedRequest = {
      url,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      signal: init?.signal,
    };
    requests.push(request);
    const address = `${method} ${url}`;
    const key = [address, address.split('?')[0]].find((candidate) => candidate in answers);
    const answer = key ? answers[key] : undefined;
    const body = typeof answer === 'function' ? (answer as (r: RecordedRequest) => unknown)(request) : answer;
    if (body instanceof Response) return body.clone();
    return jsonResponse(body ?? { items: [], folders: [], images: [], current: null, characters: [], projects: [], groups: [] });
  };
  return { fetchImpl, requests, writes: () => requests.filter((request) => request.method !== 'GET') };
}
