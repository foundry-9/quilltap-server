import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { ToastService } from '../../ui/toast.service';
import { DialogService } from '../../ui/dialog.service';
import { DeletedImagePlaceholder } from './deleted-image-placeholder';
import { FullScreenImageViewer, ViewerCaption, ViewerCorner, type FullScreenImageAction } from './full-screen-image-viewer';
import { UncensoredBadge } from './uncensored-badge';

@Component({
  selector: 'qt-spec-viewer-host',
  imports: [FullScreenImageViewer, ViewerCaption, ViewerCorner],
  template: `
    <div class="qt-workspace">
      @if (mounted()) {
        <qt-full-screen-image-viewer
          [src]="src()"
          alt="The conservatory at dusk"
          imageId="file-1"
          filename="conservatory.webp"
          [actions]="actions"
          [hasPrevious]="true"
          [hasNext]="hasNext()"
          [keyboardActive]="keys()"
          (closed)="closes = closes + 1"
          (previous)="steps.push(-1)"
          (next)="steps.push(1)"
        >
          <ng-container qtViewerCaption>Dusk, from the east door</ng-container>
          <ng-container qtViewerCorner><button type="button">Bin</button></ng-container>
        </qt-full-screen-image-viewer>
      }
    </div>
  `,
})
class Host {
  readonly mounted = signal(true);
  readonly src = signal('/pictures/a.webp');
  readonly hasNext = signal(false);
  readonly keys = signal(true);
  closes = 0;
  steps: number[] = [];
  ran = 0;
  readonly actions: FullScreenImageAction[] = [{ icon: 'download', label: 'Download', run: () => (this.ran += 1) }];
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const button = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

afterEach(() => {
  delete window.quilltap;
  clearBody();
  document.body.style.overflow = '';
});

describe('FullScreenImageViewer', () => {
  it('sits on the window, out of the workspace, marked as a window layer, and locks the page scroll', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(dialog().parentElement).toBe(document.body);
    expect(dialog().hasAttribute('data-qt-window-layer')).toBe(true);
    expect(dialog().getAttribute('aria-label')).toBe('The conservatory at dusk');
    expect(document.body.style.overflow).toBe('hidden');

    fixture.componentInstance.mounted.set(false);
    await settle(fixture);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.style.overflow).toBe('');
  });

  it('closes on the backdrop and on Close, not on the picture, the caption or an action', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    const host = fixture.componentInstance;
    dialog().querySelector('img')!.click();
    [...dialog().querySelectorAll<HTMLElement>('div')].find((d) => d.textContent?.trim() === 'Dusk, from the east door')!.click();
    button('Download')!.click();
    expect(host.ran).toBe(1);
    expect(host.closes).toBe(0);
    dialog().click();
    expect(host.closes).toBe(1);
    button('Close')!.click();
    expect(host.closes).toBe(2);
  });

  it('answers Escape and the arrows it offers, and none while the keyboard is another dialog’s', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    const host = fixture.componentInstance;
    pressKey('ArrowLeft', document.body);
    pressKey('ArrowRight', document.body);
    expect(host.steps).toEqual([-1]);
    expect(button('Next image (Right Arrow)')).toBeNull();
    host.hasNext.set(true);
    await settle(fixture);
    pressKey('ArrowRight', document.body);
    expect(host.steps).toEqual([-1, 1]);
    pressKey('Escape', document.body);
    expect(host.closes).toBe(1);
    host.keys.set(false);
    await settle(fixture);
    pressKey('Escape', document.body);
    pressKey('ArrowLeft', document.body);
    expect(host.closes).toBe(1);
    expect(host.steps).toEqual([-1, 1]);
  });

  it('puts the placeholder where the bytes are gone, hides the buttons, and forgets the miss at the next picture', async () => {
    window.quilltap = { share: vi.fn() } as unknown as NonNullable<Window['quilltap']>;
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(button('Share')).not.toBeNull();
    dialog().querySelector('img')!.dispatchEvent(new Event('error'));
    await settle(fixture);
    expect(dialog().textContent).toContain('Image Deleted');
    expect(button('Share')).toBeNull();
    expect(button('Download')).toBeNull();
    expect(dialog().textContent).not.toContain('Bin');
    fixture.componentInstance.src.set('/pictures/b.webp');
    await settle(fixture);
    expect(dialog().querySelector('img')).not.toBeNull();
    expect(dialog().textContent).toContain('Bin');
  });

  it('shares the picture through the shell, anchored to the button, without closing', async () => {
    const share = vi.fn(async () => ({ ok: true }));
    window.quilltap = { share } as unknown as NonNullable<Window['quilltap']>;
    const { fixture } = mount(Host);
    await settle(fixture);
    const pressed = button('Share')!;
    pressed.getBoundingClientRect = () => ({ left: 900, bottom: 56 }) as DOMRect;
    pressed.click();
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share).toHaveBeenCalledWith({
      title: 'The conservatory at dusk',
      files: [{ filename: 'conservatory.webp', url: '/pictures/a.webp' }],
      anchor: { x: 900, y: 56 },
    });
    expect(fixture.componentInstance.closes).toBe(0);
  });
});

