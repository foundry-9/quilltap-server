import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, pressKey, settle } from '../testing/dom';
import { WorkspaceDivider } from './workspace-divider';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WorkspaceDivider],
  template: `
    <div #grid data-testid="grid">
      @if (mounted()) {
        <qt-workspace-divider [container]="grid" [ratio]="ratio()" (ratioChange)="changes.push($event)" (reset)="resets.set(resets() + 1)" />
      }
    </div>
  `,
})
class Host {
  readonly mounted = signal(true);
  readonly ratio = signal(0.5);
  readonly changes: number[] = [];
  readonly resets = signal(0);
}

const divider = () => document.querySelector<HTMLElement>('qt-workspace-divider') as HTMLElement;
const grid = () => document.querySelector<HTMLElement>('[data-testid="grid"]') as HTMLElement;

/** jsdom's PointerEvent is patchy: a mouse event of the same name carries `clientX`. */
function pointer(type: string, target: EventTarget, clientX = 0): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
  target.dispatchEvent(event);
  return event;
}

/** jsdom measures nothing, so the grid's box is stood in for. */
function measureGrid(left: number, width: number): void {
  vi.spyOn(grid(), 'getBoundingClientRect').mockReturnValue({
    left,
    width,
    top: 0,
    bottom: 600,
    right: left + width,
    height: 600,
    x: left,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
}

describe('qt-workspace-divider', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;

  beforeEach(async () => {
    fixture = mount(Host).fixture;
    host = fixture.componentInstance;
    await settle(fixture);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    clearBody();
  });

  it('is a focusable vertical separator named for what it does', () => {
    expect(divider().getAttribute('role')).toBe('separator');
    expect(divider().getAttribute('aria-orientation')).toBe('vertical');
    expect(divider().getAttribute('aria-label')).toBe('Resize panes');
    expect(divider().getAttribute('tabindex')).toBe('0');
    expect(divider().classList.contains('qt-workspace-divider')).toBe(true);
    expect(divider().querySelector('.qt-workspace-divider-grip')).not.toBeNull();
  });

  it('reports the left pane’s share as a whole percentage between 0 and 100', async () => {
    expect(divider().getAttribute('aria-valuemin')).toBe('0');
    expect(divider().getAttribute('aria-valuemax')).toBe('100');
    expect(divider().getAttribute('aria-valuenow')).toBe('50');

    host.ratio.set(0.336);
    await settle(fixture);
    expect(divider().getAttribute('aria-valuenow')).toBe('34');
  });

  describe('dragging', () => {
    it('emits the pointer’s place across the grid as the ratio, for as long as the button is down', () => {
      measureGrid(100, 800);
      const press = pointer('pointerdown', divider(), 500);
      expect(press.defaultPrevented).toBe(true);
      expect(host.changes).toEqual([]);

      pointer('pointermove', window, 300);
      pointer('pointermove', window, 700);
      expect(host.changes).toEqual([0.25, 0.75]);

      pointer('pointerup', window);
      pointer('pointermove', window, 500);
      expect(host.changes).toEqual([0.25, 0.75]);
    });

    it('does not clamp: the reducer does', () => {
      measureGrid(100, 800);
      pointer('pointerdown', divider());
      pointer('pointermove', window, 20);
      pointer('pointermove', window, 1000);
      expect(host.changes).toEqual([-0.1, 1.125]);
    });

    it('says nothing while the grid has no width', () => {
      measureGrid(0, 0);
      pointer('pointerdown', divider());
      pointer('pointermove', window, 300);
      expect(host.changes).toEqual([]);
    });

    it('ignores pointer movement before a press', () => {
      measureGrid(0, 800);
      pointer('pointermove', window, 300);
      expect(host.changes).toEqual([]);
    });

    it('holds the resize cursor and stops text selection for the length of the drag', () => {
      measureGrid(0, 800);
      pointer('pointerdown', divider());
      expect(document.body.style.cursor).toBe('col-resize');
      expect(document.body.style.userSelect).toBe('none');

      pointer('pointerup', window);
      expect(document.body.style.cursor).toBe('');
      expect(document.body.style.userSelect).toBe('');
    });

    it('ends a drag still in flight when the divider goes', async () => {
      measureGrid(0, 800);
      pointer('pointerdown', divider());
      host.mounted.set(false);
      await settle(fixture);

      expect(document.body.style.cursor).toBe('');
      expect(document.body.style.userSelect).toBe('');
      pointer('pointermove', window, 300);
      expect(host.changes).toEqual([]);
    });
  });

  describe('keyboard', () => {
    it('nudges the split two points left or right with the arrows', async () => {
      const left = pressKey('ArrowLeft', divider());
      expect(left.defaultPrevented).toBe(true);
      expect(host.changes).toEqual([0.48]);

      host.ratio.set(0.3);
      await settle(fixture);
      const right = pressKey('ArrowRight', divider());
      expect(right.defaultPrevented).toBe(true);
      expect(host.changes[1]).toBeCloseTo(0.32);
    });

    it('asks for the even split on Home and on Enter', () => {
      expect(pressKey('Home', divider()).defaultPrevented).toBe(true);
      expect(pressKey('Enter', divider()).defaultPrevented).toBe(true);
      expect(host.resets()).toBe(2);
      expect(host.changes).toEqual([]);
    });

    it('leaves other keys alone', () => {
      for (const key of ['ArrowUp', 'ArrowDown', 'End', ' ', 'Tab']) {
        expect(pressKey(key, divider()).defaultPrevented).toBe(false);
      }
      expect(host.changes).toEqual([]);
      expect(host.resets()).toBe(0);
    });
  });

  it('asks for the even split on a double click', () => {
    divider().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(host.resets()).toBe(1);
    expect(host.changes).toEqual([]);
  });
});
