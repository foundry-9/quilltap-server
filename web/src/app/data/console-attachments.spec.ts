import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_PICTURE_PREVIEW_BYTES } from '@/lib/console-engine/picture-preview';

import { inContext, jsonResponse } from '../testing/query-harness';
import { injectConsoleAttachments } from './console-attachments';

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

/** A server that holds each upload until it is answered, and records what is discarded. */
function heldUploads() {
  const discarded: unknown[] = [];
  const answers: Array<(response: Response) => void> = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!url.endsWith('?action=discard-upload')) return new Promise<Response>((resolve) => answers.push(resolve));
    discarded.push(JSON.parse(String(init?.body)));
    return jsonResponse({ outcome: 'deleted' });
  });
  return { discarded, answers };
}

const storedFile = (id: string) => jsonResponse({ id, filename: `${id}.txt`, mimeType: 'text/plain', size: 1 });
/** Long enough for an answered request to be read and acted on. */
const answered = () => new Promise((resolve) => setTimeout(resolve, 20));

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
    files.clearAfterSend(['f2']);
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

  it('discards an upload whose chip was removed before it finished, and only that one (#893)', async () => {
    const { discarded, answers } = heldUploads();
    const files = inContext(() => injectConsoleAttachments('/x'));
    files.addFiles([new File(['a'], 'a.txt'), new File(['b'], 'b.txt')]);
    files.remove(files.pending()[0].key);
    expect(files.pending()).toHaveLength(1);
    expect(discarded).toEqual([]);
    answers[0](storedFile('f1'));
    answers[1](storedFile('f2'));
    await vi.waitFor(() => expect(discarded).toEqual([{ fileId: 'f1' }]));
    await vi.waitFor(() => expect(files.readyIds()).toEqual(['f2']));
    await answered();
    expect(discarded).toHaveLength(1);
  });

  it('takes away only what was sent: an upload still under way stays, and is ready for the next message (#1056)', async () => {
    const { discarded, answers } = heldUploads();
    const files = inContext(() => injectConsoleAttachments('/x'));
    files.addFiles([new File(['a'], 'a.txt'), new File(['b'], 'b.txt'), new File(['c'], 'c.txt')]);
    answers[0](storedFile('f1'));
    answers[1](jsonResponse({ error: 'Too large' }, 413));
    await vi.waitFor(() => expect(files.pending().map((chip) => chip.status)).toEqual(['ready', 'error', 'uploading']));
    files.clearAfterSend(['f1']);
    expect(files.pending().map((chip) => chip.filename)).toEqual(['b.txt', 'c.txt']);
    answers[2](storedFile('f3'));
    await vi.waitFor(() => expect(files.readyIds()).toEqual(['f3']));
    expect(discarded).toEqual([]);
  });

  it('goes on reading the thumbnail of a picture that was not sent (#1056)', async () => {
    const { answers } = heldUploads();
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(() => {});
    const files = inContext(() => injectConsoleAttachments('/x'));
    files.addFiles([new File(['a'], 'a.png', { type: 'image/png' }), new File(['b'], 'b.png', { type: 'image/png' })]);
    answers[0](storedFile('f1'));
    await vi.waitFor(() => expect(files.readyIds()).toEqual(['f1']));
    files.clearAfterSend(['f1']);
    const [sent, waiting] = read.mock.contexts as FileReader[];
    expect(sent.onload).toBeNull();
    expect(waiting.onload).not.toBeNull();
    read.mockRestore();
  });

  it('has nothing to discard when a removed upload fails', async () => {
    const { discarded, answers } = heldUploads();
    const files = inContext(() => injectConsoleAttachments('/x'));
    files.addFiles([new File(['a'], 'a.txt')]);
    files.remove(files.pending()[0].key);
    answers[0](jsonResponse({ error: 'Out of space' }, 500));
    await answered();
    expect(discarded).toEqual([]);
    expect(files.pending()).toEqual([]);
  });
});
