import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiFetchError } from '@/lib/query/fetcher';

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
  vi.unstubAllGlobals();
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
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(button('Share')).not.toBeNull();
    dialog().querySelector('img')!.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(dialog().textContent).toContain('Image Deleted'));
    expect(button('Share')).toBeNull();
    expect(button('Download')).toBeNull();
    expect(dialog().textContent).not.toContain('Bin');
    fixture.componentInstance.src.set('/pictures/b.webp');
    await settle(fixture);
    expect(dialog().querySelector('img')).not.toBeNull();
    expect(dialog().textContent).toContain('Bin');
  });

  it('draws the picture again on a retry when the file is still there', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
    const { fixture } = mount(Host);
    await settle(fixture);
    dialog().querySelector('img')!.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(dialog().textContent).toContain('Image Not Loaded'));
    [...dialog().querySelectorAll('button')].find((b) => b.textContent!.trim() === 'Try again')!.click();
    await settle(fixture);
    expect(dialog().querySelector('img')).not.toBeNull();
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
  /** The server's answer to being asked after the picture: 404 unless a test says otherwise. */
  let head: () => Promise<Response>;
  let sent: string[];
  let answers: Response[];

  beforeEach(() => {
    head = async () => new Response(null, { status: 404 });
    sent = [];
    answers = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'HEAD') return head();
      sent.push(`${init?.method} ${url}`);
      return answers.shift()!;
    }));
  });

  function placeholder(inputs: Record<string, unknown>, confirm: boolean[] = []) {
    const dialogs = { confirm: vi.fn(async (_ask: { body: string }) => confirm.shift() ?? true) };
    const { fixture, element } = mountWith(inputs, dialogs);
    return { fixture, element, dialogs, toasts: TestBed.inject(ToastService) };
  }
  function mountWith(inputs: Record<string, unknown>, dialogs: object) {
    TestBed.configureTestingModule({ providers: [{ provide: DialogService, useValue: dialogs }] });
    const fixture = TestBed.createComponent(DeletedImagePlaceholder);
    for (const [name, value] of Object.entries({ imageId: 'img-1', filename: 'gown.webp', src: '/pictures/gown.webp', ...inputs })) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement };
  }

  const press = async (element: HTMLElement, words: string) => {
    const found = () => [...element.querySelectorAll('button')].find((b) => b.textContent!.trim() === words);
    await vi.waitFor(() => expect(found()).toBeTruthy());
    found()!.click();
  };
  const inUse = () =>
    new Response(
      JSON.stringify({ error: 'In use', details: { code: 'FILE_HAS_ASSOCIATIONS', associations: { characters: [{ id: 'c', name: 'Wilhelmina', usage: 'default' }], messages: [] } } }),
      { status: 400 },
    );

  it.each([
    ['is there', async () => new Response(null, { status: 200 })],
    ['is behind a server error', async () => new Response(null, { status: 503 })],
    ['is behind a lock', async () => new Response(null, { status: 423 })],
    ['cannot be asked after', async () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('does not call a picture deleted, or offer to remove it, when it %s', async (_case, answer) => {
    head = answer;
    const { fixture, element } = placeholder({});
    const again = vi.fn();
    fixture.componentInstance.retried.subscribe(again);
    expect(element.textContent).not.toContain('Image Deleted');
    await vi.waitFor(() => expect(element.textContent).toContain('Image Not Loaded'));
    expect(element.textContent).not.toContain('Remove');
    await press(element, 'Try again');
    expect(again).toHaveBeenCalledTimes(1);
  });

  it('names the file at its given size, and neither in the compact, filling form', () => {
    const large = placeholder({ width: 500, height: 300 }).element.firstElementChild as HTMLElement;
    expect(large.textContent).toContain('gown.webp');
    expect(large.style.width).toBe('500px');
    TestBed.resetTestingModule();
    const small = placeholder({ placeholderClass: 'w-full h-full !p-2' }).element.firstElementChild as HTMLElement;
    expect(small.textContent).not.toContain('gown.webp');
    expect(small.style.width).toBe('');
  });

  it('asks, lists what still uses the picture in a second question, then removes the reference', async () => {
    answers = [inUse(), new Response(JSON.stringify({ success: true }))];
    const { fixture, element, dialogs } = placeholder({});
    const gone = vi.fn();
    fixture.componentInstance.cleanedUp.subscribe(gone);
    await press(element, 'Remove');
    await vi.waitFor(() => expect(gone).toHaveBeenCalled());
    expect(dialogs.confirm).toHaveBeenCalledTimes(2);
    expect(dialogs.confirm.mock.calls[1][0].body).toContain('Wilhelmina’s portrait');
    expect(sent).toEqual(['DELETE /api/v1/images/img-1', 'DELETE /api/v1/images/img-1?dissociate=true']);
  });

  it('leaves a picture still in use alone on a no to its uses', async () => {
    answers = [inUse()];
    const { fixture, element, dialogs } = placeholder({}, [true, false]);
    const gone = vi.fn();
    fixture.componentInstance.cleanedUp.subscribe(gone);
    await press(element, 'Remove');
    await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalledTimes(2));
    await settle(fixture);
    expect(sent).toEqual(['DELETE /api/v1/images/img-1']);
    expect(gone).not.toHaveBeenCalled();
  });

  const refused = (status: number, error: string) => new Response(JSON.stringify({ error }), { status });

  it.each([
    ['at once', () => [refused(404, 'Image not found')]],
    ['while its uses were being asked about', () => [inUse(), refused(404, 'Image not found')]],
  ])('counts a reference the server no longer has as removed, when it went %s', async (_case, given) => {
    answers = given();
    const { fixture, element, toasts } = placeholder({});
    const gone = vi.fn();
    fixture.componentInstance.cleanedUp.subscribe(gone);
    await press(element, 'Remove');
    await vi.waitFor(() => expect(gone).toHaveBeenCalledTimes(1));
    expect(answers).toEqual([]);
    expect(toasts.toasts()).toEqual([]);
  });

  it('says why any other refusal kept the reference', async () => {
    answers = [refused(500, 'Failed to delete image')];
    const { fixture, element, toasts } = placeholder({});
    const gone = vi.fn();
    fixture.componentInstance.cleanedUp.subscribe(gone);
    await press(element, 'Remove');
    await vi.waitFor(() => expect(toasts.toasts().map((toast) => toast.message)).toEqual(['Failed to delete image']));
    expect(gone).not.toHaveBeenCalled();
  });

  it('does not take a 404 from the owner’s own removal for a reference that is gone', async () => {
    const remove = vi.fn(async () => {
      throw new ApiFetchError('Request failed: 404', 404, { error: 'Wardrobe item not found' });
    });
    const { fixture, element, toasts } = placeholder({ remove });
    const gone = vi.fn();
    fixture.componentInstance.cleanedUp.subscribe(gone);
    await press(element, 'Remove');
    await vi.waitFor(() => expect(toasts.toasts().map((toast) => toast.message)).toEqual(['Wardrobe item not found']));
    expect(gone).not.toHaveBeenCalled();
  });

  it('uses the owner’s own removal, and says why it failed', async () => {
    const remove = vi.fn(async () => {
      throw new Error('The wardrobe is locked');
    });
    const { element, toasts } = placeholder({ remove });
    await press(element, 'Remove');
    await vi.waitFor(() => expect(toasts.toasts().map((toast) => toast.message)).toEqual(['The wardrobe is locked']));
  });

  it('does nothing on a no', async () => {
    const remove = vi.fn(async () => {});
    const { element, dialogs } = placeholder({ remove }, [false]);
    await press(element, 'Remove');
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
