/**
 * Documents open beside a chat (5.0 port, lane L8). The panes, the save
 * machine and their tabs are ported (`ChatDocuments`, `qt-chat-document-panes`);
 * the Salon mounts them, so on Angular these wait for it.
 */

import type { Page } from '@playwright/test';

import { expect, notPortedYet, test, type Instance } from '../support/harness';
import { button, editor, leaveEditor, makeStore, readFile, takeABreath, typeAtEnd, writeFile, type Store } from './documents';

notPortedYet('L3', 'the Salon, which holds the documents open beside a chat');

let store: Store;
let made = 0;
test.beforeEach(async ({ instance }) => {
  store = await makeStore(instance, `The Reading Room ${(made += 1)}`);
});

/** A chat of two, with `files` open beside it. */
async function chatWith(instance: Instance, files: Record<string, string>): Promise<{ id: string; documents: string[] }> {
  const cast = async (name: string) =>
    (await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name, description: 'Often seen in the library.' } })).json!.character.id;
  const profiles = await instance.api<{ profiles: { id: string }[] }>('/api/v1/connection-profiles');
  const { json } = await instance.api<{ chat: { id: string } }>('/api/v1/chats', {
    method: 'POST',
    body: {
      title: 'Among the Shelves',
      participants: [
        { type: 'CHARACTER', characterId: await cast('Percival Dunmore'), connectionProfileId: profiles.json!.profiles[0].id, controlledBy: 'llm' },
        { type: 'CHARACTER', characterId: await cast('Hester Quill'), controlledBy: 'user' },
      ],
    },
  });
  const id = json!.chat.id;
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

/** Open the chat, and wait for its opening turn to be over and for the document. */
async function openChat(page: Page, id: string): Promise<void> {
  await page.goto(`/salon/${id}`);
  await expect(page.getByText(/^Hester Quill's turn/)).toBeVisible();
  await expect(shown(page)).toHaveText('As it was.');
}

/** Put the caret in the document and see it stay: the Salon, opening or its turn over, takes it back to the composer a moment later. */
async function takeTheEditor(page: Page): Promise<void> {
  await expect(async () => {
    await shown(page).click();
    for (let pause = 0; pause < 4; pause++) await takeABreath(page);
    await expect(shown(page)).toBeFocused({ timeout: 100 });
  }).toPass();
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
  await takeTheEditor(page);
  await typeAtEnd(page, ' And I this.');
  await leaveEditor(page);
  await expect.poll(() => readFile(instance, store, 'ledger.md')).toBe('A character wrote this. And I this.');
  // The Librarian says so in the chat.
  await expect(page.getByText('And I this.').first()).toBeVisible();
});

test('closing the tab saves what is unsaved and closes the document in the chat', async ({ page, instance }) => {
  const { id } = await chatWith(instance, { 'ledger.md': 'As it was.' });
  await openChat(page, id);
  await takeTheEditor(page);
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
  await takeTheEditor(page);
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
