import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { byText, clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { FULL_SCREEN_IMAGE_FRAME, SAVE_IMAGE_DIALOG, type FullScreenImageView, type ItemImageSaveRequest } from './item-image-viewer';
import { ItemPicturesSection, type ItemPicture, type ItemPicturesSpec } from './item-pictures-section';

// Mirrors `__tests__/unit/components/item-browser/item-pictures-section.test.tsx`
// and, for the viewer, `item-image-viewer.test.tsx`.

let frameView: FullScreenImageView | null = null;
let saveRequest: ItemImageSaveRequest | null = null;

@Component({ selector: 'qt-test-frame', changeDetection: ChangeDetectionStrategy.OnPush, template: `<p data-testid="viewer">{{ read() }}</p>` })
class Frame {
  readonly view = input.required<FullScreenImageView>();
  protected read(): string {
    frameView = this.view();
    return `${frameView.src} ${frameView.caption.note ?? 'no-note'}`;
  }
}

@Component({ selector: 'qt-test-save', changeDetection: ChangeDetectionStrategy.OnPush, template: `<p data-testid="save">{{ read() }}</p>` })
class SaveDialog {
  readonly request = input.required<ItemImageSaveRequest>();
  protected read(): string {
    saveRequest = this.request();
    return 'saving';
  }
}

const picture = (fileId: string, extra: Partial<ItemPicture> = {}): ItemPicture => ({ fileId, thumbnailUrl: `/thumb/${fileId}`, ...extra });

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemPicturesSection],
  template: `<qt-item-pictures-section [spec]="spec()" [container]="{ scope: 'general', id: null }" itemId="i1" itemTitle="Opera glass" />`,
})
class Host {
  readonly request = vi.fn(async (_url: string, _method: string, _body?: unknown): Promise<unknown> => ({}));
  readonly spec = signal<ItemPicturesSpec>({
    kind: 'inventory',
    imagesKey: (id) => queryKeys.inventory.images(id),
    imagesUrl: (_container, id, action) => `/images/${id}${action ? `?action=${action}` : ''}`,
    request: this.request,
    refreshKeys: (id) => [queryKeys.inventory.images(id), queryKeys.inventory.lists],
    describeError: (error, fallback) => `${(error as Error).message} (${fallback})`,
    generatingLabel: 'Drawing…',
    emptyText: 'Nothing hung yet.',
    inheritedNote: 'From the archetype.',
    viewLabel: (index, title) => `View ${index + 1} of ${title}`,
  });
}

const toasts = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
const dialogs = { confirm: vi.fn(async () => true) };
const fetched = vi.fn();
let fixture: ComponentFixture<Host>;
let queryClient: QueryClient;
let listed: { current: string | null; images: ItemPicture[] };

async function show(images: ItemPicture[], opts: { change?: (host: Host) => void; frame?: boolean; save?: boolean } = {}) {
  listed = { current: images[0]?.fileId ?? null, images };
  fetched.mockImplementation(async (url: string) => (String(url).includes('?action=') ? jsonResponse({}) : jsonResponse(listed)));
  vi.stubGlobal('fetch', fetched);
  queryClient = createTestQueryClient();
  configureQueryTestBed(queryClient, [
    { provide: ToastService, useValue: toasts },
    { provide: DialogService, useValue: dialogs },
    ...(opts.frame === false ? [] : [{ provide: FULL_SCREEN_IMAGE_FRAME, useValue: Frame }]),
    ...(opts.save === false ? [] : [{ provide: SAVE_IMAGE_DIALOG, useValue: SaveDialog }]),
  ]);
  ({ fixture } = mount(Host));
  opts.change?.(fixture.componentInstance);
  await settle(fixture);
  await vi.waitFor(() => expect(document.body.textContent).not.toContain('Loading pictures…'));
  await settle(fixture);
}

const click = async (text: string) => {
  byText(text).click();
  await settle(fixture);
};
const view = async (index: number) => {
  document.querySelector<HTMLElement>(`[aria-label="View ${index} of Opera glass"]`)!.click();
  await settle(fixture);
};

