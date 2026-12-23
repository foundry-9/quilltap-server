import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery } from '@tanstack/angular-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { revealAnchor } from '../../ui/anchor-reveal';
import { EmbeddedPhotoGallery } from './embedded-photo-gallery';

const T = '2026-11-02T12:00:00.000Z';
const garment = { fileId: 'g1', fileName: 'gown.webp', url: '/full/g1', thumbnailUrl: '/thumb/g1', mimeType: 'image/webp', fileSizeBytes: 3, width: null, height: null, createdAt: T, generationPrompt: null, generationModel: null, itemId: 'i', itemTitle: 'Green gown', locationLabel: "Bertram's wardrobe", itemArchived: true, isCurrentItemImage: true };
const routes: Record<string, RouteAnswer> = {
  'GET /api/v1/mount-points': { mountPoints: [] },
  'GET /api/v1/characters': { characters: [] },
  'GET /api/v1/images/g1': { data: {} },
  'GET /api/v1/characters/char-1': { character: { id: 'char-1', name: 'Bertram', characterDocumentMountPointId: 'mp-1' } },
  'GET /api/v1/mount-points/mp-1': { mountPoint: { id: 'mp-1', name: 'Bertram', mountType: 'database' } },
  'GET /api/v1/mount-points/mp-1/files': { files: [{ id: 'a', mountPointId: 'mp-1', relativePath: 'photos/a.webp', fileName: 'a.webp', fileType: 'blob', originalMimeType: 'image/webp', fileSizeBytes: 1, lastModified: T }], folders: [] },
  'GET /api/v1/characters/char-1/avatar-rolls?limit=200': { entries: [], total: 0, hasMore: false },
  'GET /api/v1/characters/char-1/wardrobe-images': { entries: [garment], total: 1 },
};
const text = (element: Element) => element.textContent!.replace(/\s+/g, ' ').trim();
const heading = (start: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).startsWith(start));
const tile = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="Open ${name}"]`);

function open() {
  vi.stubGlobal('fetch', routedFetch(routes).fetchImpl);
  TestBed.configureTestingModule({ providers: [provideTanStackQuery(() => createTestQueryClient()), fakeSession().provider] });
  const fixture = TestBed.createComponent(EmbeddedPhotoGallery);
  fixture.componentRef.setInput('characterId', 'char-1');
  fixture.componentRef.setInput('entityName', 'Bertram');
  fixture.componentRef.setInput('revealAnchor', 'photos');
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  return fixture;
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('EmbeddedPhotoGallery', () => {
  it('starts closed with its counts, hides empty rolls, and opens the album for its anchor', async () => {
    const fixture = open();
    await vi.waitFor(() => expect(text(heading('Photo Album')!)).toContain('1 photo'));
    await vi.waitFor(() => expect(document.body.textContent).not.toContain('Avatar Rolls'));
    expect(tile('a.webp')).toBeNull();
    revealAnchor('photos');
    await fixture.whenStable();
    await vi.waitFor(() => expect(tile('a.webp')).toBeTruthy());
  });

  it("shows the garments' pictures by item, and opens one full-size", async () => {
    const fixture = open();
    await vi.waitFor(() => expect(text(heading('Wardrobe Pictures')!)).toContain('1 picture'));
    heading('Wardrobe Pictures')!.click();
    await fixture.whenStable();
    expect(text(document.body)).toContain('Green gown (archived)');
    expect(text(document.body)).toContain('within Bertram’s reach — from Bertram’s own wardrobe, the wardrobes of any company Bertram keeps');
    const picture = document.querySelector<HTMLImageElement>('img[alt="gown.webp"]')!;
    expect(picture.getAttribute('src')).toBe('/thumb/g1');
    picture.closest('button')!.click();
    await fixture.whenStable();
    expect(document.querySelector('[role="dialog"] img')!.getAttribute('src')).toBe('/full/g1');
  });
});
