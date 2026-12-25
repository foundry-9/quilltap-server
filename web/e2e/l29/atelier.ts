/** What the Atelier's specs share (5.0 port, lane L29). */

import type { Locator, Page } from '@playwright/test';

import { expect, type Instance } from '../support/harness';

/** The Atelier's tab, on its list of drafts. */
export async function openAtelier(page: Page): Promise<void> {
  await page.goto('/workspace?open=theme-editor');
  await expect(page.getByRole('heading', { level: 1, name: /Theme Editor/ })).toBeVisible();
}

/** Begin a draft through the dialog; the editor opens on it. */
export async function beginDraft(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'New theme' }).click();
  const dialog = page.getByRole('dialog', { name: 'Commission a new theme' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('button', { name: 'Begin' }).click();
  await expect(dialog).toBeHidden();
  await expect(saved(page)).toBeVisible();
}

/** The word that nothing is waiting to be saved. */
export const saved = (page: Page): Locator => page.getByText('All changes saved', { exact: true });

/** The row of the token labelled `label`. */
export const tokenRow = (page: Page, label: string): Locator => page.getByRole('group', { name: label, exact: true });

/** The section of the editor called `label`, opened from the list of sections. */
export async function openSection(page: Page, label: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: label, exact: true }).click();
}

/** A draft as the server holds it. */
export interface StoredDraft {
  id: string;
  manifest: { name?: string; version?: string } | null;
  tokens: { tokens: Record<string, unknown>; primitives: Record<string, unknown>; choices: Record<string, string> } | null;
  styles: { path: string; text: string } | null;
}

export async function storedDraft(instance: Instance, id: string): Promise<StoredDraft> {
  const { json } = await instance.api(`/api/v1/theme-drafts/${id}`);
  return (json as { draft: StoredDraft }).draft;
}

/** The value a custom property has on the page (a preview reaches the app's root). */
export function rootValue(page: Page, name: string): Promise<string> {
  return page.evaluate((property) => getComputedStyle(document.documentElement).getPropertyValue(property).trim(), name);
}
