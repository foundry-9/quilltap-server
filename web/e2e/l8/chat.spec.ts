/**
 * Documents open beside a chat (5.0 port, lane L8), and what else of lane L8's
 * the Salon draws: the composer's toolbar, the file-conflict dialog, a
 * character's diagrams.
 */

import type { Page } from '@playwright/test';

import { expect, test, type Instance } from '../support/harness';
import { button, diagram, editor, leaveEditor, makeChat, makeStore, readFile, takeABreath, typeAtEnd, writeFile, type Store } from './documents';

let store: Store;
let made = 0;
test.beforeEach(async ({ instance }) => {
  store = await makeStore(instance, `The Reading Room ${(made += 1)}`);
});

/**
 * A chat of two, with `files` open beside it, whose opening turn is over: the
 * page runs none when it opens. At a turn's end the open documents are read
 * again, so a file written meanwhile would be shown, and be no change at all.
 */
async function chatWith(instance: Instance, files: Record<string, string>): Promise<{ id: string; documents: string[] }> {
  const id = await makeChat(instance);
  await instance.api(`/api/v1/chats/${id}/messages`, { method: 'POST', body: { continueMode: true, opening: true } });
  const documents: string[] = [];
  for (const [filePath, content] of Object.entries(files)) {
    await writeFile(instance, store, filePath, content);
    const opened = await instance.api<{ document: { id: string } }>(`/api/v1/chats/${id}?action=open-document`, {
      method: 'POST',
      body: { filePath, scope: 'document_store', mountPoint: store.id, mode: 'split' },
    });
    documents.push(opened.json!.document.id);
  }
  return { id, documents };
}

const composer = (page: Page) => page.getByRole('textbox', { name: /message/i }).first();
const shown = (page: Page) => editor(page).and(page.locator(':visible'));

/** Open the chat, and wait for the document. */
async function openChat(page: Page, id: string): Promise<void> {
  await page.goto(`/salon/${id}`);
  await expect(button(page, 'Skip')).toBeVisible();
  await expect(shown(page)).toHaveText('As it was.');
}

/** Say something to the chat, and wait for the answer: the end of a character's turn. */
async function turn(page: Page, says: string): Promise<void> {
  await composer(page).click();
  await page.keyboard.type(says);
  await page.keyboard.press('Enter');
}

