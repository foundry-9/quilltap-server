/**
 * `GET /api/v1/files?action=find-by-sha256` (#659): where content with this
 * hash is already stored, through the one content lookup. Reads only.
 */
import { describe, expect, it, jest, beforeEach } from '@jest/globals';
import type { NextRequest } from 'next/server';

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

import { handleFindBySha256 } from '@/app/api/v1/files/actions/find-by-sha256';

const SHA = 'ab'.repeat(32);

function request(query: string): NextRequest {
  return { nextUrl: new URL(`http://localhost/api/v1/files?action=find-by-sha256${query}`) } as unknown as NextRequest;
}

describe('files find-by-sha256 action', () => {
  let ctx: any;

  beforeEach(() => {
    ctx = {
      repos: {
        docMountFileLinks: {
          findBySha256: jest.fn(async (sha: string) => (sha === SHA ? [
            { id: 'link-1', mountPointId: 'mp-1', relativePath: 'photos/quay.webp', fileName: 'quay.webp', fileSizeBytes: 12, createdAt: '2026-12-01T00:00:00.000Z' },
            { id: 'link-2', mountPointId: 'mp-2', relativePath: 'notes/quay.webp', fileName: 'quay.webp', fileSizeBytes: 12, createdAt: '2026-12-02T00:00:00.000Z' },
          ] : [])),
        },
        docMountLinkMeta: {
          findByLinkIds: jest.fn(async () => new Map([['link-1', { category: 'IMAGE' }]])),
        },
        docMountPoints: {
          findById: jest.fn(async (id: string) => (id === 'mp-1' ? { id, name: 'Quilltap Uploads' } : null)),
        },
      },
    };
  });

  it('lists every link holding the content, with its store and whether it is filed', async () => {
    const response = await handleFindBySha256(request(`&sha256=${SHA.toUpperCase()}`), ctx);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.sha256).toBe(SHA);
    expect(body.matches).toEqual([
      expect.objectContaining({ linkId: 'link-1', storeName: 'Quilltap Uploads', filed: true, category: 'IMAGE', sizeBytes: 12 }),
      expect.objectContaining({ linkId: 'link-2', storeName: null, filed: false, category: null }),
    ]);
  });

  it('answers an empty list for content not stored here', async () => {
    const response = await handleFindBySha256(request(`&sha256=${'0'.repeat(64)}`), ctx);
    expect(response.status).toBe(200);
    expect((await response.json()).matches).toEqual([]);
  });

  it('rejects a value that is not a SHA-256', async () => {
    const response = await handleFindBySha256(request('&sha256=nope'), ctx);
    expect(response.status).toBe(400);
    expect(ctx.repos.docMountFileLinks.findBySha256).not.toHaveBeenCalled();
  });
});
