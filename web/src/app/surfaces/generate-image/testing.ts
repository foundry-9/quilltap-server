import type { ImageProfileRow } from '@/lib/query/entity-lists';

import { routedFetch, type RouteAnswer } from '../../testing/query-harness';

/** Spec helpers for the Generate Image studio. Imported by `*.spec.ts` files only. */

export const PROFILE: ImageProfileRow = {
  id: 'prof-lens',
  name: 'Brass Lens',
  provider: 'OPENAI',
  modelName: 'img-a',
  isDefault: true,
  parameters: { quality: 'standard' },
  apiKey: { id: 'key-1', label: 'Easel key', provider: 'OPENAI' } as ImageProfileRow['apiKey'],
};

export const PICTURES = [
  { id: 'link-1', filename: 'one.webp', filepath: '/api/v1/files/link-1', mimeType: 'image/webp' },
  { id: 'link-2', filename: 'two.webp', filepath: '/api/v1/files/link-2', mimeType: 'image/webp' },
];

export const QUALITY_SCHEMA = {
  groups: [
    {
      title: 'Image Parameters',
      fields: [
        {
          key: 'quality',
          label: 'Quality',
          type: 'enum',
          default: '',
          enumValues: [
            { value: '', label: '(model default)' },
            { value: 'standard', label: 'Standard' },
            { value: 'hd', label: 'HD' },
          ],
        },
        {
          key: 'size',
          label: 'Default Size',
          type: 'enum',
          default: '',
          enumValues: [
            { value: '', label: '(model default)' },
            { value: '1024x1024', label: 'Square' },
            { value: '1536x1024', label: 'Landscape' },
          ],
        },
      ],
    },
  ],
};

/**
 * Serve the studio's requests by path and `action`, whatever the rest of the
 * address says: `'GET /api/v1/image-profiles options-schema'`. What a spec
 * gives replaces the default answers.
 */
export function studioFetch(answers: Record<string, RouteAnswer> = {}) {
  const served: Record<string, RouteAnswer> = {
    'GET /api/v1/image-profiles': { profiles: [PROFILE] },
    'GET /api/v1/providers': { providers: [] },
    'GET /api/v1/characters': { characters: [] },
    'GET /api/v1/image-profiles options-schema': { optionsSchema: QUALITY_SCHEMA, loraSupport: null },
    ...answers,
  };
  const requests: Array<{ key: string; url: string; body: unknown }> = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const address = String(input);
    const url = new URL(address, 'http://quilltap.test');
    const action = url.searchParams.get('action');
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url.pathname}${action ? ` ${action}` : ''}`;
    const answer = served[key];
    const method = key.slice(0, key.indexOf(' '));
    requests.push({ key, url: address, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    return routedFetch(answer === undefined ? {} : { [`${method} ${address}`]: answer }).fetchImpl(address, init);
  };
  return { fetchImpl, requests, asked: (key: string) => requests.filter((request) => request.key === key) };
}
