import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { $createParagraphNode, $createTextNode, $getRoot, type LexicalEditor } from 'lexical';

import { clearBody } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { FormattingToolbar } from './formatting-toolbar';
import { MarkdownField } from './markdown-field';
import { By } from '@angular/platform-browser';

/** Markdown the editor would write another way: starred bullets, a loose table, a rule of stars, raw HTML, a diagram. */
const AWKWARD = `# The Brass Orchard

+ pears
+ plums
   + damsons, tart

|Tree|Fruit|
|:-|-:|
|Pear|12|

***

<details><summary>Hidden</summary>under the leaf</details>

\`\`\`mermaid
graph TD; A-->B
\`\`\`

1) wind the key
2) count to ten
`;

@Component({
  selector: 'qt-markdown-field-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownField],
  template: `<qt-markdown-field ariaLabel="Notes" minHeight="8rem" placeholder="Say something" [value]="value()" [disabled]="disabled()" (changed)="hear($event)" />`,
})
class Host {
  readonly value = signal('');
  readonly disabled = signal(false);
  readonly heard: string[] = [];
  hear(markdown: string): void {
    this.heard.push(markdown);
    this.value.set(markdown);
  }
}

async function draw(value: string) {
  vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/settings/chat': {} }).fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  const fixture = TestBed.createComponent(Host);
  fixture.componentInstance.value.set(value);
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element);
  await fixture.whenStable();
  const editor = (): LexicalEditor => (fixture.debugElement.query(By.directive(FormattingToolbar)).componentInstance as FormattingToolbar).editor()!;
  const button = (name: string) => element.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  const press = async (name: string) => {
    button(name).click();
    await fixture.whenStable();
  };
  const append = async (text: string) => {
    editor().update(() => void $getRoot().append($createParagraphNode().append($createTextNode(text))), { discrete: true });
    await fixture.whenStable();
  };
  const removeLast = async () => {
    editor().update(() => $getRoot().getLastChild()?.remove(), { discrete: true });
    await fixture.whenStable();
  };
  const source = () => element.querySelector('textarea');
  return { fixture, host: fixture.componentInstance, element, editor, button, press, append, removeLast, source };
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('MarkdownField', () => {
  it('is a named group round a named editor under its toolbar', async () => {
    const { element, button } = await draw('Hello');
    const frame = element.querySelector('qt-markdown-field')!;
    expect(frame.getAttribute('role')).toBe('group');
    expect(frame.getAttribute('aria-label')).toBe('Notes');
    expect(element.querySelector('[role="textbox"]')!.getAttribute('aria-label')).toBe('Notes');
    expect(element.querySelector('.qt-doc-toolbar-sticky .qt-formatting-toolbar')).not.toBeNull();
    expect(button('Heading 1 (H1)').textContent).toBe('H1');
  });

  it('emits nothing for a document that is only opened, and shows its own bytes in the source view', async () => {
    const { host, press, source } = await draw(AWKWARD);
    await press('Edit markdown source');
    expect(source()!.value).toBe(AWKWARD);
    await press('Switch to rich text editor');
    expect(host.heard).toEqual([]);
    expect(host.value()).toBe(AWKWARD);
  });

  it('gives back the text as it was when an edit is undone by hand', async () => {
    const { host, append, removeLast } = await draw(AWKWARD);
    await append('An extra line');
    expect(host.heard.at(-1)).toContain('An extra line');
    await removeLast();
    expect(host.heard.at(-1)).toBe(AWKWARD);
  });

  it('carries an edit made in the source view back to the rich editor exactly', async () => {
    const { host, press, source, element } = await draw(AWKWARD);
    await press('Edit markdown source');
    const area = source()!;
    expect(area.getAttribute('aria-label')).toBe('Notes (markdown source)');
    area.value = AWKWARD.replace('pears', 'quinces');
    area.dispatchEvent(new Event('input'));
    await press('Switch to rich text editor');
    expect(host.heard).toEqual([AWKWARD.replace('pears', 'quinces')]);
    expect(element.querySelector('[role="textbox"]')!.textContent).toContain('quinces');
  });

  it('takes a value from outside, and does not report it', async () => {
    const { fixture, host, element, append } = await draw('First');
    await append('more');
    const before = host.heard.length;
    host.value.set('Second');
    await fixture.whenStable();
    expect(element.querySelector('[role="textbox"]')!.textContent).toBe('Second');
    expect(host.heard).toHaveLength(before);
  });

  it('empties to an empty text, not a line', async () => {
    const { host, removeLast, element } = await draw('Only this');
    await removeLast();
    expect(host.heard.at(-1)).toBe('');
    expect(element.textContent).toContain('Say something');
  });

  it('is disabled with its toolbar', async () => {
    const { fixture, host, element, button } = await draw('Hello');
    host.disabled.set(true);
    await fixture.whenStable();
    expect(button('Bold').disabled).toBe(true);
    expect(element.querySelector('[role="textbox"]')!.getAttribute('contenteditable')).toBe('false');
  });

  it('formats the source view\'s selection from the toolbar', async () => {
    const { host, press, source } = await draw('one two\nthree');
    await press('Edit markdown source');
    source()!.setSelectionRange(4, 7);
    await press('Bold');
    expect(host.value()).toBe('one **two**\nthree');
    source()!.setSelectionRange(0, 0);
    await press('Heading 2 (H2)');
    expect(host.value()).toBe('## one **two**\nthree');
    source()!.setSelectionRange(host.value().length, host.value().length);
    await press('Code block');
    expect(host.value()).toBe('## one **two**\nthree\n```\n\n```');
  });

  it('formats the rich editor from the toolbar', async () => {
    const { host, press, button } = await draw('a line');
    await press('Heading 3 (H3)');
    expect(host.heard.at(-1)).toBe('### a line');
    await press('Code block');
    expect(host.heard.at(-1)).toContain('```');
    expect(button('Code block').getAttribute('aria-pressed')).toBe('true');
  });
});
