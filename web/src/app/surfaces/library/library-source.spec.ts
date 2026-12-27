import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { avatarRollsView, characterAlbumView, filesView, photosView, projectFilesView, storeView, type LibraryView } from '@/lib/library/views';
import { queryKeys } from '@/lib/query/keys';

import { configureQueryTestBed, createTestQueryClient, inContext, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { LayoutMemory } from './layout-memory';
import { injectLibrarySource, type LibraryEntry, type LibrarySourceState } from './library-source';

const T = '2026-11-02T00:00:00.000Z';
const listed = (mountPointId: string, relativePath: string) => ({
  id: `link-${relativePath}`,
  mountPointId,
  relativePath,
  fileName: relativePath.split('/').pop(),
  fileSizeBytes: 10,
  lastModified: T,
});

const ROUTES: Record<string, RouteAnswer> = {
  'GET /api/v1/mount-points': {
    mountPoints: [
      { id: 'mp-shelf', name: 'Cog Shelf' },
      { id: 'mp-uploads', name: 'Quilltap Uploads', isUploadsStore: true },
    ],
  },
  'GET /api/v1/mount-points/mp-uploads': { mountPoint: { id: 'mp-uploads', name: 'Quilltap Uploads', mountType: 'database' } },
  'GET /api/v1/mount-points/mp-uploads/files': { files: [listed('mp-uploads', 'drafts/letter.md')], folders: ['drafts'] },
  'GET /api/v1/mount-points/mp-shelf': { mountPoint: { id: 'mp-shelf', name: 'Cog Shelf', mountType: 'database' } },
  'GET /api/v1/mount-points/mp-shelf/files': {
    files: [listed('mp-shelf', 'gears.md'), listed('mp-shelf', 'photos/dusk.webp'), listed('mp-shelf', 'photos/1926/dawn.webp')],
    folders: ['photos', 'photos/1926', 'drawings'],
  },
  'GET /api/v1/projects/proj-1/mount-points': {
    mountPoints: [
      { id: 'mp-loose', name: 'Loose Folder', mountType: 'filesystem', storeType: 'documents' },
      { id: 'mp-shelf', name: 'Cog Shelf', mountType: 'database', storeType: 'documents' },
    ],
    officialMountPointId: null,
  },
  'GET /api/v1/characters/char-1': { character: { id: 'char-1', name: 'Bertram', characterDocumentMountPointId: 'mp-shelf' } },
};

let view: WritableSignal<LibraryView>;
let search: WritableSignal<string>;
let client: QueryClient;

function read(start: LibraryView, routes: Record<string, RouteAnswer> = {}) {
  view = signal(start);
  search = signal('');
  client = createTestQueryClient();
  const stub = routedFetch({ ...ROUTES, ...routes });
  vi.stubGlobal('fetch', stub.fetchImpl);
  configureQueryTestBed(client);
  const source = inContext(() => injectLibrarySource(view, { search }));
  TestBed.tick();
  return { source, requests: stub.requests, asked: () => stub.requests.map((r) => `${r.method} ${r.url}`) };
}
const paths = (source: LibrarySourceState) => source.entries().map((entry) => entry.relativePath);

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('injectLibrarySource: which store', () => {
  it('reads a store by id at once, and nothing that resolves one', async () => {
    const { source, asked } = read(storeView('mp-shelf'));
    expect(source.storeId()).toBe('mp-shelf');
    expect(source.resolving()).toBe(false);
    await vi.waitFor(() => expect(source.entries()).toHaveLength(3));
    expect(source.store()?.name).toBe('Cog Shelf');
    expect(asked().sort()).toEqual(['GET /api/v1/mount-points/mp-shelf', 'GET /api/v1/mount-points/mp-shelf/files']);
  });

  it('finds Quilltap Uploads by its flag, then lists it with its folders', async () => {
    const { source } = read(filesView());
    expect(source.resolving()).toBe(true);
    await vi.waitFor(() => expect(source.entries()).toHaveLength(1));
    expect(source.storeId()).toBe('mp-uploads');
    expect(source.entries()[0]).toMatchObject({ relativePath: 'drafts/letter.md', folder: 'drafts' });
    expect(source.tree()).toEqual([{ path: 'drafts', itemCount: 1 }]);
  });

  it('tells an Uploads store that does not exist from one that could not be asked for', async () => {
    const none = read(filesView(), { 'GET /api/v1/mount-points': { mountPoints: [] } });
    await vi.waitFor(() => expect(none.source.resolving()).toBe(false));
    expect(none.source.storeId()).toBeNull();
    expect(none.source.unreachable()).toBe(false);
    TestBed.resetTestingModule();
    const failed = read(filesView(), { 'GET /api/v1/mount-points': new Response('{}', { status: 500 }) });
    await vi.waitFor(() => expect(failed.source.unreachable()).toBe(true));
  });

  it("takes a project's official store, else the one the heal would pick", async () => {
    const { source } = read(projectFilesView('proj-1'));
    await vi.waitFor(() => expect(source.storeId()).toBe('mp-shelf'));
  });

  it("roots a character's album at photos/ in the vault, showing nothing above it", async () => {
    const { source } = read(characterAlbumView('char-1'));
    await vi.waitFor(() => expect(source.entries()).toHaveLength(2));
    expect(source.root()).toBe('photos');
    expect(source.entries().map((entry) => entry.folder)).toEqual(['', '1926']);
    expect(source.folders()).toEqual(['1926']);
    expect(source.characterId()).toBe('char-1');
  });

  describe('an album whose photos folder is a symbolic link (#1150)', () => {
    const album = (files: object[], folders: string[] = [], albumFolder: string | null = 'pictures') =>
      read(photosView('mp-shelf'), { 'GET /api/v1/mount-points/mp-shelf/files': { files, folders, albumFolder } }).source;

    it('lists what is filed where the folder really is, under the album', async () => {
      const source = album(
        [listed('mp-shelf', 'gears.md'), listed('mp-shelf', 'pictures/dusk.webp'), listed('mp-shelf', 'Pictures/1926/dawn.webp'), listed('mp-shelf', 'pictures-old/x.webp')],
        ['pictures', 'pictures/1926', 'pictures-old', 'drawings'],
      );
      await vi.waitFor(() => expect(paths(source)).toEqual(['pictures/dusk.webp', 'Pictures/1926/dawn.webp']));
      expect(source.entries().map((entry) => entry.folder)).toEqual(['', '1926']);
      expect(source.tree()).toEqual([{ path: '1926', itemCount: 1 }]);
      expect(source.total()).toBe(2);
      expect(source.root()).toBe('photos');
      expect(source.listedFolder('1926')).toBe('pictures/1926');
      expect(source.folderInView('pictures/1926')).toBe('1926');
      expect(source.folderInView('photos')).toBe('');
      expect(source.folderInView('drawings')).toBeNull();
    });

    it('keeps an upload still filed under photos/, and shows a file with a left-over entry once', async () => {
      const source = album(
        [
          { ...listed('mp-shelf', 'photos/dusk.webp'), source: 'filesystem' },
          { ...listed('mp-shelf', 'photos/1926/early.webp'), source: 'database' },
          { ...listed('mp-shelf', 'photos/dawn.webp'), source: 'database' },
          { ...listed('mp-shelf', 'pictures/Dusk.webp'), source: 'filesystem' },
          { ...listed('mp-shelf', 'pictures/dawn.webp'), source: 'filesystem' },
        ],
        ['photos', 'photos/1926', 'pictures', 'Pictures/1926'],
      );
      // An upload is another file than the one at its path on disk, so both are there.
      await vi.waitFor(() => expect(paths(source).sort()).toEqual(['photos/1926/early.webp', 'photos/dawn.webp', 'pictures/Dusk.webp', 'pictures/dawn.webp']));
      expect(source.folders()).toEqual(['1926']);
    });

    it('is empty when the linked folder holds nothing, and stays at photos/ with no link', async () => {
      const none = album([listed('mp-shelf', 'gears.md')], ['pictures']);
      await vi.waitFor(() => expect(none.listingLoading()).toBe(false));
      expect(none.entries()).toEqual([]);
      expect(none.folders()).toEqual([]);
      TestBed.resetTestingModule();
      const plain = album([listed('mp-shelf', 'photos/dusk.webp'), listed('mp-shelf', 'pictures/dawn.webp')], [], null);
      await vi.waitFor(() => expect(paths(plain)).toEqual(['photos/dusk.webp']));
    });

    it('leaves the whole store listed by its own folders', async () => {
      const { source } = read(storeView('mp-shelf'), {
        'GET /api/v1/mount-points/mp-shelf/files': { files: [listed('mp-shelf', 'pictures/dusk.webp')], folders: ['pictures'], albumFolder: 'pictures' },
      });
      await vi.waitFor(() => expect(source.entries().map((entry) => entry.folder)).toEqual(['pictures']));
      expect(source.listedFolder('pictures')).toBe('pictures');
    });
  });

  it('follows the view to another store', async () => {
    const { source } = read(storeView('mp-shelf'));
    await vi.waitFor(() => expect(source.entries()).toHaveLength(3));
    view.set(storeView('mp-uploads'));
    TestBed.tick();
    await vi.waitFor(() => expect(paths(source)).toEqual(['drafts/letter.md']));
  });
});

const kept = (linkId: string) => ({ linkId, mountPointId: 'mp-shelf', relativePath: `photos/${linkId}.webp`, fileName: `${linkId}.webp`, mimeType: 'image/webp', sha256: linkId, fileSizeBytes: 5, keptAt: T, caption: null });

describe('injectLibrarySource: the flat sources', () => {
  it('reads My Photos a page at a time, each link once, and sends a search to the server', async () => {
    const { source, asked } = read(photosView(), {
      'GET /api/v1/photos?limit=60&offset=0': { entries: [kept('a'), kept('b')], total: 3, hasMore: true },
      'GET /api/v1/photos?limit=60&offset=2': { entries: [kept('b'), kept('c')], total: 3, hasMore: false },
      'GET /api/v1/photos?q=dusk&limit=60&offset=0': { entries: [kept('c')], total: 1, hasMore: false },
    });
    await vi.waitFor(() => expect(source.entries()).toHaveLength(2));
    expect(source.kind()).toBe('flat');
    expect(source.total()).toBe(3);
    expect(source.more()).toMatchObject({ hasMore: true });
    source.loadMore();
    await vi.waitFor(() => expect(source.entries().map((entry) => entry.id)).toEqual(['a', 'b', 'c']));
    expect(source.more()).toMatchObject({ hasMore: false });
    search.set(' dusk ');
    TestBed.tick();
    await vi.waitFor(() => expect(source.entries().map((entry) => entry.id)).toEqual(['c']));
    expect(asked()).toContain('GET /api/v1/photos?q=dusk&limit=60&offset=0');
  });

  const roll = { linkId: 'roll-1', albumLinkId: null, mountPointId: 'mp-shelf', relativePath: 'rolls/one.webp', fileName: 'one.webp', mimeType: 'image/webp', fileSizeBytes: 9, createdAt: T, sha256: 'x', isPortrait: true, usedInChatCount: 2 };

  it("promotes, keeps and deletes an avatar roll through the roll's own routes", async () => {
    const { source, asked } = read(avatarRollsView('char-1'), {
      'GET /api/v1/characters/char-1/avatar-rolls?limit=200': { entries: [roll], total: 1, hasMore: false },
      'POST /api/v1/characters/char-1/avatar-rolls/roll-1?action=set-avatar': { linkId: 'album-1' },
      'POST /api/v1/characters/char-1/avatar-rolls/roll-1?action=save-to-album': { alreadyInAlbum: true },
    });
    await vi.waitFor(() => expect(source.entries()).toHaveLength(1));
    const entry = source.entries()[0];
    expect(entry.roll).toEqual({ inAlbum: false, isPortrait: true, usedInChatCount: 2 });
    expect(source.deleteUrl(entry)).toBe('/api/v1/characters/char-1/avatar-rolls/roll-1');
    expect(await source.setAvatar(entry)).toBe('album-1');
    expect(await source.keepInAlbum(entry)).toEqual({ alreadyInAlbum: true });
    expect(asked()).not.toContain('POST /api/v1/characters/char-1?action=avatar');
  });
});

describe('injectLibrarySource: writes', () => {
  it('settles the store written, the store sent to and the store lists', async () => {
    const { source, requests } = read(storeView('mp-shelf'), {
      'POST /api/v1/mount-points/mp-shelf?action=move-file': { success: true },
    });
    await vi.waitFor(() => expect(source.entries()).toHaveLength(3));
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await source.opsFor('mp-shelf').moveFile('gears.md', { mountPointId: 'mp-uploads', path: 'filed/gears.md' });
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({ sourcePath: 'gears.md', destMountPointId: 'mp-uploads', destPath: 'filed/gears.md' });
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([queryKeys.mountPoints.store('mp-shelf'), queryKeys.mountPoints.store('mp-uploads'), queryKeys.mountPoints.lists]),
    );
  });

  it('sets an album picture as the avatar by its link', async () => {
    const { source, requests } = read(characterAlbumView('char-1'), { 'POST /api/v1/characters/char-1?action=avatar': { success: true } });
    await source.setAvatar({ id: 'link-7', mountPointId: 'mp-shelf' } as LibraryEntry);
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({ imageId: 'link-7' });
  });
});

describe('LayoutMemory', () => {
  it('is one choice per key, kept in the browser, and null until made', () => {
    TestBed.configureTestingModule({});
    const memory = TestBed.inject(LayoutMemory);
    const layout = memory.for('spec.layout');
    expect(layout()).toBeNull();
    layout.set('grid');
    TestBed.tick();
    expect(memory.for('spec.layout')()).toBe('grid');
    expect(window.localStorage.getItem('spec.layout')).toBe('grid');
    TestBed.resetTestingModule();
    expect(TestBed.inject(LayoutMemory).for('spec.layout')()).toBe('grid');
  });
});
