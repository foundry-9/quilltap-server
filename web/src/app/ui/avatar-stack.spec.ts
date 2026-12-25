import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { QueryClient } from '@tanstack/angular-query';

import { DataFeedback } from '../data/feedback';
import { clearBody, mount, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import type { AvatarStyle } from './avatar';
import { AvatarStack, type AvatarStackEntity, type AvatarStackSize } from './avatar-stack';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AvatarStack],
  template: `
    <qt-avatar-stack
      [entities]="entities()"
      [maxDisplay]="maxDisplay()"
      [size]="size()"
      [styleOverride]="styleOverride()"
      [stackClass]="stackClass()"
    />
  `,
})
class Host {
  readonly entities = signal<AvatarStackEntity[]>([]);
  readonly maxDisplay = signal(4);
  readonly size = signal<AvatarStackSize>('lg');
  readonly styleOverride = signal<AvatarStyle | undefined>(undefined);
  readonly stackClass = signal('');
}

const OTTOLINE: AvatarStackEntity = { id: 'c1', name: 'ottoline Vance', avatarUrl: '/pictures/ottoline.webp' };
const BARNABY: AvatarStackEntity = { id: 'c2', name: 'Barnaby Quist' };
const cast = (count: number): AvatarStackEntity[] =>
  Array.from({ length: count }, (_, index) => ({ id: `c${index}`, name: `${'pqrstu'[index]}ilot ${index}` }));

describe('qt-avatar-stack', () => {
  let queryClient: QueryClient;

  function start(globalStyle: AvatarStyle = 'CIRCULAR') {
    vi.stubGlobal(
      'fetch',
      routedFetch({
        'GET /api/v1/system/unlock': { state: 'resolved' },
        'GET /api/v1/settings/chat': { avatarDisplayStyle: globalStyle },
      }).fetchImpl,
    );
    const mounted = mount(Host);
    const root = () => mounted.element.querySelector<HTMLElement>('qt-avatar-stack > *')!;
    return { ...mounted, host: mounted.fixture.componentInstance, root };
  }

  beforeEach(() => {
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient, [{ provide: DataFeedback, useValue: { success: () => {}, error: () => {} } }]);
  });

  afterEach(() => {
    queryClient.clear();
    clearBody();
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty('--qt-avatar-radius');
  });

  it('draws a question mark for nobody', async () => {
    const { fixture, host, root } = start();
    host.stackClass.set('mr-2');
    await settle(fixture);

    expect(root().className).toBe('qt-bg-muted flex items-center justify-center flex-shrink-0 rounded-full mr-2');
    expect(root().style.width).toBe('80px');
    expect(root().style.height).toBe('80px');
    expect(root().style.aspectRatio).toBe('');
    const mark = root().querySelector('span')!;
    expect(mark.textContent).toBe('?');
    expect(mark.className).toBe('font-bold qt-text-secondary text-2xl');
  });

  it('draws one entity as a single avatar: the picture, else the initial', async () => {
    const { fixture, host, root } = start();
    host.entities.set([OTTOLINE]);
    host.size.set('md');
    await settle(fixture);

    expect(root().className).toBe('overflow-hidden qt-bg-muted flex items-center justify-center flex-shrink-0 rounded-full');
    expect(root().style.width).toBe('64px');
    expect(root().style.height).toBe('64px');
    const img = root().querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/pictures/ottoline.webp');
    expect(img.getAttribute('alt')).toBe('ottoline Vance');
    expect(img.className).toBe('w-full h-full object-cover');

    host.entities.set([BARNABY]);
    await settle(fixture);
    expect(root().querySelector('img')).toBeNull();
    expect(root().querySelector('span')!.textContent).toBe('B');
    expect(root().querySelector('span')!.className).toBe('font-bold qt-text-secondary text-lg');
  });

  it('keeps 4:5 for a single rectangular avatar', async () => {
    const { fixture, host, root } = start();
    host.entities.set([BARNABY]);
    host.styleOverride.set('RECTANGULAR');
    host.size.set('sm');
    await settle(fixture);

    expect(root().classList.contains('rounded-full')).toBe(false);
    expect(root().style.width).toBe('48px');
    expect(root().style.height).toBe('60px');
    expect(root().style.aspectRatio.replace(/\s/g, '')).toBe('4/5');
  });

  it('overlaps several, the first on top', async () => {
    const { fixture, host, root } = start();
    host.entities.set([OTTOLINE, BARNABY, { id: 'c3', name: 'cressida Thorne', defaultImage: { filepath: 'files/c.webp' } }]);
    host.stackClass.set('mr-2');
    await settle(fixture);

    expect(root().className).toBe('flex items-stretch h-full mr-2');
    // lg circular: 80 square, each after the first pulled 12 to the left.
    expect(root().style.marginRight).toBe('24px');
    const frames = [...root().children] as HTMLElement[];
    expect(frames).toHaveLength(3);
    expect(frames[0]!.className).toBe(
      'overflow-hidden qt-bg-muted flex items-center justify-center flex-shrink-0 border-2 qt-border-card rounded-full',
    );
    expect(frames.map((frame) => frame.style.width)).toEqual(['80px', '80px', '80px']);
    expect(frames.map((frame) => frame.style.height)).toEqual(['80px', '80px', '80px']);
    expect(frames.map((frame) => frame.style.zIndex)).toEqual(['3', '2', '1']);
    expect(frames.map((frame) => frame.style.marginLeft)).toEqual(['0px', '-12px', '-12px']);
    expect(frames[0]!.style.borderRadius).toBe('');
    expect(frames[0]!.querySelector('img')!.getAttribute('alt')).toBe('ottoline Vance');
    expect(frames[1]!.querySelector('span')!.textContent).toBe('B');
    expect(frames[1]!.querySelector('span')!.className).toBe('font-bold qt-text-secondary text-base');
    expect(frames[2]!.querySelector('img')!.getAttribute('src')).toBe('/files/c.webp');
  });

  it('shows at most maxDisplay and says nothing of the rest', async () => {
    const { fixture, host, root } = start();
    host.entities.set(cast(6));
    await settle(fixture);
    expect(root().children).toHaveLength(4);
    expect(root().style.marginRight).toBe('36px');
    expect(root().textContent!.replace(/\s/g, '')).toBe('PQRS');

    host.maxDisplay.set(2);
    await settle(fixture);
    expect(root().children).toHaveLength(2);
    expect(root().style.marginRight).toBe('12px');
  });

  it('follows the global style: a rectangular stack is narrower and squarer of corner', async () => {
    const { fixture, host, root } = start('RECTANGULAR');
    host.entities.set(cast(2));
    host.size.set('md');
    await vi.waitFor(async () => {
      await settle(fixture);
      expect((root().children[0] as HTMLElement).style.borderRadius).toBe('var(--radius-sm)');
    });

    const frames = [...root().children] as HTMLElement[];
    expect(frames[0]!.classList.contains('rounded-full')).toBe(false);
    // md rectangular: 80 tall, 64 wide (4:5), overlap a quarter of the width.
    expect(frames[0]!.style.height).toBe('80px');
    expect(frames[0]!.style.width).toBe('64px');
    expect(frames[1]!.style.marginLeft).toBe('-16px');
    expect(root().style.marginRight).toBe('16px');
  });
});
