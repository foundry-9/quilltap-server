/** Made-up disguises, ledgers and a stand-in server for the Disguises' specs. Imported by `*.spec.ts` files only. */

import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';
import type { DisguiseOrigin, DisguiseWithOrigin } from '@/lib/schemas/disguise.types';
import type { ReachableDisguise } from '@/lib/ui/disguises/reach';

import { jsonResponse, type RecordedRequest } from '../../testing/query-harness';

export const AT = '2026-12-01T10:00:00.000Z';
export const MOUNT = '55555555-5555-4555-8555-555555555555';
export const GENERAL: DisguiseOrigin = { scope: 'general', id: null, name: 'Quilltap General' };
export const PROJECT: DisguiseOrigin = { scope: 'project', id: 'p1', name: 'Ashfall' };

export function disguise(id: string, fields: Partial<DisguiseWithOrigin> = {}): DisguiseWithOrigin {
  return {
    id,
    name: id,
    aliases: [],
    pronouns: null,
    age: null,
    physicalPrompts: {},
    humanoid: true,
    outfit: [],
    imageFileId: null,
    metadata: {},
    archivedAt: null,
    createdAt: AT,
    updatedAt: AT,
    identity: null,
    description: null,
    physicalDescription: null,
    wearerNotes: null,
    folder: '',
    origin: GENERAL,
    ...fields,
  };
}

/** A disguise as a wearer's pool lists it. */
export function reachable(id: string, fields: Partial<ReachableDisguise> = {}): ReachableDisguise {
  const base = disguise(id, fields);
  return { ...base, origin: base.origin ?? GENERAL, mountPointId: MOUNT, path: `Disguises/${base.name}.md`, ...fields };
}

export const ORLOV = {
  name: 'Count Orlov',
  aliases: ['the Count'],
  pronouns: { subject: 'he', object: 'him', possessive: 'his' },
  age: 54,
  identity: 'A Russian count in exile.',
  outfit: ['Opera cloak'],
} satisfies Partial<DisguiseWithOrigin>;

/** One row of a chat's disguise ledger: a face put on, or taken off (`name` null). */
export function ledgerRow(
  entryIndex: number,
  participantId: string,
  worn: { id: string; name: string } | null,
  fields: Partial<ChatDisguiseTimelineRow> = {},
): ChatDisguiseTimelineRow {
  const at = `2026-12-0${entryIndex + 1}T10:00:00.000Z`;
  return {
    id: `row-${entryIndex}`,
    chatId: 'chat1',
    participantId,
    characterId: `of-${participantId}`,
    entryIndex,
    effectiveAt: at,
    kind: worn ? 'on' : 'off',
    disguiseId: worn?.id ?? null,
    disguiseName: worn?.name ?? null,
    snapshot: worn
      ? {
          disguiseId: worn.id,
          name: worn.name,
          aliases: [],
          pronouns: null,
          age: null,
          identity: null,
          description: null,
          physicalDescription: null,
          physicalPrompts: {},
          humanoid: true,
          wearerNotes: null,
          outfit: [],
          portraitImageId: null,
          source: null,
          takenAt: at,
        }
      : null,
    announcement: 'swap',
    knownTo: [],
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'operator',
    createdAt: at,
    ...fields,
  } as ChatDisguiseTimelineRow;
}

/** A refusal as the server words one. */
export function refusal(message: string, code: string, details: Record<string, unknown> = {}, status = 409): Response {
  return jsonResponse({ error: message, code, details: { code, ...details } }, status);
}

const EMPTY = {
  disguises: [],
  folders: [],
  images: [],
  current: null,
  letters: [],
  characters: [],
  projects: [],
  groups: [],
  wardrobeItems: [],
};

/** A `fetch` that answers by method and address (with the query, else without it); a read with no answer gets empty lists. */
export function disguisesFetch(answers: Record<string, unknown> = {}) {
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
    const body = typeof answer === 'function' ? await (answer as (r: RecordedRequest) => unknown)(request) : answer;
    return body instanceof Response ? body.clone() : jsonResponse(body ?? EMPTY);
  };
  return { fetchImpl, requests, writes: () => requests.filter((request) => request.method !== 'GET') };
}
