import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery } from '@tanstack/angular-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearBody, mount, pressKey } from '../../testing/dom';
import { createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { PhotoGalleryModal } from './photo-gallery-modal';

const confirm = vi.fn(async (_options: unknown) => true);
function configure(routes: Record<string, RouteAnswer>) {
  const stub = routedFetch(routes);
  vi.stubGlobal('fetch', stub.fetchImpl);
  TestBed.configureTestingModule({
    providers: [provideTanStackQuery(() => createTestQueryClient()), { provide: DialogService, useValue: { confirm } }, fakeSession().provider],
  });
  return stub.requests;
}
const control = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.replace(/\s+/g, ' ').trim()) === name);
const said = () => TestBed.inject(ToastService).toasts().map((toast) => toast.message);

beforeEach(() => confirm.mockClear());
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

const picture = (id: string, source: string, more: Record<string, unknown> = {}) => ({
  id, idKind: 'link', url: `/p/${id}.webp`, filename: `${id}.webp`, mimeType: 'image/webp', size: 1, createdAt: '2026-11-02T12:00:00.000Z', source, isCurrent: false, deletable: false, ...more,
});

@Component({
  selector: 'qt-spec-gallery-host',
  imports: [PhotoGalleryModal],
  template: `
    <qt-photo-gallery-modal [open]="open()" chatId="chat-1" [pictureView]="view" [saveDialog]="save" (closed)="open.set(false)" (messageChosen)="jumped = $event" (imageDeleted)="deleted = $event" />
    <ng-template #view let-entry let-next="next" let-hasNext="hasNext" let-jump="jump">
      <p class="viewing">{{ entry.filename }} {{ hasNext }}</p>
      <button type="button" (click)="next()">Onward</button>
      <button type="button" (click)="jump('message-9')">Jump</button>
    </ng-template>
    <ng-template #save let-entry let-saved="saved" let-close="close">
      <button type="button" (click)="saved('Bertram'); close()">Keep {{ entry.filename }}</button>
    </ng-template>
  `,
})
class GalleryHost {
  readonly open = signal(true);
  jumped = '';
  deleted = '';
}

