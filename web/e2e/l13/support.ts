/** What the Wardrobe's specs share (5.0 port, lane L13): a made-up wearer, their garments, and how a row is found. */

import { expect, type Locator, type Page } from '@playwright/test';

import type { Instance } from '../support/harness';

export const WEARER = 'Cosima Fairweather';
export const GENERAL = 'Quilltap General';

export interface Kept {
  id: string;
  title: string;
  types: string[];
  componentItemIds: string[];
  folder: string;
}

const wearers = new WeakMap<Instance, Promise<string>>();

/** The wearer's id; they are made the first time they are asked for. */
export function wearerId(instance: Instance): Promise<string> {
  const known = wearers.get(instance);
  if (known) return known;
  const made = instance
    .api<{ character: { id: string } }>('/api/v1/characters', {
      method: 'POST',
      body: {
        name: WEARER,
        description: 'A traveller who packs for every weather.',
        pronouns: { subject: 'she', object: 'her', possessive: 'her' },
      },
    })
    .then((answer) => answer.json!.character.id);
  wearers.set(instance, made);
  return made;
}

/** The API path of a wardrobe: a character's, or the shared one. */
export const wardrobeOf = (characterId?: string) =>
  characterId ? `/api/v1/characters/${characterId}/wardrobe` : '/api/v1/wardrobe';

export async function kept(instance: Instance, characterId?: string): Promise<Kept[]> {
  const answer = await instance.api<{ wardrobeItems: Kept[] }>(wardrobeOf(characterId));
  return answer.json?.wardrobeItems ?? [];
}

export async function hang(instance: Instance, item: Record<string, unknown>, characterId?: string): Promise<Kept> {
  const answer = await instance.api<{ wardrobeItem: Kept }>(wardrobeOf(characterId), { method: 'POST', body: item });
  return answer.json!.wardrobeItem;
}

/** A row of the list, by its title. */
export const row = (page: Page, title: string): Locator =>
  page
    .locator('.qt-card-interactive')
    .filter({ has: page.getByRole('button', { name: 'More actions' }), hasText: title });

/** A slot of the outfit being composed: the card that holds its "+". */
export const slot = (page: Page, name: string): Locator =>
  page.locator('.qt-card').filter({ has: page.getByTitle(`Wear something in ${name} (fills every slot it covers)`) });

export async function choose(page: Page, title: string, action: string): Promise<void> {
  await row(page, title).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

export async function openWardrobe(page: Page, whose: string): Promise<void> {
  await page.goto('/workspace?open=wardrobe');
  await expect(page.getByRole('tab', { name: 'Wardrobe' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('combobox', { name: 'Wardrobe:' }).selectOption({ label: whose });
}