test("a character's edit is shown when its turn ends, and is what a later save starts from", async ({ page, instance, provider }) => {
  const { id } = await chatWith(instance, { 'ledger.md': 'As it was.' });
  await openChat(page, id);

  await writeFile(instance, store, 'ledger.md', 'A character wrote this.');
  provider.reply = 'I have amended the ledger.';
  await turn(page, 'Amend it, please.');
  await expect(page.getByText('I have amended the ledger.').first()).toBeVisible();
  await expect(shown(page)).toHaveText('A character wrote this.');

  await expect(page.getByText(/^Hester Quill's turn/)).toBeVisible();
  await typeAtEnd(page, ' And I this.');
  await leaveEditor(page);
  await expect.poll(() => readFile(instance, store, 'ledger.md')).toBe('A character wrote this. And I this.');
  // The Librarian says so in the chat.
  await expect(page.getByText('And I this.').first()).toBeVisible();
});

test('closing the tab saves what is unsaved and closes the document in the chat', async ({ page, instance }) => {
  const { id } = await chatWith(instance, { 'ledger.md': 'As it was.' });
  await openChat(page, id);
  await typeAtEnd(page, ' And more.');
  await takeABreath(page);
  await button(page, 'Exit document mode').click();
  await expect(page.getByRole('tab', { name: /ledger/ })).toHaveCount(0);
  expect(await readFile(instance, store, 'ledger.md')).toBe('As it was. And more.');
  await expect
    .poll(async () => (await instance.api<{ documents: unknown[] }>(`/api/v1/chats/${id}?action=open-documents`, { method: 'POST' })).json?.documents)
    .toEqual([]);
});

test('a version yet to be chosen holds the document and its chat open', async ({ page, instance }) => {
  const { id } = await chatWith(instance, { 'ledger.md': 'As it was.' });
  await openChat(page, id);
  await writeFile(instance, store, 'ledger.md', 'A character wrote this.');
  await typeAtEnd(page, ' And I this.');
  await takeABreath(page);
  // The first save is the one the closing asks for: it finds the change, and holds the chat.
  await page.getByRole('tab', { name: /Among the Shelves/ }).focus();
  await page.keyboard.press('Delete');
  await expect(page.getByText('Another hand has been at this document.')).toBeVisible();
  await expect(page.getByText(/^This document was altered elsewhere, so it stays open/).first()).toBeVisible();
  await expect(page.getByRole('tab', { name: /Among the Shelves/ })).toBeVisible();
  expect(await readFile(instance, store, 'ledger.md')).toBe('A character wrote this.');

  await button(page, 'Keep both').click();
  await expect(shown(page)).toHaveText('A character wrote this.');
  expect(await readFile(instance, store, 'ledger (my copy).md')).toBe('As it was. And I this.');
  await page.getByRole('tab', { name: /Among the Shelves/ }).focus();
  await page.keyboard.press('Delete');
  await expect(page.getByRole('tab', { name: /Among the Shelves/ })).toHaveCount(0);
});

test('the picker opens a document beside the chat, and the same keys close it', async ({ page, instance }) => {
  const id = await makeChat(instance);
  await writeFile(instance, store, 'ledger.md', 'As it was.');
  await page.goto(`/salon/${id}`);
  await expect(page.getByText(/^Hester Quill's turn/)).toBeVisible();
  await button(page, 'Open document').click();
  await page.getByRole('dialog', { name: 'Open Document' }).getByRole('checkbox', { name: /Look everywhere/ }).check();
  await page.getByRole('dialog', { name: 'Open Document' }).getByRole('button', { name: store.name, exact: true }).click();
  await page.getByRole('dialog', { name: 'Select File' }).getByRole('button', { name: 'ledger.md', exact: true }).click();
  await expect(shown(page)).toHaveText('As it was.');
  // Beside the chat, which can still be read and written in, and the Librarian has said so there.
  await expect(composer(page)).toBeVisible();
  await expect(page.getByText(/ledger\.md/).filter({ visible: true }).first()).toBeVisible();
  // The chat is narrow now, so the button is in its Tools sheet.
  await button(page, 'Tools').click();
  await expect(button(page, 'Open another document')).toBeVisible();
  await page.getByRole('dialog', { name: 'Tools' }).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Tools' })).toHaveCount(0);

  await composer(page).click();
  await page.keyboard.press('ControlOrMeta+Shift+KeyD');
  await expect(page.getByRole('tab', { name: /ledger/ })).toHaveCount(0);
  await expect(button(page, 'Open document')).toBeVisible();
});

test("a document a character's line links to opens in the chat", async ({ page, instance, provider }) => {
  await writeFile(instance, store, 'ledger.md', 'As it was.');
  provider.reply = `It is all in [the ledger](qtap://${encodeURIComponent(store.name)}/ledger.md).`;
  const id = await makeChat(instance);
  await page.goto(`/salon/${id}`);
  await page.getByRole('link', { name: 'the ledger' }).first().click();
  // In a tab of its own, one only, and it is the chat's: a character may read what is written there.
  await expect(shown(page)).toHaveText('As it was.');
  await expect(page.getByRole('tab', { name: /ledger/ })).toHaveCount(1);
  // Opposite the chat, whose own button says at once that a document is open (#853).
  await button(page, 'Tools').click();
  await expect(button(page, 'Open another document')).toBeVisible();
  await page.getByRole('dialog', { name: 'Tools' }).getByRole('button', { name: 'Close', exact: true }).click();
  await typeAtEnd(page, ' And more.');
  await leaveEditor(page);
  await expect.poll(() => readFile(instance, store, 'ledger.md')).toBe('As it was. And more.');
  const { json } = await instance.api<{ documents: { filePath: string }[] }>(`/api/v1/chats/${id}?action=open-documents`, { method: 'POST' });
  expect(json!.documents.map((document) => document.filePath)).toEqual(['ledger.md']);
});

test("a character's diagram is drawn in its own hand", async ({ page, instance, provider }) => {
  provider.reply = 'Like so:\n\n```dot\ndigraph { Root -> Branch }\n```\n\nand no other way.';
  await page.goto(`/salon/${await makeChat(instance)}`);
  const drawn = diagram(page).first();
  await expect(drawn).toContainText('Branch');
  // The author's hand, sketched unless the character says otherwise; and no code block's frame is left around it.
  await expect(page.locator('.qt-diagram').first()).toHaveAttribute('data-diagram-style', 'handDrawn');
  await expect(button(page, 'Copy')).toHaveCount(0);
});

test('a file the project already has is asked about, and both can be kept', async ({ page, instance }) => {
  const id = await makeChat(instance);
  const { json } = await instance.api<{ project: { id: string } }>('/api/v1/projects', { method: 'POST', body: { name: 'The Catalogue' } });
  await instance.api(`/api/v1/chats/${id}`, { method: 'PUT', body: { chat: { projectId: json!.project.id } } });
  await page.goto(`/salon/${id}`);
  await expect(page.getByText(/^Hester Quill's turn/)).toBeVisible();
  const attach = async (text: string) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Attach file').click()]);
    await chooser.setFiles({ name: 'catalogue.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
  };
  await attach('Pears.');
  await expect(button(page, 'Remove attachment catalogue.txt')).toBeVisible();
  await attach('Pears and plums.');
  const asks = page.getByRole('dialog', { name: 'File Already Exists' });
  await expect(asks).toBeVisible();
  await asks.getByRole('button', { name: 'Keep Both' }).click();
  await expect(asks).toBeHidden();
  await expect(page.getByRole('button', { name: /^Remove attachment catalogue.*txt$/ })).toHaveCount(2);

  await attach('Pears, plums and quinces.');
  await asks.getByRole('button', { name: 'Cancel' }).click();
  await expect(asks).toBeHidden();
  await expect(page.getByRole('button', { name: /^Remove attachment catalogue.*txt$/ })).toHaveCount(2);
});

test('the composer’s toolbar writes in the source view, and what is written there is sent', async ({ page, instance, provider }) => {
  provider.reply = 'Noted.';
  await page.goto(`/salon/${await makeChat(instance)}`);
  await expect(page.getByText(/^Hester Quill's turn/)).toBeVisible();
  await button(page, 'Switch to composition mode').click();
  await composer(page).click();
  await page.keyboard.type('Pears');
  await takeABreath(page);
  await button(page, 'Edit markdown source').click();
  const text = page.getByRole('textbox', { name: 'Message (Markdown source)' });
  await expect(text).toHaveValue('Pears');
  await text.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button', { name: /^Bold/ }).click();
  await expect(text).toHaveValue('**Pears**');
  await button(page, 'Switch to rich text editor').click();
  await expect(composer(page).getByRole('strong')).toHaveText('Pears');
  await button(page, 'Send message').click();
  await expect(page.locator('[data-role="user"]').getByRole('strong')).toHaveText('Pears');
});
