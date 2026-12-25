/** What the Workbench's specs share (5.0 port, lane L27): the page, its cards, and the files behind it. */

import { expect, type Locator, type Page } from '@playwright/test';

import type { Instance } from '../support/harness';

export const dialog = (page: Page, name: string | RegExp): Locator => page.getByRole('dialog', { name });

/** The card of the form or the bench that `heading` stands over. */
export const card = (page: Page, heading: string): Locator =>
  page.locator('.qt-card').filter({ has: page.getByRole('heading', { name: heading, exact: true }) });

/** One tool in the library. */
export const entry = (page: Page, title: string): Locator =>
  page.locator('.qt-card').filter({ has: page.getByRole('link', { name: 'reveal in Scriptorium' }), hasText: title });

export const save = (page: Page): Locator => page.getByRole('button', { name: 'Save', exact: true });

/** The mark beside the name while something is unsaved. */
export const unsaved = (page: Page): Locator => page.getByTitle('Unsaved changes');

export async function openLibrary(page: Page): Promise<void> {
  await page.goto('/workspace?open=custom-tools');
  await expect(page.getByRole('searchbox', { name: 'Search custom tools' })).toBeVisible();
}

/** Opens a tool that is in the library, and waits until its form and the bench are in hand. */
export async function openTool(page: Page, title: string): Promise<void> {
  await openLibrary(page);
  await entry(page, title).getByRole('button', { name: 'Open on the workbench', exact: true }).last().click();
  await expect(page.getByRole('radiogroup', { name: 'Editor mode' })).toBeVisible();
}

let generalId = '';

async function generalStore(instance: Instance): Promise<string> {
  const { json } = await instance.api<{ mountPoints: Array<{ id: string; name: string }> }>('/api/v1/mount-points');
  generalId = json!.mountPoints.find((store) => store.name === 'Quilltap General')!.id;
  return generalId;
}

/** Writes a file into Quilltap General's Tools folder, over whatever is there. */
export async function putTool(instance: Instance, file: string, content: string | object): Promise<void> {
  const store = await generalStore(instance);
  await instance.api(`/api/v1/mount-points/${store}/files/Tools/${file}`, {
    method: 'PUT',
    body: { content: typeof content === 'string' ? content : JSON.stringify(content, null, 2), force: true },
  });
}

/** The tool a file holds, or null when there is no such file. */
export async function readTool(instance: Instance, file: string): Promise<Record<string, unknown> | null> {
  const store = await generalStore(instance);
  const { json } = await instance.api<{ files: Array<{ relativePath: string }> }>(`/api/v1/mount-points/${store}/files`);
  if (!json!.files.some((one) => one.relativePath === `Tools/${file}`)) return null;
  const read = await instance.api<{ content: string }>(`/api/v1/mount-points/${store}/files/Tools/${file}`);
  return JSON.parse(read.json!.content) as Record<string, unknown>;
}

export const coin = (name: string, title: string, more: object = {}): object => ({
  name,
  title,
  description: `Settle a small matter: ${title}.`,
  roll: { min: 1, max: 1 },
  outcomes: [
    { when: { gte: 5 }, message: 'Heads.', state: 'success' },
    { when: true, message: 'It lands on {{value}}.', state: 'info' },
  ],
  ...more,
});
