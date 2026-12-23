import { ChangeDetectionStrategy, Component, input, signal, type Provider } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { clearBody, mount, settle } from '../../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse } from '../../../testing/query-harness';
import { DialogService } from '../../../ui/dialog.service';
import { ToastService } from '../../../ui/toast.service';
import { FULL_SCREEN_IMAGE_FRAME, type FullScreenImageView } from '../../item-browser/item-image-viewer';
import { ITEM_PICTURE_FRAME } from '../../item-browser/item-picture-frame';
import { GENERAL, SHIRT, button, buttons, person, shared, wardrobeFetch } from '../wardrobe-fixtures';
import { WardrobeItemImageSection } from './item-image-section';

// Mirrors the picture section of
// `components/wardrobe/__tests__/wardrobe-item-images-ui.test.tsx`.

let view: FullScreenImageView;
@Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: `<p data-testid="frame">{{ read() }}</p>` })
class Frame {
  readonly view = input.required<FullScreenImageView>();
  protected read(): string {
    view = this.view();
    return `${view.src} | ${view.caption.note}`;
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WardrobeItemImageSection],
  template: `<qt-wardrobe-item-image-section [item]="item()" [container]="container()" (imageChanged)="changed()" />`,
})
class Host {
  readonly item = signal<TierItem | null>({ ...SHIRT, imageFileId: 'f2' });
  readonly container = signal<WardrobeContainer | null>({ scope: 'character', id: 'c1' });
  readonly changed = vi.fn();
}

const IMAGES = {
  current: 'f2',
  images: [
    { fileId: 'f2', source: 'GENERATED', model: 'flux-pro', prompt: 'a linen shirt', createdAt: '2026-10-02T00:00:00Z' },
    { fileId: 'f1', source: 'UPLOADED', model: null, prompt: null, createdAt: '2026-10-01T00:00:00Z' },
  ],
};
const PROFILES = [
  { id: 'plain', name: 'Plain', provider: 'OPENAI', modelName: 'm', isDefault: true },
  { id: 'frank', name: 'Frank', provider: 'FAL', modelName: 'n', isDangerousCompatible: true },
];
const AT = '/api/v1/wardrobe/shirt/images';
const toasts = { success: vi.fn(), error: vi.fn() };
const dialogs = { confirm: vi.fn(async () => true) };
let server: ReturnType<typeof wardrobeFetch>;
let fixture: ComponentFixture<Host>;
let element: HTMLElement;
const { click, choose } = person(() => fixture);

