/** Document Mode's main states under axe (5.0 port, lane L8). */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { addressOf, button, diagram, editor, makeChat, makeStore, openFile, openPicker, source, writeFile, type Store } from './documents';

const KNOWN: readonly KnownFinding[] = [
  {
    rule: 'label-content-name-mismatch',
    target: /qt-formatting-button-(h[1-6]|ol)/,
    state: /^(a document (in the rich editor|as source|in the reading view|being renamed)|the diagram lightbox|a chat with a document beside it)$/,
    ui: 'both',
    reason: 'The toolbar: a button reading "H1" is named "Heading 1 (H1)", in both UIs (`markdownButtonName`, `lib/editor/formatting-toolbar.ts`).',
  },
  {
    rule: 'scrollable-region-focusable',
    target: /qt-doc-editor-with-gutter/,
    state: /^a document (in the rich editor|being renamed)$/,
    ui: 'both',
    reason: 'The pane that scrolls holds the editor, which takes the keyboard; axe does not count an editable region as focusable content.',
  },
  {
    rule: 'label-content-name-mismatch',
    target: /qt-diagram-canvas/,
    state: /^(a diagram file|a document in the reading view|the diagram lightbox)$/,
    ui: 'both',
    reason: 'A drawing is named "Diagram — open to zoom and copy", and the words drawn inside it are not in the name, in both UIs.',
  },
  {
    rule: 'svg-img-alt',
    target: /qt-mermaid/,
    state: 'a diagram file',
    ui: 'both',
    reason: 'Mermaid gives its drawing role="img" and no name, inside a button that has one, in both UIs.',
  },
  {
    rule: 'label-content-name-mismatch',
    target: /qt-chat-sidebar-collapsed-avatar|button\[title="(Percival Dunmore|Hester Quill) \(#2\)"\]/,
    state: 'a chat with a document beside it',
    ui: 'react',
    reason: 'A character in the folded sidebar shows an initial and a turn number, which its accessible name does not begin with. L4 owns the sidebar.',
  },
];

let store: Store;
test.beforeEach(async ({ instance }) => {
  store ??= await makeStore(instance, 'The Potting Shed');
});

test('a Markdown document: written, as source, read, and being renamed', async ({ page, ui, instance }) => {
  await writeFile(instance, store, 'notes.md', '---\ntitle: Notes\ntags: [pears, plums]\n---\n# Notes\n\nA line.\n\n```dot\ndigraph { Root -> Branch }\n```\n');
  await openFile(page, store, 'notes.md', 'A line.');
  await expect(page.getByText('Document Info')).toBeVisible();
  await audit(page, ui, 'a document in the rich editor', KNOWN);

  await button(page, 'Edit markdown source').click();
  await expect(source(page)).toBeVisible();
  await audit(page, ui, 'a document as source', KNOWN);

  await button(page, 'Read').click();
  await expect(diagram(page)).toContainText('Branch');
  await audit(page, ui, 'a document in the reading view', KNOWN);

  await diagram(page).click();
  const lightbox = page.getByRole('dialog', { name: 'Diagram, enlarged' });
  await expect(lightbox).toBeVisible();
  await audit(page, ui, 'the diagram lightbox', KNOWN);
  await page.keyboard.press('Escape');

  await button(page, 'Read').click();
  await expect(editor(page)).toBeVisible();
  await button(page, 'notes.md').click();
  await expect(page.getByRole('textbox', { name: 'Document title' })).toBeFocused();
  await audit(page, ui, 'a document being renamed', KNOWN);
});

test('the other editors', async ({ page, ui, instance }) => {
  await writeFile(instance, store, 'flow.mmd', 'graph TD\n  Seed --> Pear\n');
  await page.goto(addressOf(store, 'flow.mmd'));
  await expect(diagram(page)).toContainText('Pear');
  await audit(page, ui, 'a diagram file', KNOWN);

  await writeFile(instance, store, 'bad.dot', 'digraph { -> }');
  await page.goto(addressOf(store, 'bad.dot'));
  await expect(page.getByText('The draughtsman’s pen has blotted')).toBeVisible();
  await audit(page, ui, 'a diagram that cannot be drawn', KNOWN);

  await writeFile(instance, store, 'orchard.json', '{ "trees": 3 }');
  await page.goto(addressOf(store, 'orchard.json'));
  await expect(page.getByRole('textbox', { name: 'Document content' })).toContainText('trees');
  await audit(page, ui, 'a JSON file', KNOWN);

  await writeFile(instance, store, 'list.txt', 'one\ntwo');
  await page.goto(addressOf(store, 'list.txt'));
  await expect(page.getByRole('textbox', { name: 'Document content' })).toHaveValue('one\ntwo');
  await audit(page, ui, 'a plain file', KNOWN);
});

test('a document changed elsewhere', async ({ page, ui, instance }) => {
  await writeFile(instance, store, 'list.txt', 'one');
  await page.goto(addressOf(store, 'list.txt'));
  const text = page.getByRole('textbox', { name: 'Document content' });
  await expect(text).toHaveValue('one');
  await writeFile(instance, store, 'list.txt', 'theirs');
  await text.fill('mine');
  await button(page, 'Copy URL').focus();
  await expect(page.getByText('Another hand has been at this document.')).toBeVisible();
  await audit(page, ui, 'a document changed elsewhere', KNOWN);
});

test('a document that cannot be opened, and the picker', async ({ page, ui }) => {
  await page.goto(addressOf(store, 'nowhere.md'));
  await expect(page.getByText('This document could not be opened.')).toBeVisible();
  await audit(page, ui, 'a document that could not be opened', KNOWN);

  await openPicker(page);
  const picker = page.getByRole('dialog', { name: 'Open Document' });
  await expect(picker.getByRole('button', { name: store.name, exact: true })).toBeVisible();
  await audit(page, ui, 'the document picker', KNOWN);
  await picker.getByRole('button', { name: store.name, exact: true }).click();
  await expect(page.getByRole('button', { name: 'New document here' })).toBeVisible();
  await audit(page, ui, 'the picker in a store', KNOWN);
});

test('a document beside a chat, with the toolbar over the composer', async ({ page, ui, instance }) => {
  await writeFile(instance, store, 'ledger.md', 'As it was.');
  const id = await makeChat(instance);
  const beside = { filePath: 'ledger.md', scope: 'document_store', mountPoint: store.id, mode: 'split' };
  await instance.api(`/api/v1/chats/${id}?action=open-document`, { method: 'POST', body: beside });
  await instance.api(`/api/v1/chats/${id}`, { method: 'PUT', body: { chat: { documentEditingMode: true } } });
  await page.goto(`/salon/${id}`);
  await expect(page.getByText(/^Hester Quill's turn/)).toBeVisible();
  await expect(editor(page)).toHaveText('As it was.');
  await expect(button(page, 'Edit markdown source')).toHaveCount(2);
  await audit(page, ui, 'a chat with a document beside it', KNOWN);
});
