/** Setting up documents, and driving Document Mode, for the L8 specs. */

import type { Locator, Page } from '@playwright/test';

import { expect, type Instance } from '../support/harness';

export interface Store {
  id: string;
  name: string;
}

const POST = (body: unknown) => ({ method: 'POST', body }) as const;

/** A document store: kept inside Quilltap, or in `folder` on disk. */
export async function makeStore(instance: Instance, name: string, folder = ''): Promise<Store> {
  const { json } = await instance.api<{ mountPoint: { id: string } }>('/api/v1/mount-points', POST({ name, basePath: folder, mountType: folder ? 'filesystem' : 'database', storeType: 'documents' }));
  return { id: json!.mountPoint.id, name };
}

/** A chat of two: one voiced by the stand-in provider, one played. */
export async function makeChat(instance: Instance): Promise<string> {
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
  return json!.chat.id;
}

/** Write a file as anyone but the page would: a character's `doc_*` tool, another window. */
export async function writeFile(instance: Instance, store: Store, filePath: string, content: string): Promise<void> {
  await instance.api('/api/v1/documents?action=write-document', POST({ filePath, scope: 'document_store', mountPoint: store.id, content }));
}

/** What the store holds. */
export async function readFile(instance: Instance, store: Store, filePath: string): Promise<string> {
  const { json } = await instance.api<{ content: string }>(
    '/api/v1/documents?action=read-document',
    POST({ filePath, scope: 'document_store', mountPoint: store.id }),
  );
  return json!.content;
}

/** The address that opens a file in a tab of its own. */
export function addressOf(store: Store, filePath: string): string {
  return `/workspace?${new URLSearchParams({ open: 'document-standalone', scope: 'document_store', mountPoint: store.id, filePath })}`;
}

export const editor = (page: Page): Locator => page.getByRole('textbox', { name: 'Document editor' });
export const source = (page: Page): Locator => page.getByRole('textbox', { name: 'Document source' });
/** One of the words along the foot of the pane: "5 words", "Unsaved". ("Saved" is there twice, once for a screen reader.) */
export const status = (page: Page, says: string): Locator => page.getByText(says, { exact: true }).first();
export const diagram = (within: Page | Locator): Locator => within.getByRole('button', { name: 'Diagram — open to zoom and copy' });
export const button = (page: Page, name: string): Locator => page.getByRole('button', { name, exact: true });

/** Open a file by its address, and wait for its text. */
export async function openFile(page: Page, store: Store, filePath: string, shows: string): Promise<void> {
  await page.goto(addressOf(store, filePath));
  await expect(editor(page)).toContainText(shows);
}

/**
 * A person's pause: between a click and the first key, and between the last key
 * and leaving. React's editor reports a frame late. The first thing it reports
 * is taken as the document read back, not as an edit, so text typed in the
 * same frame as the click is shown and not saved; and a save made in the same
 * frame as a key misses it until the next one (web/port/L8/divergences.md).
 */
export async function takeABreath(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (let frame = 0; frame < 4; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}

/** Choose a file from the rail's Open Document, by its folder and name. */
export async function pickFile(page: Page, store: Store, folder: string, name: string): Promise<void> {
  await openPicker(page);
  await page.getByRole('dialog', { name: 'Open Document' }).getByRole('button', { name: store.name, exact: true }).click();
  const files = page.getByRole('dialog', { name: 'Select File' });
  if (folder) await files.getByRole('button', { name: new RegExp(`^${folder}`) }).first().click();
  await files.getByRole('button', { name, exact: true }).click();
  await expect(files).toBeHidden();
}

export async function openPicker(page: Page): Promise<void> {
  await page.getByRole('complementary', { name: 'Main navigation' }).getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByText('Open Document…', { exact: true }).click();
}

/** Put the caret after everything, and type. */
export async function typeAtEnd(page: Page, text: string): Promise<void> {
  await editor(page).click();
  await takeABreath(page);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ControlOrMeta+ArrowDown');
  await page.keyboard.type(text);
}

/** Leave the editor for the title's own row, which saves. */
export async function leaveEditor(page: Page): Promise<void> {
  await takeABreath(page);
  await button(page, 'Copy URL').focus();
}

/** Every write the page has asked for, as it asked. */
export function watchWrites(page: Page): Array<{ filePath: string; content: string }> {
  const writes: Array<{ filePath: string; content: string }> = [];
  page.on('request', (request) => {
    if (request.url().includes('action=write-document')) writes.push(request.postDataJSON() as { filePath: string; content: string });
  });
  return writes;
}