async function show(
  answers: Record<string, unknown> = {},
  change: (host: Host) => void = () => {},
  frame: Provider = { provide: FULL_SCREEN_IMAGE_FRAME, useValue: Frame },
) {
  server = wardrobeFetch({
    [`GET ${AT}`]: IMAGES,
    'GET /api/v1/image-profiles': { profiles: PROFILES },
    'GET /api/v1/settings/chat': { wardrobeImageSettings: { imageProfileId: 'frank' } },
    ...answers,
  });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [
    { provide: ToastService, useValue: toasts },
    { provide: DialogService, useValue: dialogs },
    frame,
  ]);
  ({ fixture, element } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
  await settle(fixture);
}
const entries = () => element.querySelectorAll<HTMLElement>('[data-testid="wardrobe-item-image-history-entry"]');
const caption = () => element.querySelector('[data-testid="wardrobe-item-image-caption"]')?.textContent;

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the item editor’s Picture section', () => {
  it('only says so while there is no item to hang a picture on', async () => {
    await show({}, (host) => {
      host.item.set(null);
      host.container.set(null);
    });
    expect(element.textContent).toContain('Save the item first; then it may sit for its portrait.');
    expect(element.querySelector('button')).toBeNull();
  });

  it('shows the picture, who drew it and every one before it', async () => {
    await show();
    expect(element.querySelector('[data-testid="wardrobe-item-image-current"]')!.getAttribute('src')).toBe('/api/v1/files/f2');
    expect(caption()).toBe('Drawn by flux-pro');
    expect(entries()).toHaveLength(2);
    expect(buttons('Make current', element)).toHaveLength(1);
    expect(server.requests.some(({ url }) => url.startsWith(`${AT}?scope=character&id=c1`))).toBe(true);
    clearBody();
    await show({ 'GET /api/v1/wardrobe/shirt/images': IMAGES }, (host) => {
      host.item.set(shared('shirt', 'Shirt', GENERAL, { imageFileId: 'f2' }));
      host.container.set({ scope: 'general', id: null });
    });
    expect(caption()).toBe('Drawn by flux-pro · catalogue shot');
  });

  it('opens a picture full screen, and walks to the end of the history and no further', async () => {
    await show();
    await click(button('View the picture of Linen Shirt full size', element));
    const frame = () => document.querySelector('[data-testid="frame"]')!.textContent;
    expect(frame()).toBe('/api/v1/files/f2 | Current picture · 1 of 2');
    expect([view.hasPrevious, view.hasNext]).toEqual([false, true]);
    view.next();
    await settle(fixture);
    expect(frame()).toBe('/api/v1/files/f1 | Earlier picture · 2 of 2');
    expect([view.hasPrevious, view.hasNext]).toEqual([true, false]);
    view.close();
    await settle(fixture);
    expect(document.querySelector('[data-testid="frame"]')).toBeNull();
  });

  it('offers no way past either end in the full-screen viewer itself', async () => {
    await show({}, undefined, ITEM_PICTURE_FRAME);
    await click(button('View the picture of Linen Shirt full size', element));
    const step = (way: string) => document.querySelector<HTMLButtonElement>(`button[title^="${way} image"]`);
    expect(step('Previous')).toBeNull();
    await click(step('Next')!);
    expect(document.body.textContent).toContain('Earlier picture · 2 of 2');
    expect(step('Next')).toBeNull();
    expect(step('Previous')).toBeTruthy();
  });

  it('draws one with the designated profile, or another just this once', async () => {
    await show({
      [`POST ${AT}`]: { current: 'f2', rerouted: true, image: IMAGES.images[0], profile: { id: 'frank', name: 'Frank' } },
    });
    await click(button('Generate', element));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('The portrait is hung — drawn at the uncensored desk'));
    await settle(fixture);
    expect(caption()).toBe('Drawn by Frank · rerouted to the uncensored desk');
    expect(fixture.componentInstance.changed).toHaveBeenCalledTimes(1);

    await click(button('Choose an image profile', element));
    const select = element.querySelector('select')!;
    expect(select.value).toBe('frank');
    expect(select.selectedOptions[0].textContent).toBe('Frank — FAL/n · uncensored · designated');
    await choose(select, 'plain');
    await click(button('Generate with this', element));
    await vi.waitFor(() => expect(server.writes()).toHaveLength(2));
    expect(server.writes().map(({ body }) => body)).toEqual([{}, { imageProfileId: 'plain' }]);
  });

  it('says who declined to paint it, and offers another', async () => {
    await show({
      [`POST ${AT}`]: () =>
        jsonResponse(
          { error: 'Refused', details: { refused: true, trail: [{ profileName: 'Frank', detail: 'too daring' }] } },
          422,
        ),
    });
    await click(button('Generate', element));
    await vi.waitFor(() => expect(element.querySelector('[role="alert"]')).toBeTruthy());
    expect(element.querySelector('[role="alert"]')!.textContent).toMatch(/declined to paint it.*Try another profile\.$/);
    expect(buttons('Generate with this', element)).toHaveLength(1);
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it('makes an earlier one current, and takes one down only when told to', async () => {
    await show();
    await click(button('Make current', element));
    await vi.waitFor(() => expect(server.writes()).toHaveLength(1));
    dialogs.confirm.mockResolvedValueOnce(false);
    await click(button('Delete', entries()[1]));
    expect(server.writes()).toHaveLength(1);
    await click(button('Delete', entries()[1]));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Picture taken down'));
    expect(server.writes()[0].url).toContain('action=set-current');
    expect(server.writes()[1].url).toContain('action=delete-image');
    expect(server.writes()[1].body).toEqual({ linkId: 'f1' });
  });

  it('hangs a picture of a kind it knows, and no other', async () => {
    await show();
    const chooser = element.querySelector<HTMLInputElement>('input[type="file"]')!;
    const give = async (type: string) => {
      Object.defineProperty(chooser, 'files', { configurable: true, value: [new File(['x'], 'look', { type })] });
      chooser.dispatchEvent(new Event('change', { bubbles: true }));
      await settle(fixture);
    };
    await give('text/plain');
    expect(toasts.error).toHaveBeenCalledWith('Only JPEG, PNG, WebP or GIF pictures may be hung');
    expect(server.writes()).toEqual([]);
    await give('image/png');
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Picture hung'));
    expect(server.writes()[0].url).toContain('action=upload');
  });

  it('cannot draw without an image profile', async () => {
    await show({ 'GET /api/v1/image-profiles': { profiles: [] } });
    expect(button('Generate', element).disabled).toBe(true);
    expect(button('Generate', element).title).toBe('No image profiles are configured');
  });
});
