/** Made-up entries and a stand-in server for the Atlas's specs. Imported by `*.spec.ts` files only. */

import type { AtlasEntryWithOrigin, AtlasOrigin } from '@/lib/schemas/atlas.types';

import { jsonResponse, type RecordedRequest } from '../../testing/query-harness';

const AT = '2026-11-10T00:00:00.000Z';

export const GENERAL: AtlasOrigin = { scope: 'general', id: null, name: 'Quilltap General' };
export const PROJECT: AtlasOrigin = { scope: 'project', id: 'p1', name: 'The Quest' };

export function entry(id: string, fields: Partial<AtlasEntryWithOrigin> = {}): AtlasEntryWithOrigin {
  return {
    id,
    name: id,
    aliases: [],
    alwaysOn: false,
    graphicPrompt: null,
    knowledge: null,
    imageFileId: null,
    emoji: null,
    svg: null,
    metadata: {},
    folder: '',
    archivedAt: null,
    createdAt: AT,
    updatedAt: AT,
    origin: GENERAL,
    ...fields,
  } as AtlasEntryWithOrigin;
}

export const CONVERTIBLE = entry('car', {
  name: 'Convertible',
  aliases: ['lander'],
  graphicPrompt: 'A cream 1930s roadster',
  imageFileId: 'f1',
});
export const LIGHTHOUSE = entry('tower', { name: 'The Lighthouse', alwaysOn: true, emoji: '🗼', graphicPrompt: 'White, with a red band' });
export const ENGINE = entry('engine', { name: 'Difference Engine', folder: 'Devices/Brass' });
export const ENTRIES = [LIGHTHOUSE, CONVERTIBLE, ENGINE];

/** A refusal as the server words one. */
export function refusal(message: string, code: string, details: Record<string, unknown> = {}, status = 409): Response {
  return jsonResponse({ error: message, details: { code, ...details } }, status);
}

/** A `fetch` that answers by method and address (with the query, else without it); a read with no answer gets empty lists. */
export function atlasFetch(answers: Record<string, unknown> = {}) {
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
    return jsonResponse(
      body ?? { entries: [], folders: [], overlaps: [], images: [], current: null, characters: [], projects: [], groups: [], profiles: [] },
    );
  };
  return { fetchImpl, requests, writes: () => requests.filter((request) => request.method !== 'GET') };
}
