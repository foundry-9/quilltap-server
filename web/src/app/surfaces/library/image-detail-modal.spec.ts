import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ImageData } from '@/lib/library/pictures';

import { clearBody } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { ImageDetailModal } from './image-detail-modal';

const IMAGE: ImageData = {
  id: 'img-1',
  linkId: 'link-1',
  filename: 'conservatory.webp',
  filepath: '/files/conservatory.webp',
  mimeType: 'image/webp',
  size: 1024,
  createdAt: '2026-08-01T00:00:00.000Z',
};
const NEXT_IMAGE: ImageData = { ...IMAGE, id: 'img-2', linkId: 'link-2', filename: 'billiard-room.webp' };
const CAST: { id: string; name: string; defaultImageId: string | null }[] = [
  { id: 'char-2', name: 'Wilhelmina', defaultImageId: null },
  { id: 'char-1', name: 'Bertram', defaultImageId: null },
];

const confirm = vi.fn(async () => true);

function open(routes: Record<string, RouteAnswer>, image = IMAGE) {
  const stub = routedFetch({ 'GET /api/v1/characters': { characters: CAST }, 'GET /api/v1/images/link-1': { data: {} }, ...routes });
  vi.stubGlobal('fetch', stub.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: DialogService, useValue: { confirm } }]);
  const fixture = TestBed.createComponent(ImageDetailModal);
  fixture.componentRef.setInput('image', image);
  fixture.detectChanges();
  return { fixture, requests: stub.requests, said: () => TestBed.inject(ToastService).toasts().map((toast) => toast.message) };
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const button = (words: string) =>
  [...dialog().querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === words)!;

