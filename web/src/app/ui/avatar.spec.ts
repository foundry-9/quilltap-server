import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { QueryClient } from '@tanstack/angular-query';

import { DataFeedback } from '../data/feedback';
import { clearBody, mount, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { Avatar, IMAGES_HIDDEN, getAvatarSrc, type AvatarImageSource, type AvatarSize, type AvatarStyle } from './avatar';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar],
  template: `
    <qt-avatar
      [name]="name()"
      [title]="title()"
      [src]="src()"
      [size]="size()"
      [customWidth]="customWidth()"
      [customHeight]="customHeight()"
      [styleOverride]="styleOverride()"
      [active]="active()"
      [queuePosition]="queuePosition()"
      [showName]="showName()"
      [showTitle]="showTitle()"
      [wrapperClass]="wrapperClass()"
      [clickable]="clickable()"
      [zoomable]="zoomable()"
      (clicked)="clicks.set(clicks() + 1)"
      (imageClicked)="zoomed.set($event)"
    />
  `,
})
class Host {
  readonly name = signal('ottoline Vance');
  readonly title = signal<string | null | undefined>(undefined);
  readonly src = signal<string | AvatarImageSource | null | undefined>(undefined);
  readonly size = signal<AvatarSize>('md');
  readonly customWidth = signal<number | undefined>(undefined);
  readonly customHeight = signal<number | undefined>(undefined);
  readonly styleOverride = signal<AvatarStyle | undefined>(undefined);
  readonly active = signal(false);
  readonly queuePosition = signal<number | undefined>(undefined);
  readonly showName = signal(false);
  readonly showTitle = signal(false);
  readonly wrapperClass = signal('');
  readonly clickable = signal(false);
  readonly zoomable = signal(false);
  readonly clicks = signal(0);
  readonly zoomed = signal<string | null>(null);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar],
  template: `<qt-avatar name="Barnaby Quist" title="Lamplighter" src="/pictures/barnaby.webp" [showName]="true" [showTitle]="true" />`,
})
class Plain {}

