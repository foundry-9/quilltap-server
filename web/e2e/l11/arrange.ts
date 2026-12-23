/** What the character page's specs and audits share. Every name is made up. */

import { expect, type Locator, type Page } from '@playwright/test';

import type { Instance } from '../support/instance';

export interface Made {
  id: string;
  /** The vault's store. */
  storeId: string;
}

/** A character with a vault, made through the API. */
export async function makeCharacter(instance: Instance, name: string, fields: Record<string, unknown> = {}): Promise<Made> {
  const { json } = await instance.api<{ character: { id: string } }>('/api/v1/characters', {
    method: 'POST',
    body: { name, description: 'Keeps the ferry timetable by heart.', ...fields },
  });
  const { id } = json!.character;
  return { id, storeId: (await read(instance, id)).characterDocumentMountPointId as string };
}

/** The character as stored. */
export async function read(instance: Instance, id: string): Promise<Record<string, unknown>> {
  const { json } = await instance.api<{ character: Record<string, unknown> }>(`/api/v1/characters/${id}`);
  return json!.character;
}

/** Open a character's page by its address. */
export async function openPage(page: Page, { id }: Made, name: string, query = ''): Promise<void> {
  await page.goto(`/aurora/${id}${query}`);
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

/** Turn to one of the page's sections. */
export const section = (page: Page, name: string): Promise<void> =>
  page.getByRole('navigation', { name: 'Character sections' }).getByRole('button', { name, exact: true }).click();

/** One card of a section, by its title. */
export const card = (page: Page, title: string): Locator => page.getByRole('region', { name: new RegExp(`^${title}`) });

/** The save status in the header. */
export const saveStatus = (page: Page): Locator => page.locator('.qt-character-header').getByRole('status');
