import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { NextRequest } from 'next/server';

jest.mock('@/lib/files/stored-file-ref', () => ({
  resolveStoredFile: jest.fn(async () => null),
  readStoredFileBytes: jest.fn(),
}));

jest.mock('@/lib/logger', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    child: jest.fn(function (this: unknown) {
      return this;
    }),
  },
}));

describe('files item thumbnail action', () => {
  let handleGetThumbnail: typeof import('@/app/api/v1/files/[id]/actions/thumbnail').handleGetThumbnail;
  let ctx: any;

  beforeEach(() => {
    jest.clearAllMocks();

    ctx = { repos: {} };

    jest.isolateModules(() => {
      handleGetThumbnail = require('@/app/api/v1/files/[id]/actions/thumbnail').handleGetThumbnail;
    });
  });

  it('rejects invalid size parameters', async () => {
    const url = 'https://localhost:3000/api/v1/files/file-1?action=thumbnail&size=0';
    const request = {
      nextUrl: new URL(url),
    } as unknown as NextRequest;

    const response = await handleGetThumbnail(request, ctx, 'file-1');
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toBe('Invalid size parameter');
  });

  it('answers 404 for an id that names no stored file (an archive bundle has no thumbnail)', async () => {
    const request = {
      nextUrl: new URL('https://localhost:3000/api/v1/files/00000000-0000-4000-8000-0000000000a1?action=thumbnail'),
    } as unknown as NextRequest;

    const response = await handleGetThumbnail(request, ctx, '00000000-0000-4000-8000-0000000000a1');

    expect(response.status).toBe(404);
  });
});