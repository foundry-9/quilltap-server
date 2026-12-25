import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_PICTURE_PREVIEW_BYTES } from '@/lib/console-engine/picture-preview';

import { inContext, jsonResponse } from '../testing/query-harness';
import { injectConsoleAttachments } from './console-attachments';

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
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

  it('shows a picture as a data URL, and neither another file nor a picture over the cap (#844)', async () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL');
    const files = inContext(() => injectConsoleAttachments('/x'));
    const large = new File(['x'], 'large.png', { type: 'image/png' });
    Object.defineProperty(large, 'size', { value: MAX_PICTURE_PREVIEW_BYTES + 1 });
    files.addFiles([new File(['a'], 'a.png', { type: 'image/png' }), new File(['b'], 'b.txt', { type: 'text/plain' }), large]);
    await vi.waitFor(() => expect(files.pending().map((chip) => chip.previewUrl)).toEqual(['data:image/png;base64,YQ==', null, null]));
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRestore();
  });

  it('stops reading a picture that is taken away', () => {
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    const abort = vi.spyOn(FileReader.prototype, 'abort');
    const files = inContext(() => injectConsoleAttachments('/x'));
    files.addFiles([new File(['a'], 'a.png', { type: 'image/png' })]);
    files.remove(files.pending()[0].key);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(files.pending()).toEqual([]);
    abort.mockRestore();
  });
});
