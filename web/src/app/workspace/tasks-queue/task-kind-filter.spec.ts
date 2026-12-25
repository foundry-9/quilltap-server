import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../../testing/dom';
import { TaskKindFilter, kindFilterFrom, type KindFilter } from './task-kind-filter';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TaskKindFilter],
  template: `
    <qt-task-kind-filter [value]="value()" (changed)="changes.push($event)" />
    <qt-task-kind-filter [value]="'all'" />
  `,
})
class Host {
  readonly value = signal<KindFilter>('all');
  readonly changes: KindFilter[] = [];
}

describe('kindFilterFrom', () => {
  it('keeps a known kind and reads anything else as All', () => {
    expect(kindFilterFrom('memory')).toBe('memory');
    expect(kindFilterFrom('image')).toBe('image');
    expect(kindFilterFrom('all')).toBe('all');
    expect(kindFilterFrom('plumbing')).toBe('all');
    expect(kindFilterFrom('')).toBe('all');
    expect(kindFilterFrom(null)).toBe('all');
    expect(kindFilterFrom(undefined)).toBe('all');
  });
});

describe('qt-task-kind-filter', () => {
  afterEach(() => clearBody());

  const selects = (element: HTMLElement) => [...element.querySelectorAll<HTMLSelectElement>('select.qt-select')];

  it('offers All and the five kinds by their plain names, in the chips’ order', () => {
    const { element } = mount(Host);
    const options = [...selects(element)[0]!.options];
    expect(options.map((option) => option.textContent?.trim())).toEqual([
      'All',
      'Memory',
      'Indexing',
      'Summaries',
      'Content checks',
      'Images',
    ]);
    expect(options.map((option) => option.value)).toEqual(['all', 'memory', 'embedding', 'summary', 'danger', 'image']);
  });

  it('is named Kind of work by a label of its own', () => {
    const { element } = mount(Host);
    const [first, second] = selects(element);
    const label = element.querySelector<HTMLLabelElement>('label.qt-text-small')!;
    expect(label.textContent?.trim()).toBe('Kind of work');
    expect(label.htmlFor).toBe(first!.id);
    expect(first!.id).not.toBe('');
    expect(second!.id).not.toBe(first!.id);
  });

  it('shows the given value, and follows it', async () => {
    const { fixture, element } = mount(Host);
    const select = selects(element)[0]!;
    expect(select.value).toBe('all');
    fixture.componentInstance.value.set('summary');
    await settle(fixture);
    expect(select.value).toBe('summary');
  });

  it('reports a choice', () => {
    const { fixture, element } = mount(Host);
    const select = selects(element)[0]!;
    select.value = 'embedding';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    select.value = 'all';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(fixture.componentInstance.changes).toEqual(['embedding', 'all']);
  });
});
