import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { $getRoot } from 'lexical';

import { RichEditor } from '../editor/rich-editor';
import '../editor/spec-harness';
import { clearBody, mount, settle } from '../testing/dom';
import { MarkdownField } from './markdown-field';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownField],
  template: `<qt-markdown-field ariaLabel="Notes" minHeight="8rem" [value]="value()" [disabled]="disabled()" (changed)="heard($event)" />`,
})
class Host {
  readonly value = signal('Some plain words');
  readonly disabled = signal(false);
  readonly changes: string[] = [];
  protected heard(markdown: string): void {
    this.changes.push(markdown);
    this.value.set(markdown);
  }
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
const editable = () => element.querySelector<HTMLElement>('[contenteditable]')!;

beforeEach(async () => {
  ({ fixture, element } = mount(Host));
  await settle(fixture);
});
afterEach(() => clearBody());

describe('MarkdownField', () => {
  it('draws the value as rich text in a frame named for what it holds', () => {
    const frame = element.querySelector('qt-markdown-field')!;
    expect(frame.getAttribute('role')).toBe('group');
    expect(frame.getAttribute('aria-label')).toBe('Notes');
    expect(editable().textContent).toBe('Some plain words');
    expect(fixture.componentInstance.changes).toEqual([]);
  });

  it('takes another value from outside, and says nothing of it', async () => {
    fixture.componentInstance.value.set('# Another');
    await settle(fixture);
    expect(editable().querySelector('h1')!.textContent).toBe('Another');
    expect(fixture.componentInstance.changes).toEqual([]);
  });

  it('answers an edit with the whole document as Markdown, and leaves the text be when it comes round again', async () => {
    // Written at the end of the text through Lexical, as a key would be: jsdom types nothing itself.
    const editor = (fixture.debugElement.query(By.directive(RichEditor)).componentInstance as RichEditor).editor()!;
    editor.update(() => $getRoot().selectEnd().insertText(' more'), { discrete: true });
    await vi.waitFor(() => expect(fixture.componentInstance.changes.at(-1)).toBe('Some plain words more'));
    await settle(fixture);
    expect(editable().querySelector('p')!.textContent).toBe('Some plain words more');
  });

  it('cannot be written in while it is disabled', async () => {
    fixture.componentInstance.disabled.set(true);
    await settle(fixture);
    expect(editable().getAttribute('contenteditable')).toBe('false');
  });
});