describe('DeletedImagePlaceholder', () => {
  function placeholder(inputs: Record<string, unknown>, confirm = true) {
    const dialogs = { confirm: vi.fn(async () => confirm) };
    const { fixture, element } = mountWith(inputs, dialogs);
    return { fixture, element, dialogs, toasts: TestBed.inject(ToastService) };
  }
  function mountWith(inputs: Record<string, unknown>, dialogs: object) {
    TestBed.configureTestingModule({ providers: [{ provide: DialogService, useValue: dialogs }] });
    const fixture = TestBed.createComponent(DeletedImagePlaceholder);
    for (const [name, value] of Object.entries({ imageId: 'img-1', filename: 'gown.webp', ...inputs })) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('names the file at its given size, and neither in the compact, filling form', () => {
    const large = placeholder({ width: 500, height: 300 }).element.firstElementChild as HTMLElement;
    expect(large.textContent).toContain('gown.webp');
    expect(large.style.width).toBe('500px');
    TestBed.resetTestingModule();
    const small = placeholder({ placeholderClass: 'w-full h-full !p-2' }).element.firstElementChild as HTMLElement;
    expect(small.textContent).not.toContain('gown.webp');
    expect(small.style.width).toBe('');
  });

  it('asks, then deletes the reference with its uses and says it is gone', async () => {
    const answers = [
      new Response(JSON.stringify({ error: 'In use', details: { code: 'FILE_HAS_ASSOCIATIONS', associations: { characters: [], messages: [] } } }), { status: 400 }),
      new Response(JSON.stringify({ success: true })),
    ];
    const fetched = vi.fn(async () => answers.shift()!);
    vi.stubGlobal('fetch', fetched);
    const { fixture, element, dialogs } = placeholder({});
    const gone = vi.fn();
    fixture.componentInstance.cleanedUp.subscribe(gone);
    element.querySelector('button')!.click();
    await vi.waitFor(() => expect(gone).toHaveBeenCalled());
    expect(dialogs.confirm).toHaveBeenCalledTimes(1);
    expect(fetched.mock.calls).toEqual([
      ['/api/v1/images/img-1', { method: 'DELETE' }],
      ['/api/v1/images/img-1?dissociate=true', { method: 'DELETE' }],
    ]);
  });

  it('uses the owner’s own removal, and says why it failed', async () => {
    const remove = vi.fn(async () => {
      throw new Error('The wardrobe is locked');
    });
    const { element, toasts } = placeholder({ remove });
    element.querySelector('button')!.click();
    await vi.waitFor(() => expect(toasts.toasts().map((toast) => toast.message)).toEqual(['The wardrobe is locked']));
  });

  it('does nothing on a no', async () => {
    const remove = vi.fn(async () => {});
    const { element, dialogs } = placeholder({ remove }, false);
    element.querySelector('button')!.click();
    await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalled());
    await Promise.resolve();
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('UncensoredBadge', () => {
  it.each([
    [null, false],
    ['moderated', false],
    ['uncensored-routed', true],
  ] as const)('for %s draws the badge: %s', (moderation, drawn) => {
    const fixture = TestBed.createComponent(UncensoredBadge);
    fixture.componentRef.setInput('moderation', moderation);
    fixture.detectChanges();
    const badge = (fixture.nativeElement as HTMLElement).querySelector('.qt-uncensored-badge');
    expect(badge !== null).toBe(drawn);
    if (drawn) expect(badge!.textContent).toContain('Sent round to the uncensored studio by the Concierge');
  });
});
