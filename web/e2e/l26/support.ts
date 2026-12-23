/** What the Brahma Console's specs share (5.0 port, lane L26). */

import { expect, type Locator, type Page } from '@playwright/test';

import type { Instance } from '../support/harness';
import type { ProviderStandIn, StandInAnswer, StandInChatBody } from '../support/provider-stand-in';

/** The Console's tab: everything of it is in the page's main region. */
export const tab = (page: Page): Locator => page.getByRole('main');
/** The floating Console. */
export const floating = (page: Page): Locator => page.getByRole('dialog', { name: 'Brahma Console', exact: true });
export const question = (console: Locator): Locator => console.getByRole('textbox', { name: 'Message', exact: true });

/** Gives the instance's engine a window the Console's tools fit in, and clears away what an earlier test asked it. */
export async function readyEngine(instance: Instance): Promise<void> {
  const { json: before } = await instance.api<{ chats: Array<{ id: string }> }>('/api/v1/brahma-console');
  for (const { id } of before!.chats) await instance.api(`/api/v1/brahma-console/${id}`, { method: 'DELETE' });
  const { json } = await instance.api<{ profiles: Array<{ id: string }> }>('/api/v1/connection-profiles');
  await instance.api(`/api/v1/connection-profiles/${json!.profiles[0].id}`, { method: 'PUT', body: { maxContext: 200_000 } });
}

export async function openConsole(page: Page): Promise<void> {
  await page.goto('/workspace?open=brahma');
  await expect(tab(page).getByRole('switch', { name: 'Writing Assistant' })).toBeVisible();
}

/** Whether a request is the Console's own turn, and not the server's work behind it. */
export const isConsoleTurn = (body: StandInChatBody): boolean => !!body.tools;

/** The engine's answers, one after another, the last again and again. */
export function answer(provider: ProviderStandIn, ...answers: StandInAnswer[]): void {
  const waiting = [...answers];
  provider.reply = (body) => {
    if (!isConsoleTurn(body)) return '{}';
    return (waiting.length > 1 ? waiting.shift() : waiting[0]) ?? 'Quite so.';
  };
}

export async function ask(console: Locator, words: string): Promise<void> {
  await expect(question(console)).toBeEditable();
  await question(console).fill(words);
  await console.getByRole('button', { name: 'Send', exact: true }).click();
}

/** Whether the browser has drawn the only picture in `place`, which has no name: it stands beside its file's. */
export const drawn = (place: Locator): Promise<boolean> =>
  place.getByRole('presentation').evaluate((picture) => picture instanceof HTMLImageElement && picture.naturalWidth > 0);

/** Something said in the conversation on show, by its words. */
export const said = (console: Locator, words: string): Locator => console.getByRole('paragraph').filter({ hasText: words });

/** Has the next answer look something up first. */
export const query = (sql: string): StandInAnswer => ({ toolCalls: [{ name: 'run_sql', arguments: { sql, database: 'main' } }] });

/** An empty document store of the instance's own. */
export async function makeStore(instance: Instance, name: string): Promise<string> {
  const { json } = await instance.api<{ mountPoint: { id: string } }>('/api/v1/mount-points', {
    method: 'POST',
    body: { name, basePath: '', mountType: 'database', storeType: 'documents' },
  });
  return json!.mountPoint.id;
}

/** What a file in a store says. */
export async function stored(instance: Instance, storeId: string, path: string): Promise<string | undefined> {
  const { json } = await instance.api<{ content?: string }>(`/api/v1/mount-points/${storeId}/files/${encodeURIComponent(path)}`);
  return json?.content;
}

export const textFile = (name: string, words: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(words) });
