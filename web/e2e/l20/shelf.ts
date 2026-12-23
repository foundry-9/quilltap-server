/** What the scenarios specs arrange and look for (5.0 port, lane L20): made-up scenes, and the shelf's parts by role and name. */

import { expect, type Locator, type Page } from '@playwright/test';

import type { Instance } from '../support/instance';

export interface KeptScenario {
  path: string;
  filename: string;
  name: string;
  description?: string;
  isDefault: boolean;
  archived: boolean;
  body: string;
}

/** What a shelf holds, archived files too. General's unless another is named. */
export async function kept(instance: Instance, base = '/api/v1/scenarios'): Promise<KeptScenario[]> {
  const { json } = await instance.api<{ scenarios: KeptScenario[] }>(`${base}?includeArchived=true`);
  return json?.scenarios ?? [];
}

export const file = (instance: Instance, body: Record<string, unknown>, base = '/api/v1/scenarios') =>
  instance.api(base, { method: 'POST', body });

/** The tab a page opens on, waited for until its list is read. */
export async function openScenarios(page: Page): Promise<void> {
  await page.goto('/workspace?open=scenarios');
  await expect(page.getByRole('heading', { level: 1, name: 'Scenarios' })).toBeVisible();
  await expect(page.getByText('Loading scenarios…')).toBeHidden();
}

export const row = (page: Page, name: string): Locator =>
  page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 4, name, exact: true }) });

/** The Scenario Builder. */
export const builder = (page: Page): Locator => page.getByRole('dialog', { name: 'The Host sets the scene' });

/** Tell the Host where and when, and send him out. */
export async function sendTheHost(page: Page, location: string, time: string): Promise<void> {
  await builder(page).getByRole('textbox', { name: 'Location' }).fill(location);
  await builder(page).getByRole('textbox', { name: 'Time' }).fill(time);
  await expect(builder(page).getByRole('combobox', { name: 'Model' })).toContainText('stand-in-chat');
  await builder(page).getByRole('button', { name: 'Set the scene' }).click();
}