describe('qt-avatar', () => {
  let queryClient: QueryClient;
  const imagesHidden = signal(false);

  function start(globalStyle: AvatarStyle = 'CIRCULAR') {
    vi.stubGlobal(
      'fetch',
      routedFetch({
        'GET /api/v1/system/unlock': { state: 'resolved' },
        'GET /api/v1/settings/chat': { avatarDisplayStyle: globalStyle },
      }).fetchImpl,
    );
    const mounted = mount(Host);
    const frame = () => mounted.element.querySelector<HTMLElement>('.qt-avatar-image')!;
    const root = () => mounted.element.querySelector<HTMLElement>('qt-avatar > *')!;
    return { ...mounted, host: mounted.fixture.componentInstance, frame, root };
  }

  beforeEach(() => {
    imagesHidden.set(false);
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient, [
      { provide: DataFeedback, useValue: { success: () => {}, error: () => {} } },
      { provide: IMAGES_HIDDEN, useValue: imagesHidden },
    ]);
  });

  afterEach(() => {
    queryClient.clear();
    clearBody();
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty('--qt-avatar-radius');
  });

  it('reads a picture source in each of its shapes', () => {
    expect(getAvatarSrc(null)).toBeNull();
    expect(getAvatarSrc('pictures/a.webp')).toBe('/pictures/a.webp');
    expect(getAvatarSrc('/pictures/a.webp')).toBe('/pictures/a.webp');
    expect(getAvatarSrc({ defaultImage: { filepath: 'files/a.webp' } })).toBe('/files/a.webp');
    expect(getAvatarSrc({ defaultImage: { filepath: 'files/a.webp', url: '/served/a.webp' } })).toBe('/served/a.webp');
    expect(getAvatarSrc({ avatarUrl: 'https://example.test/a.webp' })).toBe('https://example.test/a.webp');
    expect(getAvatarSrc({})).toBeNull();
  });

  it('draws the initial in a circular frame when there is no picture', async () => {
    const { fixture, frame, root } = start();
    await settle(fixture);

    expect(root().tagName).toBe('DIV');
    expect(root().className).toBe('relative flex-shrink-0');
    expect(frame().className).toBe('qt-avatar-image overflow-hidden qt-bg-muted flex items-center justify-center rounded-full');
    // md is 48 by 60, but a circular avatar is as tall as it is wide.
    expect(frame().style.width).toBe('48px');
    expect(frame().style.height).toBe('48px');
    expect(frame().style.borderRadius).toBe('');
    const initial = frame().querySelector('span')!;
    expect(initial.textContent).toBe('O');
    expect(initial.className).toBe('font-bold qt-text-secondary text-lg');
    expect(frame().querySelector('img')).toBeNull();
  });

  it('draws the picture with the name as its alt text', async () => {
    const { fixture, host, frame } = start();
    host.src.set({ defaultImage: { filepath: 'files/ottoline.webp' } });
    await settle(fixture);

    const img = frame().querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/files/ottoline.webp');
    expect(img.getAttribute('alt')).toBe('ottoline Vance');
    expect(img.className).toBe('w-full h-full object-cover');
    expect(frame().querySelector('span')).toBeNull();
  });

  it('follows the global style, and keeps 4:5 when rectangular', async () => {
    const { fixture, host, frame } = start('RECTANGULAR');
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(frame().style.borderRadius).toBe('var(--radius-md)');
    });
    expect(frame().classList.contains('rounded-full')).toBe(false);
    expect(frame().style.width).toBe('48px');
    expect(frame().style.height).toBe('60px');

    host.size.set('lg');
    await settle(fixture);
    expect(frame().style.width).toBe('80px');
    expect(frame().style.height).toBe('100px');
    expect(frame().querySelector('span')!.className).toContain('text-3xl');

    // The override wins over the setting.
    host.styleOverride.set('CIRCULAR');
    await settle(fixture);
    expect(frame().classList.contains('rounded-full')).toBe(true);
    expect(frame().style.height).toBe('80px');
  });

  it('takes custom dimensions over the preset', async () => {
    const { fixture, host, frame } = start();
    host.customWidth.set(200);
    await settle(fixture);
    // Circular with a custom width alone keeps the preset's height.
    expect(frame().style.width).toBe('200px');
    expect(frame().style.height).toBe('60px');

    host.customHeight.set(90);
    await settle(fixture);
    expect(frame().style.height).toBe('90px');

    host.styleOverride.set('RECTANGULAR');
    await settle(fixture);
    expect(frame().style.height).toBe('90px');
    host.customHeight.set(undefined);
    await settle(fixture);
    expect(frame().style.height).toBe('250px');
  });

  it('rings the active avatar and adds the wrapper classes', async () => {
    const { fixture, host, frame, root } = start();
    host.active.set(true);
    host.wrapperClass.set('mx-auto');
    await settle(fixture);

    // Angular does not promise the order of bound classes.
    expect([...frame().classList]).toEqual(expect.arrayContaining(['ring-2', 'qt-ring-brand', 'ring-offset-1', 'ring-offset-card']));
    expect(root().className).toBe('relative flex-shrink-0 mx-auto');
  });

  it('shows the queue position badge only above zero', async () => {
    const { fixture, host, element } = start();
    const badge = () => element.querySelector('.qt-text-info');
    await settle(fixture);
    expect(badge()).toBeNull();

    host.queuePosition.set(0);
    await settle(fixture);
    expect(badge()).toBeNull();

    host.queuePosition.set(2);
    await settle(fixture);
    expect(badge()!.textContent!.trim()).toBe('2');
    expect(badge()!.className).toBe(
      'absolute -top-2 -right-2 w-6 h-6 rounded-full qt-bg-info/20 qt-text-info qt-text-xs font-bold flex items-center justify-center qt-shadow-md z-10',
    );
  });

  it('shows the name and the title beneath when asked', async () => {
    const { fixture, host, element } = start();
    await settle(fixture);
    expect(element.querySelector('.qt-avatar-labels')).toBeNull();

    host.showName.set(true);
    host.showTitle.set(true);
    await settle(fixture);
    expect(element.querySelector('.qt-avatar-labels')!.className).toBe('qt-avatar-labels text-center mt-1');
    expect(element.querySelector('.qt-avatar-name')!.textContent).toBe('ottoline Vance');
    // A title is asked for, but there is none to show.
    expect(element.querySelector('.qt-avatar-title')).toBeNull();

    host.title.set('Keeper of the Orrery');
    await settle(fixture);
    expect(element.querySelector('.qt-avatar-title')!.textContent).toBe('Keeper of the Orrery');
    expect(element.querySelector('.qt-avatar-title')!.className).toBe('qt-avatar-title qt-text-xs italic line-clamp-2');

    host.showName.set(false);
    await settle(fixture);
    expect(element.querySelector('.qt-avatar-name')).toBeNull();
    expect(element.querySelector('.qt-avatar-title')).not.toBeNull();
  });

  it('is a button when clickable, with the badge, the picture and the labels inside', async () => {
    const { fixture, host, root } = start();
    host.clickable.set(true);
    host.zoomable.set(true);
    host.src.set('/pictures/ottoline.webp');
    host.showName.set(true);
    host.queuePosition.set(1);
    await settle(fixture);

    expect(root().tagName).toBe('BUTTON');
    expect(root().getAttribute('type')).toBe('button');
    expect(root().className).toBe('relative flex-shrink-0');
    expect(root().querySelector('.qt-avatar-image img')).not.toBeNull();
    expect(root().querySelector('.qt-avatar-name')).not.toBeNull();
    // The whole avatar is the button: the picture is not one of its own.
    expect(root().querySelector('button')).toBeNull();

    root().click();
    expect(host.clicks()).toBe(1);
    expect(host.zoomed()).toBeNull();
  });

  it('makes the picture alone a button when zoomable, and only when there is a picture', async () => {
    const { fixture, host, root, element } = start();
    host.zoomable.set(true);
    host.showName.set(true);
    await settle(fixture);
    // An initial is no button.
    expect(element.querySelector('button')).toBeNull();

    host.src.set('pictures/ottoline.webp');
    await settle(fixture);
    const button = element.querySelector<HTMLButtonElement>('button')!;
    expect(button.className).toBe('block cursor-zoom-in');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('aria-label')).toBe("View ottoline Vance's picture full size");
    expect(button.querySelector('.qt-avatar-image img')).not.toBeNull();
    // The name is beneath the button, not in it.
    expect(button.querySelector('.qt-avatar-name')).toBeNull();
    expect(root().tagName).toBe('DIV');

    button.click();
    expect(host.zoomed()).toBe('/pictures/ottoline.webp');
    expect(host.clicks()).toBe(0);
  });

  it('draws the initial, and no zoom button, while the subtree hides its images', async () => {
    const { fixture, host, frame, element } = start();
    host.src.set('/pictures/ottoline.webp');
    host.zoomable.set(true);
    await settle(fixture);
    expect(frame().querySelector('img')).not.toBeNull();

    imagesHidden.set(true);
    await settle(fixture);
    expect(frame().querySelector('img')).toBeNull();
    expect(frame().querySelector('span')!.textContent).toBe('O');
    expect(element.querySelector('button')).toBeNull();
  });

  it('keeps no tooltip on its host when the title is written as a plain attribute', async () => {
    vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/system/unlock': { state: 'resolved' } }).fetchImpl);
    const { fixture, element } = mount(Plain);
    await settle(fixture);
    const avatar = element.querySelector('qt-avatar')!;
    expect(avatar.hasAttribute('title')).toBe(false);
    expect(avatar.className).toBe('contents');
    expect(element.querySelector('.qt-avatar-title')!.textContent).toBe('Lamplighter');
    expect(element.querySelector('img')!.getAttribute('alt')).toBe('Barnaby Quist');
  });
});