beforeEach(() => confirm.mockClear());
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('ImageDetailModal', () => {
  it('looks the picture’s albums up by its link and sorts the characters by whether theirs holds it', async () => {
    open({ 'GET /api/v1/images/link-1': { data: { characterGalleryLinks: [{ characterId: 'char-2', characterName: 'Wilhelmina', linkId: 'album-2' }] } } });
    expect(dialog().getAttribute('aria-label')).toBe('Image viewer: conservatory.webp');
    expect(dialog().parentElement).toBe(document.body);
    await vi.waitFor(() => expect(dialog().textContent).toContain('In Photo Albums'));
    const options = [...dialog().querySelectorAll('option')].map((option) => option.textContent);
    expect(options).toEqual(['Select a character...', 'Bertram']);
  });

  it('saves to a character’s album by link and names the character', async () => {
    const { requests, said } = open({ 'POST /api/v1/characters/char-1/photos': { linkId: 'album-1' } });
    await vi.waitFor(() => expect(dialog().querySelector('select')).not.toBeNull());
    const select = dialog().querySelector('select')!;
    select.value = 'char-1';
    select.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(said()).toEqual(["Saved to Bertram's photo album"]));
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({ linkId: 'link-1' });
    await vi.waitFor(() => expect(dialog().textContent).toContain('In Photo Albums'));
  });

  it('takes it out of an album through the delete door, and leaves it on a no to its uses', async () => {
    const inUse = new Response(
      JSON.stringify({ error: 'In use', details: { code: 'FILE_HAS_ASSOCIATIONS', associations: { characters: [{ id: 'char-2', name: 'Wilhelmina', usage: 'default' }], messages: [] } } }),
      { status: 400 },
    );
    const { said, requests } = open({
      'GET /api/v1/images/link-1': { data: { characterGalleryLinks: [{ characterId: 'char-2', characterName: 'Wilhelmina', linkId: 'album-2' }] } },
      'DELETE /api/v1/characters/char-2/photos/album-2': inUse,
      'DELETE /api/v1/characters/char-2/photos/album-2?dissociate=true': { success: true },
    });
    await vi.waitFor(() => expect(button('×')).toBeTruthy());
    confirm.mockResolvedValueOnce(false);
    button('×').click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]).toEqual([expect.objectContaining({ body: expect.stringContaining('Wilhelmina’s portrait') })]);
    await vi.waitFor(() => expect(button('×')).toBeTruthy());
    expect(said()).toEqual([]);
    button('×').click();
    await vi.waitFor(() => expect(said()).toEqual(["Removed from Wilhelmina's photo album"]));
    expect(requests.at(-1)?.url).toContain('dissociate=true');
  });

  it('keeps a save answered after paging on off the next picture (#883)', async () => {
    let release!: (answer: object) => void;
    const { fixture, said, requests } = open({
      'POST /api/v1/characters/char-1/photos': () => new Promise((resolve) => (release = resolve)),
      'GET /api/v1/images/link-2': { data: {} },
    });
    await vi.waitFor(() => expect(dialog().querySelector('select')).not.toBeNull());
    const select = dialog().querySelector('select')!;
    select.value = 'char-1';
    select.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    fixture.componentRef.setInput('image', NEXT_IMAGE);
    await vi.waitFor(() => expect(requests.some((r) => r.url === '/api/v1/images/link-2')).toBe(true));
    await vi.waitFor(() => expect(dialog().querySelector('select')).not.toBeNull());

    release({ linkId: 'album-1' });
    await vi.waitFor(() => expect(said()).toEqual(["Saved to Bertram's photo album"]));
    await fixture.whenStable();
    expect(dialog().textContent).not.toContain('In Photo Albums');
    expect(button('×')).toBeUndefined();
  });

  it('leaves the next picture in the album when a removal is answered after paging on (#883)', async () => {
    let release!: (answer: object) => void;
    const inAlbum = (linkId: string) => ({ data: { characterGalleryLinks: [{ characterId: 'char-2', characterName: 'Wilhelmina', linkId }] } });
    const { fixture, said, requests } = open({
      'GET /api/v1/images/link-1': inAlbum('album-1'),
      'GET /api/v1/images/link-2': inAlbum('album-2'),
      'DELETE /api/v1/characters/char-2/photos/album-1': () => new Promise((resolve) => (release = resolve)),
      'DELETE /api/v1/characters/char-2/photos/album-2': { success: true },
    });
    await vi.waitFor(() => expect(button('×')).toBeTruthy());
    button('×').click();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    fixture.componentRef.setInput('image', NEXT_IMAGE);
    await vi.waitFor(() => expect(requests.some((r) => r.url === '/api/v1/images/link-2')).toBe(true));
    await vi.waitFor(() => expect(dialog().textContent).toContain('In Photo Albums'));

    release({ success: true });
    await vi.waitFor(() => expect(said()).toEqual(["Removed from Wilhelmina's photo album"]));
    await fixture.whenStable();
    expect(dialog().textContent).toContain('In Photo Albums');
    button('×').click();
    await vi.waitFor(() => expect(requests.at(-1)?.url).toBe('/api/v1/characters/char-2/photos/album-2'));
  });

  it('sets the avatar by link and tells its caller, and the button becomes the mark (#853)', async () => {
    let cast = CAST;
    const { fixture, requests, said } = open({
      'GET /api/v1/characters': () => ({ characters: cast }),
      'GET /api/v1/images/link-1': { data: { characterGalleryLinks: [{ characterId: 'char-2', characterName: 'Wilhelmina', linkId: 'album-2' }] } },
      'POST /api/v1/characters/char-2?action=avatar': () => {
        cast = CAST.map((character) => (character.id === 'char-2' ? { ...character, defaultImageId: 'link-1' } : character));
        return { character: cast[0] };
      },
    });
    const told = vi.fn();
    fixture.componentInstance.avatarSet.subscribe(told);
    await vi.waitFor(() => expect(button('Set Avatar')).toBeTruthy());
    button('Set Avatar').click();
    await vi.waitFor(() => expect(told).toHaveBeenCalled());
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({ imageId: 'link-1' });
    expect(said()).toEqual(['Set as avatar for character']);
    await vi.waitFor(() => expect(button('Set Avatar')).toBeUndefined());
    expect([...dialog().querySelectorAll('span')].map((span) => span.textContent)).toContain('Avatar');
  });

  it('keeps the picture in one’s own gallery, and says why it could not', async () => {
    const { said, requests } = open({ 'POST /api/v1/photos': new Response(JSON.stringify({ error: 'The album is full' }), { status: 409 }) });
    button('Save to my gallery').click();
    await vi.waitFor(() => expect(said()).toEqual(['The album is full']));
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({ linkId: 'link-1' });
  });

  it('ties a missing picture to that picture alone (#300)', async () => {
    const { fixture } = open({ 'GET /api/v1/images/img-2': { data: {} } }); // no route for the picture itself: a 404
    dialog().querySelector('img')!.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(dialog().textContent).toContain('Image Deleted'));
    fixture.componentRef.setInput('image', { ...IMAGE, id: 'img-2', linkId: undefined, filename: 'billiard-room.webp' });
    await vi.waitFor(() => expect(dialog().querySelector('img')?.alt).toBe('billiard-room.webp'));
  });
});
