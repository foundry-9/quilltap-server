import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, settle } from '../../../testing/dom';
import { type } from '../../settings/spec-harness';
import { choose } from '../card-spec-harness';
import { CONTROLLED } from './controlled';
import { PlainMarkdown } from './plain-markdown';
import { rewriteText } from './rewrite-text';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED, PlainMarkdown],
  template: `
    <input type="checkbox" [qtChecked]="on()" (qtCheckedChange)="heard.push($event)" />
    <input type="text" [qtValue]="text()" (qtValueChange)="heard.push($event)" />
    <select [qtValue]="choice()" (qtValueChange)="heard.push($event)">
      <option value="a">A</option>
      <option value="b">B</option>
    </select>
    <qt-plain-markdown [gfm]="gfm()" [content]="markdown()" />
    <span>{{ tick() }}</span>
  `,
})
class Host {
  readonly on = signal(false);
  readonly text = signal('kept');
  readonly choice = signal('b');
  readonly markdown = signal('');
  readonly gfm = signal(false);
  readonly tick = signal(0);
  readonly heard: unknown[] = [];
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
const box = () => element.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const field = () => element.querySelector<HTMLInputElement>('input[type="text"]')!;
const select = () => element.querySelector('select')!;
/** Any render at all. */
async function again(): Promise<void> {
  fixture.componentInstance.tick.update((tick) => tick + 1);
  await settle(fixture);
}

beforeEach(async () => {
  ({ fixture, element } = mount(Host));
  await settle(fixture);
});
afterEach(() => clearBody());

describe('a controlled field', () => {
  it('reports what was done to it, and goes on showing what it is given', async () => {
    box().click();
    type(field(), 'typed');
    choose(select(), 'a');
    expect(fixture.componentInstance.heard).toEqual([true, 'typed', 'a']);
    await again();
    expect([box().checked, field().value, select().value]).toEqual([false, 'kept', 'b']);
  });

  it('shows its first option for a value that is none of them', async () => {
    fixture.componentInstance.choice.set('gone');
    await settle(fixture);
    expect(select().value).toBe('a');
  });
});

describe('plain Markdown', () => {
  const shown = () => element.querySelector('qt-plain-markdown')!;
  const show = async (markdown: string, gfm = false) => {
    fixture.componentInstance.gfm.set(gfm);
    fixture.componentInstance.markdown.set(markdown);
    await settle(fixture);
  };

  it('draws Markdown, with tables only where they are asked for', async () => {
    await show('**bold**\n\n| a |\n|---|\n| 1 |');
    await vi.waitFor(() => expect(shown().querySelector('strong')?.textContent).toBe('bold'));
    expect(shown().querySelector('table')).toBeNull();
    await show('| a |\n|---|\n| 1 |', true);
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(shown().querySelector('table')).not.toBeNull();
    });
  });

  it('takes the address off a link it does not know, and shows raw HTML as words', async () => {
    await show('[in the house](qtap://scriptorium/x) [bad](javascript:alert) [out](https://example.com)\n\n<img src=x onerror=alert(1)>');
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(shown().querySelectorAll('a').length).toBeGreaterThan(1);
    });
    const hrefs = [...shown().querySelectorAll('a')].map((link) => link.getAttribute('href') || null);
    expect(hrefs).toEqual([null, null, 'https://example.com']);
    expect(shown().querySelector('img')).toBeNull();
    expect(shown().textContent).toContain('<img src=x');
  });
});

it('a rewrite leaves the caret where it was put', () => {
  const area = document.createElement('textarea');
  document.body.append(area);
  expect(rewriteText(area, 'the lamp', 4)).toBe('the lamp');
  expect([area.value, area.selectionStart]).toEqual(['the lamp', 4]);
});
