/** One document and its editors. */

import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { $createParagraphNode, $createTextNode, $getRoot, type LexicalEditor } from 'lexical';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FocusRequest } from '@/lib/editor/lexical/plugins/document-focus';
import type { ActiveDocument } from '@/lib/ui/document-mode/document-mode';

import { CodeEditor } from '../../editor/code/code-editor';
import { RichEditor } from '../../editor/rich-editor';
import { clearBody, nextFrame, pressKey } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { DocumentPane, type DocumentEdit } from './document-pane';

const AWKWARD = `---
title: "The Brass Orchard"
character_read: false
tags: [pears, plums]
---
# Pears

+ one
   + two

| a | b |
|---|:-:|
| 1 | 2 |

<div align="center">raw</div>

\`\`\`mermaid
graph TD; A-->B
\`\`\`
`;

@Component({
  selector: 'qt-document-pane-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DocumentPane],
  template: `
    <qt-document-pane
      [document]="document()"
      [isDirty]="false"
      [isSaving]="false"
      [contentVersion]="version()"
      [baselineContent]="document().content"
      [scrollPositions]="places"
      [focusRequest]="focus()"
      [attentionTop]="eye()"
      (edited)="hear($event)"
      (blurred)="log.push('save')"
      (closeAsked)="log.push('close')"
      (deleteAsked)="log.push('delete')"
      (renameAsked)="log.push('rename ' + $event)"
      (focusResolved)="eye.set($event)"
      (focusProcessed)="focus.set(null)"
    />
  `,
})
class Host {
  readonly document = signal<ActiveDocument>({ id: 'd', filePath: 'a.md', scope: 'general', displayTitle: 'a.md', content: '' });
  readonly version = signal(1);
  readonly focus = signal<FocusRequest | null>(null);
  readonly eye = signal<number | null>(null);
  readonly places = new Map<string, number>();
  readonly log: string[] = [];
  readonly edits: DocumentEdit[] = [];
  hear(edit: DocumentEdit): void {
    this.edits.push(edit);
    this.log.push('edit');
    this.document.update((document) => ({ ...document, content: edit.content }));
  }
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

const confirm = vi.fn(async () => true);

async function draw(filePath: string, content: string) {
  vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/settings/chat': {} }).fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: DialogService, useValue: { confirm } }]);
  const fixture = TestBed.createComponent(Host);
  const host = fixture.componentInstance;
  host.document.update((document) => ({ ...document, filePath, displayTitle: filePath, content }));
  const element = fixture.nativeElement as HTMLElement;
  document.body.append(element);
  await fixture.whenStable();
  const button = (name: string) => element.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  return {
    fixture,
    host,
    element,
    button,
    press: async (name: string) => {
      button(name).click();
      await fixture.whenStable();
    },
    load: async (next: string) => {
      host.document.update((document) => ({ ...document, content: next }));
      host.version.update((version) => version + 1);
      await fixture.whenStable();
    },
    rich: () => fixture.debugElement.query(By.directive(RichEditor))?.componentInstance as RichEditor | undefined,
    editor: () => (fixture.debugElement.query(By.directive(RichEditor)).componentInstance as RichEditor).editor() as LexicalEditor,
    code: () => fixture.debugElement.query(By.directive(CodeEditor))?.componentInstance as CodeEditor | undefined,
    area: () => element.querySelector('textarea'),
  };
}

function append(editor: LexicalEditor, text: string): void {
  editor.update(() => void $getRoot().append($createParagraphNode().append($createTextNode(text))), { discrete: true });
}

function typeInto(area: HTMLTextAreaElement, text: string): void {
  area.value = text;
  area.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('which editor a file opens in', () => {
  it.each([
    ['a.md', 'Markdown', 'rich'],
    ['a.json', 'JSON', 'code'],
    ['a.css', 'CSS', 'code'],
    ['a.txt', 'Plain text', 'area'],
    ['a.mmd', null, 'area'],
  ] as const)('%s', async (path, label, surface) => {
    const pane = await draw(path, path === 'a.json' ? '{}' : 'words here');
    expect({ rich: !!pane.rich(), code: !!pane.code(), area: !!pane.area() }).toEqual({
      rich: surface === 'rich',
      code: surface === 'code',
      area: surface === 'area',
    });
    if (label) expect(pane.element.querySelector('.qt-doc-status-bar')!.textContent).toContain(label);
    expect(pane.element.querySelector('[role="region"][aria-label="Diagram drawing"]') !== null).toBe(path === 'a.mmd');
  });
});

describe('a Markdown document', () => {
  it('is not changed by being opened, shown as source or read, or by a blur', async () => {
    const pane = await draw('a.md', AWKWARD);
    pane.element.querySelector('.qt-doc-editor-with-gutter')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    for (const name of ['Edit markdown source', 'Switch to rich text editor', 'Read', 'Read']) await pane.press(name);
    expect(pane.host.edits).toEqual([]);
  });

  it('hands up the whole file, its frontmatter byte for byte', async () => {
    const pane = await draw('a.md', AWKWARD);
    append(pane.editor(), 'A last line.');
    await pane.fixture.whenStable();
    const { content, version } = pane.host.edits.at(-1)!;
    expect(version).toBe(1);
    expect(content.startsWith(AWKWARD.slice(0, AWKWARD.indexOf('# Pears')))).toBe(true);
    expect(content).toContain('A last line.');
  });

  it('puts text under a fence that ended the file on a line of its own', async () => {
    const pane = await draw('a.md', '---\ncharacter_read: false\n---');
    append(pane.editor(), 'Private.');
    await pane.fixture.whenStable();
    expect(pane.host.edits.at(-1)!.content).toBe('---\ncharacter_read: false\n---\n\nPrivate.');
  });

  it('writes a frontmatter block pasted into the editor once, and shows it as text until the editor is made anew', async () => {
    const pane = await draw('a.md', '');
    const lines = ['---', 'embed: false', '---', '', 'Hello'];
    const put = async (last: string) => {
      pane.editor().update(
        () => void $getRoot().clear().append(...[...lines.slice(0, -1), last].map((line) => $createParagraphNode().append($createTextNode(line)))),
        { discrete: true },
      );
      await pane.fixture.whenStable();
      return pane.host.edits.at(-1)!.content;
    };
    const first = await put('Hello');
    expect(first.match(/embed: false/g)).toHaveLength(1);
    const second = await put('Hello you');
    expect(second).toBe(first.replace('Hello', 'Hello you'));
    expect(pane.element.querySelector('.qt-frontmatter-table')).toBeNull();
    for (const name of ['Edit markdown source', 'Switch to rich text editor']) await pane.press(name);
    expect(pane.element.querySelector('.qt-frontmatter-table')).not.toBeNull();
    expect(pane.element.querySelector('[contenteditable]')!.textContent).not.toContain('embed');
    expect(pane.host.edits.at(-1)!.content).toBe(second);
  });

  it('gives the file its own bytes back when an edit is undone by hand', async () => {
    const pane = await draw('a.md', AWKWARD);
    append(pane.editor(), 'x');
    await pane.fixture.whenStable();
    pane.editor().update(() => $getRoot().getLastChild()?.remove(), { discrete: true });
    await pane.fixture.whenStable();
    expect(pane.host.edits.at(-1)!.content).toBe(AWKWARD);
  });

  it('gets a new editor for a text loaded from the store, and reports nothing for it', async () => {
    const pane = await draw('a.md', 'one');
    const before = pane.rich();
    pane.element.querySelector<HTMLElement>('[contenteditable]')!.focus();
    await pane.load('one, amended');
    expect(pane.rich()).not.toBe(before);
    expect(pane.element.querySelector('[contenteditable]')!.textContent).toBe('one, amended');
    expect(pane.element.contains(document.activeElement)).toBe(false);
    expect(pane.host.edits).toEqual([]);
    append(pane.editor(), 'two');
    await pane.fixture.whenStable();
    expect(pane.host.edits.at(-1)).toMatchObject({ content: 'one, amended\ntwo', version: 2 });
  });

  it('renamed to plain text, edited there and renamed back, shows and keeps the new text', async () => {
    const pane = await draw('a.md', 'Old text.\n');
    const rename = async (filePath: string) => {
      pane.host.document.update((document) => ({ ...document, filePath, displayTitle: filePath }));
      await pane.fixture.whenStable();
    };
    await rename('a.txt');
    typeInto(pane.area()!, 'Old text.\n\nA new paragraph.\n');
    await pane.fixture.whenStable();
    await rename('a.md');
    expect(pane.element.querySelector('[contenteditable]')!.textContent).toContain('A new paragraph.');
    append(pane.editor(), 'One more.');
    await pane.fixture.whenStable();
    expect(pane.host.edits.at(-1)!.content).toBe('Old text.\n\nA new paragraph.\n\nOne more.');
  });

  it('takes an edit of the source as typed, and shows it when the source is left', async () => {
    const pane = await draw('a.md', AWKWARD);
    await pane.press('Edit markdown source');
    expect(pane.area()!.value).toBe(AWKWARD);
    typeInto(pane.area()!, `${AWKWARD}\n+ three\n`);
    await pane.press('Switch to rich text editor');
    expect(pane.host.log).toEqual(['edit', 'save']);
    expect(pane.host.edits.at(-1)!.content).toBe(`${AWKWARD}\n+ three\n`);
    expect(pane.element.querySelector('[contenteditable]')!.textContent).toContain('three');
  });

  it.each([
    ['a.md', 'a Markdown file in its source view'],
    ['a.txt', 'any other text'],
    ['a.mmd', 'a diagram'],
  ])('keeps CRLF line endings when edited in a text area: %s, %s', async (path) => {
    const pane = await draw(path, 'one\r\ntwo\r\n');
    if (path === 'a.md') await pane.press('Edit markdown source');
    typeInto(pane.area()!, 'one\n\ntwo!\n');
    expect(pane.host.edits.at(-1)!.content).toBe('one\r\n\r\ntwo!\r\n');
  });

  it('shows its frontmatter above the text', async () => {
    const pane = await draw('a.md', AWKWARD);
    const cells = (tag: string) => [...pane.element.querySelectorAll(`.qt-frontmatter-table ${tag}`)].map((cell) => cell.textContent!.trim());
    expect(cells('th')).toEqual(['title', 'character_read', 'tags']);
    expect(cells('td').slice(0, 2)).toEqual(['The Brass Orchard', 'false']);
    expect([...pane.element.querySelectorAll('.qt-badge-tag')].map((chip) => chip.textContent)).toEqual(['pears', 'plums']);
  });

  it('is read in place, saving first; Read and Source are exclusive, and editing is off', async () => {
    const pane = await draw('a.md', '# Pears\n\nRipe.');
    await pane.press('Read');
    expect(pane.host.log).toEqual(['save']);
    const reading = () => pane.element.querySelector('[role="region"][aria-label="Document reading view"]');
    await vi.waitFor(() => expect(reading()!.querySelector('h1')?.textContent).toBe('Pears'));
    expect(pane.rich()).toBeUndefined();
    expect(pane.button('Heading 1, H1').disabled).toBe(true);
    expect(pane.button('Edit markdown source').disabled).toBe(false);

    pane.host.document.update((document) => ({ ...document, content: '# Plums' }));
    await vi.waitFor(() => expect(reading()!.querySelector('h1')!.textContent).toBe('Plums'));

    await pane.press('Edit markdown source');
    expect(reading()).toBeNull();
    expect(pane.area()!.value).toBe('# Plums');
    await pane.press('Read');
    expect(pane.area()).toBeNull();
    expect(reading()).not.toBeNull();
  });

  it("keeps a character's doc_focus until the editor is showing", async () => {
    // jsdom has no scrollTo.
    Element.prototype.scrollTo = vi.fn() as never;
    const pane = await draw('a.md', 'one\n\n# two');
    await pane.press('Read');
    pane.host.focus.set({ anchor: 'two' });
    await pane.fixture.whenStable();
    expect(pane.host.focus()).not.toBeNull();
    await pane.press('Read');
    await vi.waitFor(() => expect(pane.host.focus()).toBeNull());
    expect(pane.host.eye()).not.toBeNull();
  });
});

describe('a JSON or CSS file', () => {
  const TABBED = '{\r\n\t"a": 1\r\n}\r\n';

  it('hands up nothing until edited, then its bytes with the edit, before a blur saves and before closing', async () => {
    const pane = await draw('a.json', TABBED);
    const content = pane.element.querySelector<HTMLElement>('[contenteditable]')!;
    content.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(pane.host.log).toEqual(['save']);
    pane.code()!.insertAtCursor(' ');
    content.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(pane.host.log).toEqual(['save', 'edit', 'save']);
    expect(pane.host.edits[0]!.content).toBe(`${TABBED} `);
    pane.code()!.insertAtCursor(' ');
    await pane.press('Exit document mode');
    expect(pane.host.log.slice(3)).toEqual(['edit', 'close']);
  });

  it('takes a text from outside without handing it back', async () => {
    const pane = await draw('a.json', TABBED);
    const before = pane.code();
    await pane.load('{\n  "b": 2\n}\n');
    expect(pane.code()).toBe(before);
    expect(pane.element.querySelector('[contenteditable]')!.textContent).toContain('"b"');
    await nextFrame();
    expect(pane.host.edits).toEqual([]);
  });

  it('answers a doc_focus at once, without taking the focus', async () => {
    const pane = await draw('a.json', '{\n  "a": 1,\n  "b": 2\n}\n');
    const reveal = vi.spyOn(pane.code()!, 'revealLine');
    pane.host.focus.set({ anchor: '"b"', line: 1 });
    await pane.fixture.whenStable();
    expect(reveal).toHaveBeenCalledWith(3, { focus: false });
    expect(pane.host.focus()).toBeNull();
  });
});

describe('the header', () => {
  it('renames on Enter and on leaving the field, once; Escape and an unchanged name do nothing', async () => {
    const pane = await draw('a.txt', 'x');
    const rename = async (typed: string, leave: 'Enter' | 'Escape' | 'blur') => {
      pane.element.querySelector<HTMLElement>('.qt-doc-title')!.click();
      await pane.fixture.whenStable();
      const field = pane.element.querySelector<HTMLInputElement>('input[aria-label="Document title"]')!;
      field.value = typed;
      if (leave === 'blur') field.dispatchEvent(new FocusEvent('blur'));
      else pressKey(leave, field);
      await pane.fixture.whenStable();
      expect(pane.element.querySelector('input')).toBeNull();
    };
    await rename('b.txt', 'Enter');
    await rename(' c.txt ', 'blur');
    await rename('d.txt', 'Escape');
    await rename('a.txt', 'Enter');
    await rename('  ', 'Enter');
    expect(pane.host.log).toEqual(['rename b.txt', 'rename c.txt']);
  });

  it('deletes only after a yes, and says what goes', async () => {
    const pane = await draw('a.txt', 'x');
    confirm.mockResolvedValueOnce(false);
    await pane.press('Delete document');
    expect(pane.host.log).toEqual([]);
    await pane.press('Delete document');
    expect(pane.host.log).toEqual(['delete']);
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Delete "a.txt"? This removes the underlying file and cannot be undone.', tone: 'danger' }));
  });
});
