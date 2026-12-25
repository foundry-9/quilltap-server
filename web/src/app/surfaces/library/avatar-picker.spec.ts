import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery } from '@tanstack/angular-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { ToastService } from '../../ui/toast.service';
import { AvatarPicker, avatarPickerChoices } from './avatar-picker';
import { ImageGenerationDoor } from './doors';

const T = '2026-11-02T12:00:00.000Z';
const ROUTES: Record<string, RouteAnswer> = {
  'GET /api/v1/mount-points': { mountPoints: [] },
  'GET /api/v1/characters/char-1': { character: { id: 'char-1', name: 'Bertram', characterDocumentMountPointId: 'mp-1' } },
  'GET /api/v1/mount-points/mp-1': { mountPoint: { id: 'mp-1', name: 'Bertram', mountType: 'database' } },
  'GET /api/v1/mount-points/mp-1/files': {
    files: [
      { id: 'link-a', mountPointId: 'mp-1', relativePath: 'photos/a.webp', fileName: 'a.webp', fileType: 'blob', originalMimeType: 'image/webp', fileSizeBytes: 1, lastModified: T },
      { id: 'link-n', mountPointId: 'mp-1', relativePath: 'photos/note.md', fileName: 'note.md', fileType: 'markdown', originalMimeType: null, fileSizeBytes: 1, lastModified: T },
    ],
    folders: [],
  },
  'GET /api/v1/characters/char-1/avatar-rolls?limit=200': {
    entries: [{ linkId: 'roll-1', albumLinkId: null, mountPointId: 'mp-1', relativePath: 'rolls/r.webp', fileName: 'r.webp', mimeType: 'image/webp', fileSizeBytes: 1, createdAt: T, sha256: 's', isPortrait: false, usedInChatCount: 1 }],
    total: 1,
    hasMore: false,
  },
  'GET /api/v1/photos?limit=60&offset=0': { entries: [], total: 0, hasMore: false },
};

function open(inputs: Record<string, unknown>, routes: Record<string, RouteAnswer> = {}, made: string[] = []) {
  const stub = routedFetch({ ...ROUTES, ...routes });
  vi.stubGlobal('fetch', stub.fetchImpl);
  TestBed.configureTestingModule({
    providers: [provideTanStackQuery(() => createTestQueryClient()), fakeSession().provider, { provide: ImageGenerationDoor, useValue: { open: async () => made } }],
  });
  const fixture = TestBed.createComponent(AvatarPicker);
  for (const [name, value] of Object.entries({ open: true, ...inputs })) fixture.componentRef.setInput(name, value);
  const picked: string[] = [];
  const closed = vi.fn();
  fixture.componentInstance.picked.subscribe((id) => picked.push(id));
  fixture.componentInstance.closed.subscribe(closed);
  fixture.detectChanges();
  return { fixture, picked, closed, requests: stub.requests };
}
const control = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name);
async function press(name: string) {
  await vi.waitFor(() => expect(control(name), name).toBeTruthy());
  control(name)!.click();
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('AvatarPicker', () => {
  it("offers a character's album, rolls and all photos; without one, all photos alone", () => {
    expect(avatarPickerChoices('char-1').map((choice) => [choice.key, choice.view.imagesOnly])).toEqual([['album', true], ['rolls', true], ['all', true]]);
    expect(avatarPickerChoices(null).map((choice) => choice.label)).toEqual(['All photos']);
  });

  it('hands over the link of the album picture opened, showing pictures only', async () => {
    const { picked } = open({ characterId: 'char-1' });
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Choose a picture to use as the avatar.');
    await press('Open a.webp');
    expect(picked).toEqual(['link-a']);
    expect(control('Open note.md')).toBeUndefined();
    expect(control('Clear Avatar')).toBeUndefined();
  });

  it('promotes a roll and hands over the album copy', async () => {
    const { picked, requests } = open({ characterId: 'char-1', initialChoice: 'rolls' }, { 'POST /api/v1/characters/char-1/avatar-rolls/roll-1?action=set-avatar': { linkId: 'copy-1' } });
    await press('Open r.webp');
    await vi.waitFor(() => expect(picked).toEqual(['copy-1']));
    expect(requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('clears the avatar and closes', async () => {
    const { picked, closed } = open({ characterId: 'char-1', canClear: true });
    await press('Clear Avatar');
    expect(picked).toEqual(['']);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('files a picture just made in the album and shows it there', async () => {
    const { requests } = open({ characterId: 'char-1', initialChoice: 'all' }, { 'POST /api/v1/characters/char-1/photos': { linkId: 'x' } }, ['made-1']);
    await press('Import Image');
    await press('Generate with AI');
    await vi.waitFor(() => expect(TestBed.inject(ToastService).toasts()[0]?.message).toBe('Filed in the photo album. Choose it to make it the avatar.'));
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({ linkId: 'made-1' });
    await vi.waitFor(() => expect(document.querySelector('[role="radio"][aria-checked="true"]')?.textContent?.trim()).toBe('Photo Album'));
  });
});
