import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery } from '@tanstack/angular-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { PhotosView } from './photos-view';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function open(routes: Record<string, RouteAnswer>) {
  const stub = routedFetch({ 'GET /api/v1/mount-points': { mountPoints: [] }, 'GET /api/v1/photos?action=albums': { albums: [] }, ...routes });
  vi.stubGlobal('fetch', stub.fetchImpl);
  TestBed.configureTestingModule({ providers: [provideTanStackQuery(() => createTestQueryClient()), fakeSession().provider] });
  const fixture = TestBed.createComponent(PhotosView);
  const element = fixture.nativeElement as HTMLElement;
  document.body.appendChild(element);
  fixture.detectChanges();
  return { fixture, element, text: () => element.textContent!.replace(/\s+/g, ' ') };
}
const kept = (id: string) => ({ linkId: id, mountPointId: 'mp-me', mountPointName: 'Mine', relativePath: `photos/${id}.webp`, fileName: `${id}.webp`, mimeType: 'image/webp', fileSizeBytes: 1, createdAt: '2026-11-02T12:00:00.000Z', keptAt: '2026-11-02T12:00:00.000Z', sha256: id, tags: [] });

describe('PhotosView', () => {
  it('shows My Photos, and one album when it is chosen', async () => {
    const { fixture, element, text } = open({
      'GET /api/v1/photos?limit=60&offset=0': { entries: [], total: 0, hasMore: false },
      'GET /api/v1/photos?action=albums': { albums: [{ mountPointId: 'mp-b', name: 'Bertram', kind: 'character' }, { mountPointId: 'mp-p', name: 'The Orrery', kind: 'project' }] },
      'GET /api/v1/mount-points/mp-b': { mountPoint: { id: 'mp-b', name: 'Bertram', mountType: 'database' } },
      'GET /api/v1/mount-points/mp-b/files': { files: [], folders: [] },
    });
    await vi.waitFor(() => expect(text()).toContain('Nothing pinned to the wall yet.'));
    await vi.waitFor(() => expect([...element.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Characters', 'Projects']));
    const select = element.querySelector('select')!;
    select.value = 'mp-b';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(element.querySelector('h1')!.textContent).toBe('Bertram’s Photos');
    expect(text()).toContain('The pictures Bertram keeps in their own vault');
    await vi.waitFor(() => expect(text()).toContain('Nothing filed in this album yet.'));
  });

  it('adds the next page after the first', async () => {
    const { element } = open({
      'GET /api/v1/photos?limit=60&offset=0': { entries: [kept('one')], total: 2, hasMore: true },
      'GET /api/v1/photos?limit=60&offset=1': { entries: [kept('two')], total: 2, hasMore: false },
    });
    const more = () => [...element.querySelectorAll('button')].find((b) => /more/i.test(b.textContent ?? '') && !b.getAttribute('aria-label'));
    await vi.waitFor(() => expect(more()).toBeTruthy());
    more()!.click();
    await vi.waitFor(() => expect([...element.querySelectorAll('button[aria-label^="Open "]')].map((b) => b.getAttribute('aria-label'))).toEqual(['Open one.webp', 'Open two.webp']));
    expect(more()).toBeUndefined();
  });
});
