import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ACCEPTED_IMAGE_ACCEPT } from '@/lib/files/accepted-image-types';

import { clearBody } from '../../testing/dom';
import { imageGenerationDoor } from '../../testing/doors';
import { ImageGenerationDoor } from './doors';
import { ImageUploadDialog } from './image-upload-dialog';

function open(inputs: Record<string, unknown> = {}, door?: ImageGenerationDoor) {
  TestBed.configureTestingModule({ providers: [door ? { provide: ImageGenerationDoor, useValue: door } : imageGenerationDoor()] });
  const fixture = TestBed.createComponent(ImageUploadDialog);
  for (const [name, value] of Object.entries({ open: true, ...inputs })) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  const succeeded: string[][] = [];
  const closed = vi.fn();
  fixture.componentInstance.succeeded.subscribe((ids) => succeeded.push(ids));
  fixture.componentInstance.closed.subscribe(closed);
  return { fixture, succeeded, closed };
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const button = (words: string) => [...dialog().querySelectorAll('button')].find((b) => b.textContent?.trim() === words)!;

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('ImageUploadDialog', () => {
  it('offers only the pictures the server takes (#1067)', () => {
    open();
    expect(dialog().querySelector<HTMLInputElement>('input[type="file"]')!.accept).toBe(ACCEPTED_IMAGE_ACCEPT);
  });

  it('uploads the chosen file, tagged with what it is for, and hands over its link id', async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ data: { id: 'link-9' } })));
    vi.stubGlobal('fetch', fetched);
    const { fixture, succeeded, closed } = open({ contextType: 'CHARACTER', contextId: 'char-1' });
    expect(dialog().textContent).toContain('This image will be automatically tagged with this character.');
    expect(button('Upload').disabled).toBe(true);
    const picker = dialog().querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, 'files', { value: [new File(['x'.repeat(2048)], 'gown.png', { type: 'image/png' })] });
    picker.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(dialog().textContent).toContain('Selected: gown.png (2 KB)');
    button('Upload').click();
    await vi.waitFor(() => expect(succeeded).toEqual([['link-9']]));
    expect(closed).toHaveBeenCalledTimes(1);
    const form = fetched.mock.calls[0][1]?.body as FormData;
    expect((form.get('file') as File).name).toBe('gown.png');
    expect(form.get('tags')).toBe('[{"tagType":"CHARACTER","tagId":"char-1"}]');
  });

  it('imports from an address, and stays open with the server’s reason when it cannot', async () => {
    const fetched = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ error: 'That is not a picture' }), { status: 400 }));
    vi.stubGlobal('fetch', fetched);
    const { fixture, succeeded, closed } = open();
    button('Import from URL').click();
    await fixture.whenStable();
    const address = dialog().querySelector<HTMLInputElement>('input[type="url"]')!;
    address.value = 'https://example.com/a.txt';
    address.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    button('Import').click();
    await vi.waitFor(() => expect(dialog().textContent).toContain('That is not a picture'));
    expect(JSON.parse(String(fetched.mock.calls[0][1]?.body))).toEqual({ url: 'https://example.com/a.txt' });
    expect(succeeded).toEqual([]);
    expect(closed).not.toHaveBeenCalled();
  });

  it('stands aside for the generation dialog and hands over what it made', async () => {
    let answer: (ids: string[] | null) => void = () => {};
    const asked = vi.fn(() => new Promise<string[] | null>((resolve) => (answer = resolve)));
    const { fixture, succeeded } = open({ generateOrientation: 'portrait' }, { open: asked });
    button('Generate with AI').click();
    await fixture.whenStable();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(asked).toHaveBeenCalledWith({ contextType: undefined, contextId: undefined, orientation: 'portrait' });
    answer(['link-1', 'link-2']);
    await vi.waitFor(() => expect(succeeded).toEqual([['link-1', 'link-2']]));
  });
});
