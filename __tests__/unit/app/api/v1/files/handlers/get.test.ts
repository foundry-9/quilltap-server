import { describe, expect, it, jest, beforeEach } from '@jest/globals';
import { NextRequest } from 'next/server';

jest.mock('@/lib/logger', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

import { handleGet } from '@/app/api/v1/files/handlers/get';

describe('files collection GET handler', () => {
  let ctx: any;

  beforeEach(() => {
    ctx = {
      user: { id: 'user-1' },
      repos: {
        files: {
          findAll: jest.fn(),
        },
        docMountLinkAliases: { findLinkIdsByLegacyFileIds: jest.fn(async () => new Map()), findLegacyFileIdsByLinkId: jest.fn(async () => []) },
      },
    };
  });

  it('filters general files and sorts by createdAt descending', async () => {
    ctx.repos.files.findAll.mockResolvedValue([
      {
        id: 'file-1',
        originalFilename: 'older.txt',
        mimeType: 'text/plain',
        size: 10,
        category: 'DOCUMENT',
        description: null,
        projectId: null,
        folderPath: '/',
        storageKey: 'files/older.txt',
        width: null,
        height: null,
        fileStatus: 'ok',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
      {
        id: 'file-2',
        originalFilename: 'project.txt',
        mimeType: 'text/plain',
        size: 20,
        category: 'DOCUMENT',
        description: null,
        projectId: 'project-1',
        folderPath: '/',
        storageKey: 'files/project.txt',
        width: null,
        height: null,
        fileStatus: 'ok',
        createdAt: '2024-01-03T00:00:00.000Z',
        updatedAt: '2024-01-03T00:00:00.000Z',
      },
      {
        id: 'file-3',
        originalFilename: 'newer.txt',
        mimeType: 'text/plain',
        size: 30,
        category: 'DOCUMENT',
        description: null,
        projectId: undefined,
        folderPath: '/',
        storageKey: 'files/newer.txt',
        width: null,
        height: null,
        fileStatus: 'ok',
        createdAt: '2024-01-02T00:00:00.000Z',
        updatedAt: '2024-01-02T00:00:00.000Z',
      },
    ]);

    const url = 'https://localhost:3000/api/v1/files?filter=general';
    const request = {
      nextUrl: new URL(url),
    } as unknown as NextRequest;

    const response = await handleGet(request, ctx);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.files.map((file: { id: string }) => file.id)).toEqual(['file-3', 'file-1']);
  });

  it('filters files by normalized folder path', async () => {
    ctx.repos.files.findAll.mockResolvedValue([
      {
        id: 'file-a',
        originalFilename: 'draft.md',
        mimeType: 'text/markdown',
        size: 10,
        category: 'DOCUMENT',
        description: null,
        projectId: null,
        folderPath: '/notes',
        storageKey: 'files/notes/draft.md',
        width: null,
        height: null,
        fileStatus: 'ok',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
      {
        id: 'file-b',
        originalFilename: 'image.png',
        mimeType: 'image/png',
        size: 10,
        category: 'DOCUMENT',
        description: null,
        projectId: null,
        folderPath: '/images',
        storageKey: 'files/images/image.png',
        width: null,
        height: null,
        fileStatus: 'ok',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
    ]);

    const url = 'https://localhost:3000/api/v1/files?folderPath=notes';
    const request = {
      nextUrl: new URL(url),
    } as unknown as NextRequest;

    const response = await handleGet(request, ctx);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.files).toHaveLength(1);
    expect(body.files[0].id).toBe('file-a');
  });
  it("answers a row that records no link by its alias's link, and keeps the row id as fileId (refactor 4.17 Phase 5)", async () => {
    ctx.repos.files.findAll.mockResolvedValue([
      { id: 'row-old', originalFilename: 'old.png', mimeType: 'image/png', size: 1, category: 'IMAGE', storageKey: 'mount-blob:mp-1:blob-1', mountLinkId: null, createdAt: '2024-01-02T00:00:00.000Z', updatedAt: '2024-01-02T00:00:00.000Z' },
      { id: 'row-gone', originalFilename: 'gone.png', mimeType: 'image/png', size: 1, category: 'IMAGE', storageKey: 'mount-blob:mp-1:blob-2', mountLinkId: null, createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z' },
    ]);
    ctx.repos.docMountLinkAliases.findLinkIdsByLegacyFileIds.mockResolvedValue(new Map([['row-old', 'link-old']]));

    const response = await handleGet({ nextUrl: new URL('https://localhost:3000/api/v1/files') } as unknown as NextRequest, ctx);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.files.map((f: { id: string; fileId: string }) => [f.id, f.fileId])).toEqual([['link-old', 'row-old'], ['row-gone', 'row-gone']]);
    expect(body.files[0].filepath).toBe('/api/v1/files/link-old');
  });
});