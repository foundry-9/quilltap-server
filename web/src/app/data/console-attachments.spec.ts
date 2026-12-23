import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { inContext, jsonResponse } from '../testing/query-harness';
import { injectConsoleAttachments } from './console-attachments';

const revoked = vi.fn();
beforeEach(() => vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: revoked })));
afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
  revoked.mockClear();
});

describe('a console composer’s attachments', () => {
  it('uploads at once, discards what is removed, and clears after a send without discarding', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return jsonResponse({ id: `f${asked.length}`, filename: 'stored.png', mimeType: 'image/png', size: 9 });
    });
    const files = inContext(() => injectConsoleAttachments('/api/v1/calliope'));
    files.addFiles([new File(['a'], 'a.png', { type: 'image/png' }), new File(['b'], 'b.png', { type: 'image/png' })]);
    expect(files.uploading()).toBe(true);
    await vi.waitFor(() => expect(files.readyIds()).toEqual(['f1', 'f2']));
    expect(files.pending()[0].filename).toBe('stored.png');
    files.remove(files.pending()[0].key);
    expect(files.readyIds()).toEqual(['f2']);
    files.clearAfterSend();
    expect(files.pending()).toEqual([]);
    expect(revoked).toHaveBeenCalledTimes(2);
    expect(asked).toEqual(['/api/v1/calliope?action=upload', '/api/v1/calliope?action=upload', '/api/v1/calliope?action=discard-upload']);
  });

  it('keeps a failed upload, with the reason, out of what is sent', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({ error: 'Too large' }, 413));
    const files = inContext(() => injectConsoleAttachments('/x'));
    files.addFiles([new File(['a'], 'a.txt')]);
    await vi.waitFor(() => expect(files.pending()[0].status).toBe('error'));
    expect(files.pending()[0].error).toBeTruthy();
    expect(files.readyIds()).toEqual([]);
  });
});