beforeEach(() => {
  frameView = null;
  saveRequest = null;
});
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('ItemPicturesSection', () => {
  it('says so when there are no pictures', async () => {
    await show([]);
    expect(byText('Nothing hung yet.')).toBeTruthy();
    expect(document.querySelector('section')!.hasAttribute('aria-labelledby')).toBe(false);
  });

  it('makes a picture current, and refreshes what it changed', async () => {
    await show([picture('f1'), picture('f2')]);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    expect((byText('Current') as HTMLButtonElement).disabled).toBe(true);
    await click('Use');
    expect(fixture.componentInstance.request).toHaveBeenCalledWith('/images/i1?action=set-current', 'POST', { linkId: 'f2' });
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.inventory.lists }));
  });

  it('says it is drawing, and names a failure in the kind’s words', async () => {
    let refuse: (error: Error) => void = () => {};
    await show([picture('f1')], {
      change: (host) => host.request.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject))),
    });
    byText('Generate').click();
    fixture.detectChanges();
    expect(byText('Drawing…')).toBeTruthy();
    refuse(new Error('no'));
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('no (The picture would not oblige)'));
  });

  it('leaves an inherited picture alone', async () => {
    await show([picture('f1', { inherited: true })]);
    expect(byText('From the archetype.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Delete');
  });

  it('asks before it takes a picture down (#311)', async () => {
    await show([picture('f1')]);
    dialogs.confirm.mockResolvedValueOnce(false);
    await click('Delete');
    expect(fixture.componentInstance.request).not.toHaveBeenCalled();
    await click('Delete');
    await vi.waitFor(() =>
      expect(fixture.componentInstance.request).toHaveBeenCalledWith('/images/i1?action=delete-image', 'POST', { linkId: 'f1' }),
    );
    expect(dialogs.confirm).toHaveBeenLastCalledWith({
      body: 'Take this picture down for good? It cannot be rehung.',
      confirmLabel: 'Delete picture',
      tone: 'danger',
    });
  });

  describe('uploading (#265)', () => {
    const pick = (input: HTMLInputElement, file: File) => {
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const file = new File(['bytes'], 'glass.png', { type: 'image/png' });
    const uploads = () => fetched.mock.calls.filter(([url]) => url === '/images/i1?action=upload');

    it('a real button opens the chooser, named by the kind when it has a name', async () => {
      await show([], { change: (host) => host.spec.update((spec) => ({ ...spec, uploadLabel: (title) => `Upload a picture of ${title}` })) });
      const open = vi.spyOn(document.querySelector<HTMLInputElement>('input[type="file"]')!, 'click').mockImplementation(() => {});
      expect(byText('Upload…').getAttribute('aria-label')).toBe('Upload a picture of Opera glass');
      byText('Upload…').click();
      expect(open).toHaveBeenCalledTimes(1);
    });

    it('sends the file, and the same one can go up twice', async () => {
      await show([]);
      const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      const cleared = vi.spyOn(HTMLInputElement.prototype, 'value', 'set');
      pick(input, file);
      await vi.waitFor(() => expect(uploads()).toHaveLength(1));
      expect(cleared).toHaveBeenCalledWith('');
      cleared.mockRestore();
      pick(input, file);
      await vi.waitFor(() => expect(uploads()).toHaveLength(2));
      const init = uploads()[0][1] as RequestInit;
      expect(init.method).toBe('POST');
      expect((init.body as FormData).get('file')).toBeInstanceOf(File);
      expect(init.headers).toBeUndefined();
    });

    it('gives the server’s sentence for a refusal, else its own', async () => {
      await show([]);
      const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      fetched.mockImplementation(async () => jsonResponse({ error: 'Too large by half' }, 413));
      pick(input, file);
      await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Too large by half (The picture would not oblige)'));
      fetched.mockImplementation(async () => jsonResponse(null, 500));
      pick(input, file);
      await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Upload failed (The picture would not oblige)'));
    });
  });
});

describe('ItemImageViewer', () => {
  it('shows the picture, walks the pictures round, and closes', async () => {
    await show([picture('f1'), picture('f2')], { change: (host) => host.spec.update((spec) => ({ ...spec, noteCurrent: true })) });
    await view(1);
    expect(document.querySelector('[data-testid="viewer"]')!.textContent).toBe('/api/v1/files/f1 Current picture');
    expect(frameView).toMatchObject({ alt: 'Picture of Opera glass', filename: 'Opera_glass.webp', walkable: true, keyboardActive: true });
    frameView!.previous();
    await settle(fixture);
    expect(document.querySelector('[data-testid="viewer"]')!.textContent).toBe('/api/v1/files/f2 no-note');
    frameView!.next();
    await settle(fixture);
    expect(frameView!.imageId).toBe('f1');
    frameView!.close();
    await settle(fixture);
    expect(document.querySelector('[data-testid="viewer"]')).toBeNull();
  });

  it('hands the save dialog the kind’s own target, and leaves it the keyboard', async () => {
    await show([picture('f1')]);
    await view(1);
    expect(frameView!.walkable).toBe(false);
    expect(frameView!.actions.map((action) => action.label)).toEqual(['Save to a document store', 'Download', 'Copy to clipboard']);
    frameView!.actions[0].run();
    await settle(fixture);
    expect(saveRequest).toMatchObject({
      target: { kind: 'inventory', itemId: 'i1', container: { scope: 'general', id: null }, fileId: 'f1' },
      attachments: [{ id: 'f1', filename: 'Opera_glass.webp', mimeType: 'image/webp' }],
    });
    expect(frameView!.keyboardActive).toBe(false);
    saveRequest!.saved({ mountPoint: 'The Archive' });
    expect(toasts.success).toHaveBeenCalledWith('Saved to The Archive');
    saveRequest!.close();
    await settle(fixture);
    expect(document.querySelector('[data-testid="save"]')).toBeNull();
  });

  it('removes a missing picture through the kind’s own route (bug 194)', async () => {
    await show([picture('f1')]);
    await view(1);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await frameView!.removeMissing();
    const removal = fetched.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'POST')!;
    expect(removal[0]).toBe('/api/v1/inventory/i1/images?scope=general&action=delete-image');
    expect(JSON.parse(String((removal[1] as RequestInit).body))).toEqual({ linkId: 'f1' });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.inventory.all });
  });

  it('without the full-screen frame, says so and leaves nothing open; the save dialog is the Salon’s', async () => {
    await show([picture('f1')], { frame: false });
    await view(1);
    await vi.waitFor(() => expect(toasts.info).toHaveBeenCalledWith('The full-screen picture viewer has not been ported to the Angular app yet.'));
    await settle(fixture);
    expect(document.querySelector('qt-item-image-viewer')).toBeNull();
    clearBody();
    await show([picture('f1')], { save: false });
    await view(1);
    frameView!.actions[0].run();
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Save image to album');
    });
  });
});