describe('PhotoGalleryModal', () => {
  const GALLERY = {
    entries: [picture('dusk', 'story-background', { isCurrent: true }), picture('hat', 'attachment', { deletable: true }), picture('cat', 'attachment')],
    counts: { 'story-background': 1, avatar: 0, portrait: 0, generated: 0, attachment: 2, kept: 0, inline: 0 },
    total: 3,
  };
  const route = { 'GET /api/v1/chats/chat-1?action=gallery': GALLERY };
  const shown = () => [...document.querySelectorAll<HTMLImageElement>('[role="dialog"] img')].map((img) => img.alt);

  it('does not call a picture deleted for one failed load, and tries it again on a retry or the next opening', async () => {
    let answer = 503;
    const requests = configure({ ...route, 'HEAD /p/cat.webp': () => new Response(null, { status: answer }) });
    const { fixture } = mount(GalleryHost);
    await vi.waitFor(() => expect(shown()).toContain('cat.webp'));
    const lose = async () => {
      document.querySelector('[role="dialog"] img[alt="cat.webp"]')!.dispatchEvent(new Event('error'));
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Image Not Loaded'));
      expect(shown()).not.toContain('cat.webp');
    };
    await lose();
    expect(control('Remove')).toBeUndefined();
    control('Try again')!.click();
    await fixture.whenStable();
    expect(shown()).toContain('cat.webp');

    answer = 200;
    await lose();
    fixture.componentInstance.open.set(false);
    await fixture.whenStable();
    fixture.componentInstance.open.set(true);
    await vi.waitFor(() => expect(shown()).toContain('cat.webp'));
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false);
  });

  it('drops a tile whose picture turns out to be gone already when it is removed', async () => {
    let entries = GALLERY.entries;
    const requests = configure({
      'GET /api/v1/chats/chat-1?action=gallery': () => ({ ...GALLERY, entries, total: entries.length }),
      'HEAD /p/cat.webp': new Response(null, { status: 404 }),
      'DELETE /api/v1/images/cat': new Response(JSON.stringify({ error: 'Image not found' }), { status: 404 }),
    });
    mount(GalleryHost);
    await vi.waitFor(() => expect(shown()).toContain('cat.webp'));
    entries = entries.filter((entry) => entry.id !== 'cat');
    document.querySelector('[role="dialog"] img[alt="cat.webp"]')!.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(control('Remove')).toBeTruthy());
    control('Remove')!.click();
    await vi.waitFor(() => expect(control('All (2)')).toBeTruthy());
    expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('Image Deleted');
    expect(shown()).toEqual(['dusk.webp', 'hat.webp']);
    expect(requests.filter((r) => r.method === 'DELETE').map((r) => r.url)).toEqual(['/api/v1/images/cat']);
    expect(said()).toEqual([]);
  });

  it('shows every picture and narrows by where it came from', async () => {
    configure(route);
    const { fixture } = mount(GalleryHost);
    await vi.waitFor(() => expect(shown()).toEqual(['dusk.webp', 'hat.webp', 'cat.webp']));
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('current');
    expect(control('All (3)')).toBeTruthy();
    control('Attached (2)')!.click();
    await fixture.whenStable();
    expect(shown()).toEqual(['hat.webp', 'cat.webp']);
  });

  it('gives the enlarged view its picture and steps, and leaves Escape to it', async () => {
    configure(route);
    const { fixture } = mount(GalleryHost);
    await vi.waitFor(() => expect(shown()).toHaveLength(3));
    document.querySelector<HTMLElement>('button[title="hat.webp"]')!.click();
    await fixture.whenStable();
    expect(document.querySelector('.viewing')!.textContent).toBe('hat.webp true');
    pressKey('Escape', document.body);
    await fixture.whenStable();
    expect(fixture.componentInstance.open()).toBe(true);
    control('Onward')!.click();
    await fixture.whenStable();
    expect(document.querySelector('.viewing')!.textContent).toBe('cat.webp false');
    control('Jump')!.click();
    await fixture.whenStable();
    expect(fixture.componentInstance.jumped).toBe('message-9');
    expect(fixture.componentInstance.open()).toBe(false);
  });

  it('deletes only what the chat owns, without asking again for its own messages', async () => {
    const requests = configure({
      ...route,
      'DELETE /api/v1/chat-files/hat': new Response(JSON.stringify({ error: 'In use', details: { code: 'FILE_HAS_ASSOCIATIONS', associations: { characters: [], messages: [{ chatId: 'chat-1', chatName: 'Tea', messageId: 'm' }] }, filedForChats: ['chat-1'] } }), { status: 400 }),
      'DELETE /api/v1/chat-files/hat?dissociate=true': { success: true },
    });
    const { fixture } = mount(GalleryHost);
    await vi.waitFor(() => expect(shown()).toHaveLength(3));
    expect([...document.querySelectorAll('button[aria-label="Delete image"]')]).toHaveLength(1);
    control('Delete image')!.click();
    await vi.waitFor(() => expect(said()).toEqual(['Image deleted']));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.deleted).toBe('hat');
    expect(requests.filter((r) => r.url.endsWith('action=gallery')).length).toBeGreaterThan(1);
  });

  it('opens the save dialog on a picture and says where it went', async () => {
    configure(route);
    const { fixture } = mount(GalleryHost);
    await vi.waitFor(() => expect(shown()).toHaveLength(3));
    document.querySelectorAll<HTMLElement>('button[aria-label="Save to a photo album"]')[2].click();
    await fixture.whenStable();
    control('Keep cat.webp')!.click();
    await fixture.whenStable();
    expect(said()).toEqual(['Saved to Bertram']);
    expect(control('Keep cat.webp')).toBeUndefined();
  });

  it('says a chat has no photos', async () => {
    configure({ 'GET /api/v1/chats/chat-1?action=gallery': { ...GALLERY, entries: [], total: 0 } });
    mount(GalleryHost);
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')!.textContent).toContain('No photos in this chat'));
  });
});
