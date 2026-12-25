import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';

import type { TimestampConfig } from '@/lib/schemas/types';

import { clearBody, mount, settle } from '../../../testing/dom';
import { button, hasButton, type } from '../../settings/spec-harness';
import { choose, control } from '../card-spec-harness';
import { TimestampConfigCard } from './timestamp-config-card';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TimestampConfigCard],
  template: `<qt-timestamp-config-card [compact]="compact()" [disabled]="disabled()" [config]="config()" (changed)="heard($event)" />`,
})
class Host {
  readonly compact = signal(false);
  readonly disabled = signal(false);
  readonly config = signal<TimestampConfig | null>(null);
  readonly changes: TimestampConfig[] = [];
  protected heard(next: TimestampConfig): void {
    this.changes.push(next);
    this.config.set(next);
  }
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
const radios = () => [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
const last = () => fixture.componentInstance.changes.at(-1);

beforeEach(async () => {
  ({ fixture, element } = mount(Host));
  await settle(fixture);
});
afterEach(() => clearBody());

describe('the date-and-time card', () => {
  it('shows only the modes until one is chosen, and hands back a whole config', async () => {
    expect(radios().filter((one) => one.checked)).toHaveLength(1);
    expect(element.querySelector('select')).toBeNull();
    radios().at(-1)!.click();
    await settle(fixture);
    expect(last()).toMatchObject({ mode: expect.any(String), format: expect.any(String) });
    expect(control<HTMLSelectElement>('Timestamp Format')).toBeTruthy();
  });

  it('asks how many minutes only for "every so many"', async () => {
    fixture.componentInstance.config.set({ mode: 'EVERY_N_MINUTES', format: 'FRIENDLY', useFictionalTime: false, autoPrepend: true } as TimestampConfig);
    await settle(fixture);
    type(control('Interval (minutes)'), '45');
    await settle(fixture);
    expect(last()?.intervalMinutes).toBe(45);
  });

  it('asks for a pattern only for a format of one’s own', async () => {
    fixture.componentInstance.config.set({ mode: 'EVERY_MESSAGE', format: 'FRIENDLY', useFictionalTime: false, autoPrepend: true } as TimestampConfig);
    await settle(fixture);
    choose(control<HTMLSelectElement>('Timestamp Format'), 'CUSTOM');
    await settle(fixture);
    expect(control('Custom Format String')).toBeTruthy();
    button('Detect').click();
    await settle(fixture);
    expect(last()?.timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(hasButton('Clear')).toBe(true);
  });

  it('says nothing while disabled, and two on a page do not share their radios', async () => {
    fixture.componentInstance.disabled.set(true);
    await settle(fixture);
    expect(radios().every((one) => one.disabled)).toBe(true);
    const name = radios()[0]!.name;
    const second = TestBed.createComponent(Host);
    await settle(second);
    expect((second.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type="radio"]')!.name).not.toBe(name);
  });
});
