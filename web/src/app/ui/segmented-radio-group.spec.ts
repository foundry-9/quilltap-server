import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { segmentedButtonClass } from '@/lib/ui/segmented';

import { clearBody, mount, pressKey, settle } from '../testing/dom';
import { SegmentedRadioGroup, type SegmentedOption } from './segmented-radio-group';

type V = 'a' | 'b' | 'c';

const OPTIONS: SegmentedOption<V>[] = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta', title: 'The second' },
  { value: 'c', label: 'Gamma' },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SegmentedRadioGroup],
  template: `
    <qt-segmented-radio-group
      class="flex rounded overflow-hidden border qt-border-default"
      ariaLabel="Letters"
      [options]="options()"
      [value]="value()"
      [disabled]="disabled()"
      [optionClass]="optionClass"
      (selected)="record($event)"
    />
  `,
})
class Host {
  readonly options = signal<readonly SegmentedOption<V>[]>(OPTIONS);
  readonly value = signal<V | null>('b');
  readonly disabled = signal(false);
  readonly optionClass = segmentedButtonClass('sm');
  readonly selections = signal<V[]>([]);

  record(value: V): void {
    this.selections.update((selections) => [...selections, value]);
  }
}

async function renderGroup(set: (host: Host) => void = () => {}) {
  const mounted = mount(Host);
  set(mounted.fixture.componentInstance);
  await settle(mounted.fixture);
  const host = mounted.fixture.componentInstance;
  return {
    ...mounted,
    host,
    last: () => host.selections().at(-1),
    radios: [...mounted.element.querySelectorAll<HTMLButtonElement>('[role="radio"]')],
  };
}

describe('SegmentedRadioGroup', () => {
  afterEach(() => clearBody());

  it('is a named radio group whose chosen option is checked and the only tab stop', async () => {
    const { element, radios } = await renderGroup();
    const group = element.querySelector('[role="radiogroup"]')!;
    expect(group.getAttribute('aria-label')).toBe('Letters');
    expect(group.className).toBe('flex rounded overflow-hidden border qt-border-default');
    expect(radios.map((r) => r.textContent)).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(radios.map((r) => r.getAttribute('type'))).toEqual(['button', 'button', 'button']);
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    expect(radios[1].getAttribute('title')).toBe('The second');
    expect(radios[0].hasAttribute('title')).toBe(false);
    expect(radios[1].className).toContain('qt-button-primary');
    expect(radios[0].className).toContain('qt-button-ghost');
  });

  it('makes the first enabled option the tab stop when nothing (enabled) is chosen', async () => {
    const { radios } = await renderGroup((host) => {
      host.value.set(null);
      host.options.set([{ ...OPTIONS[0], disabled: true }, OPTIONS[1], OPTIONS[2]]);
    });
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);
  });

  it('chooses on click', async () => {
    const { last, radios } = await renderGroup();
    radios[2].click();
    expect(last()).toBe('c');
  });

  it('moves focus and chooses with the arrow keys, wrapping round', async () => {
    const { last, radios } = await renderGroup();
    const right = pressKey('ArrowRight', radios[1]);
    expect(last()).toBe('c');
    expect(document.activeElement).toBe(radios[2]);
    expect(right.defaultPrevented).toBe(true);
    pressKey('ArrowDown', radios[2]);
    expect(last()).toBe('a');
    pressKey('ArrowLeft', radios[0]);
    expect(last()).toBe('c');
    pressKey('ArrowUp', radios[1]);
    expect(last()).toBe('a');
  });

  it('goes to the ends with Home and End', async () => {
    const { last, radios } = await renderGroup();
    pressKey('End', radios[1]);
    expect(last()).toBe('c');
    pressKey('Home', radios[1]);
    expect(last()).toBe('a');
  });

  it('skips a disabled option and ignores other keys', async () => {
    const { host, last, radios } = await renderGroup((h) => h.options.set([OPTIONS[0], OPTIONS[1], { ...OPTIONS[2], disabled: true }]));
    pressKey('ArrowRight', radios[1]);
    expect(last()).toBe('a');
    host.selections.set([]);
    const other = pressKey('a', radios[1]);
    expect(host.selections()).toEqual([]);
    expect(other.defaultPrevented).toBe(false);
  });

  it('stays put when it is already at the end asked for', async () => {
    const { host, radios } = await renderGroup((h) => h.value.set('a'));
    pressKey('Home', radios[0]);
    expect(host.selections()).toEqual([]);
  });

  it('disables every option when the group is disabled', async () => {
    const { radios } = await renderGroup((host) => host.disabled.set(true));
    radios.forEach((r) => expect(r.disabled).toBe(true));
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, -1, -1]);
  });

  it('follows the value it is given', async () => {
    const { fixture, host, radios } = await renderGroup();
    host.value.set('c');
    await settle(fixture);
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, -1, 0]);
    expect([...radios[2].classList].sort()).toEqual(['px-3', 'py-1', 'qt-button', 'qt-button-primary', 'text-sm']);
    expect([...radios[1].classList].sort()).toEqual(['px-3', 'py-1', 'qt-button', 'qt-button-ghost', 'text-sm']);
  });

  it('draws the extra-small size', () => {
    expect(segmentedButtonClass('xs')('a', false)).toBe('px-2 py-1 text-xs qt-button qt-button-ghost');
    expect(segmentedButtonClass('xs')('a', true)).toBe('px-2 py-1 text-xs qt-button qt-button-primary');
  });
});
