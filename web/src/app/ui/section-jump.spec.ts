import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { SectionJump, type SectionJumpOption } from './section-jump';

const OPTIONS: SectionJumpOption[] = [
  { id: 'colors', label: 'Colours', note: '2 set by this theme' },
  { id: 'fonts', label: 'Fonts' },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SectionJump],
  template: `
    <qt-section-jump label="Go to a section" [options]="options()" [emptyText]="emptyText()" [rootClass]="rootClass()" (jumped)="record($event)" />
    <qt-section-jump label="Go to another" [options]="options()" />
  `,
})
class Host {
  readonly options = signal<readonly SectionJumpOption[]>(OPTIONS);
  readonly emptyText = signal<string | undefined>(undefined);
  readonly rootClass = signal('');
  readonly jumps = signal<string[]>([]);

  record(id: string): void {
    this.jumps.update((jumps) => [...jumps, id]);
  }
}

/** The select a visible label names, found the way a screen reader does: by the label's `for`. */
function selectLabelled(text: string, root: HTMLElement): HTMLSelectElement {
  const label = byText(text, root) as HTMLLabelElement;
  expect(label.tagName).toBe('LABEL');
  return root.querySelector<HTMLSelectElement>(`select[id="${label.htmlFor}"]`)!;
}

function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('SectionJump', () => {
  afterEach(() => clearBody());

  it('names the select by its visible label and lists every option', () => {
    const { element } = mount(Host);
    const select = selectLabelled('Go to a section', element);
    expect([...select.options].map((o) => o.text)).toEqual(['Choose…', 'Colours (2 set by this theme)', 'Fonts']);
    expect(select.value).toBe('');
    expect(select.options[0].disabled).toBe(true);
    expect(select.className).toBe('qt-select qt-select-sm min-w-0 flex-1');
  });

  it('jumps to the chosen section and returns to its prompt', async () => {
    const { fixture, element } = mount(Host);
    const select = selectLabelled('Go to a section', element);
    choose(select, 'fonts');
    expect(fixture.componentInstance.jumps()).toEqual(['fonts']);
    expect(select.value).toBe('');

    // Back at the prompt, the same section can be chosen again.
    await settle(fixture);
    choose(select, 'fonts');
    expect(fixture.componentInstance.jumps()).toEqual(['fonts', 'fonts']);
    expect(select.value).toBe('');
  });

  it('says so when there is nothing to choose', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.options.set([]);
    fixture.componentInstance.emptyText.set('No section answers.');
    await settle(fixture);
    const first = element.querySelector('qt-section-jump')!;
    expect(first.querySelector('select')).toBeNull();
    const line = byText('No section answers.', first);
    expect(line.tagName).toBe('P');
    expect(line.className).toBe('qt-text-xs qt-text-muted');
  });

  it('draws nothing when there is nothing to choose and nothing to say', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.options.set([]);
    await settle(fixture);
    expect(element.querySelectorAll('qt-section-jump')[1].childElementCount).toBe(0);
  });

  it('gives each control an id of its own', () => {
    const { element } = mount(Host);
    const first = selectLabelled('Go to a section', element);
    const second = selectLabelled('Go to another', element);
    expect(first.id).not.toBe('');
    expect(first.id).not.toBe(second.id);
  });

  it('lays the label and select out in a row, with the extra classes', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.rootClass.set('mb-3');
    await settle(fixture);
    const row = element.querySelector('qt-section-jump > div')!;
    expect([...row.classList].sort()).toEqual(['flex', 'gap-2', 'items-center', 'mb-3']);
    expect(row.querySelector('label')!.className).toBe('qt-text-small whitespace-nowrap');
  });
});
