/**
 * The Library's global Search & Replace (5.0 port, lane L32): a term is looked
 * for across the instance, shown where it is, and rewritten only in the
 * classes chosen and only once confirmed.
 */

import type { Locator, Page } from '@playwright/test';

import { expect, test, type Instance } from '../support/harness';

const FIND = 'Quorvane';
const PUT = 'Tarnwick';

const card = (page: Page, name: string) => page.getByRole('region', { name });
const find = (page: Page) => page.getByRole('textbox', { name: 'Find' });
const replaceWith = (page: Page) => page.getByRole('textbox', { name: 'Replace with' });
const shelf = (page: Page, name: string) => card(page, 'The Shelves').getByRole('checkbox', { name, exact: true });
/** The row of one class: its checkbox, its words and what was found. */
const row = (page: Page, name: string) =>
  card(page, 'The Shelves').getByRole('listitem').filter({ has: page.getByRole('checkbox', { name, exact: true }) });
const replaceButton = (page: Page) => page.getByRole('button', { name: 'Replace…' });

let projectId = '';
let characterId = '';

async function arrange(instance: Instance): Promise<void> {
  const project = await instance.api<{ project: { id: string } }>('/api/v1/projects', {
    method: 'POST',
    body: { name: 'The Harbour Papers', description: `The lamp at ${FIND} is lit. ${FIND} sleeps, and quorvane is only a word.` },
  });
  const character = await instance.api<{ character: { id: string } }>('/api/v1/characters', {
    method: 'POST',
    body: { name: 'Isolde Farrow', description: `Keeper of the lamp at ${FIND}.` },
  });
  projectId = project.json!.project.id;
  characterId = character.json!.character.id;
}

async function descriptions(instance: Instance): Promise<{ project: string; character: string }> {
  const project = await instance.api<{ project: { description: string } }>(`/api/v1/projects/${projectId}`);
  const character = await instance.api<{ character: { description: string } }>(`/api/v1/characters/${characterId}`);
  return { project: project.json!.project.description, character: character.json!.character.description };
}

test.beforeEach(async ({ page, instance }) => {
  if (!projectId) await arrange(instance);
  await page.goto('/workspace?open=search-replace');
  await expect(page.getByRole('heading', { level: 1, name: 'Search & Replace' })).toBeVisible();
});

test('nothing can be replaced before a search', async ({ page }) => {
  await expect(page.getByText('Run a search first, and the tally of what would change will appear here.')).toBeVisible();
  await expect(replaceButton(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeDisabled();
  await find(page).fill(FIND);
  await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeEnabled();
  await replaceWith(page).fill(FIND);
  await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeDisabled();
});

test('a term is previewed, confirmed and replaced in the chosen classes alone', async ({ page, instance }) => {
  await find(page).fill(FIND);
  await replaceWith(page).fill(PUT);
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await test.step('the preview says where it is, and what would become of it', async () => {
    await expect(row(page, 'Projects').getByText('1 project · 2 occurrences')).toBeVisible();
    await expect(row(page, 'Characters').getByText(/^1 character · \d+ occurrences?$/)).toBeVisible();
    await expect(row(page, 'Messages').getByText('Nothing found')).toBeVisible();
    const samples = row(page, 'Projects').getByRole('button', { name: 'Show samples' });
    await expect(samples).toHaveAttribute('aria-expanded', 'false');
    await samples.click();
    await expect(row(page, 'Projects').getByRole('button', { name: 'Hide samples' })).toHaveAttribute('aria-expanded', 'true');
    await expect(row(page, 'Projects').getByText(`becomes: The lamp at ${PUT} is lit. ${PUT} sleeps`).first()).toBeVisible();
    // A preview writes nothing.
    expect((await descriptions(instance)).project).toContain(FIND);
  });

  await test.step('a change of term drops the preview, and changing it back restores it', async () => {
    await find(page).fill(`${FIND}s`);
    await expect(replaceButton(page)).toBeDisabled();
    await expect(row(page, 'Projects').getByText('1 project · 2 occurrences')).toBeHidden();
    await find(page).fill(FIND);
    await expect(row(page, 'Projects').getByText('1 project · 2 occurrences')).toBeVisible();
  });

  await test.step('only the chosen classes count', async () => {
    await page.getByRole('button', { name: 'Select none' }).click();
    await expect(page.getByText('Nothing in the chosen classes would change.')).toBeVisible();
    await expect(replaceButton(page)).toBeDisabled();
    await shelf(page, 'Projects').check();
    await expect(page.getByText('2 occurrences in 1 record across 1 class.', { exact: true })).toBeVisible();
  });

  const question = page.getByRole('alertdialog').filter({
    hasText: 'This will rewrite 2 occurrences in 1 record across 1 class. It cannot be undone. Continue?',
  });
  await test.step('Cancel leaves everything as it was', async () => {
    await replaceButton(page).click();
    await expect(question).toBeVisible();
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toBeHidden();
    expect((await descriptions(instance)).project).toContain(FIND);
    await expect(replaceButton(page)).toBeEnabled();
  });

  await test.step('Replace all rewrites the project and nothing else', async () => {
    await replaceButton(page).click();
    await question.getByRole('button', { name: 'Replace all' }).click();
    const ledger = card(page, 'The Ledger');
    await expect(ledger.getByText(/^2 occurrences replaced in 1 record, in \d+\.\d seconds\.$/)).toBeVisible();
    await expect(ledger.getByText('1 project changed · 2 occurrences')).toBeVisible();
    // The preview described text that is gone.
    await expect(replaceButton(page)).toBeDisabled();
    const after = await descriptions(instance);
    expect(after.project).toBe(`The lamp at ${PUT} is lit. ${PUT} sleeps, and quorvane is only a word.`);
    expect(after.character).toBe(`Keeper of the lamp at ${FIND}.`);
  });

  await test.step('Start again clears the ledger, and a search finds only what was left', async () => {
    await page.getByRole('button', { name: 'Start again' }).click();
    await expect(card(page, 'The Ledger')).toBeHidden();
    await find(page).press('Enter');
    await expect(row(page, 'Projects').getByText('Nothing found')).toBeVisible();
    await expect(row(page, 'Characters').getByText(/^1 character · /)).toBeVisible();
  });
});

test('Match case and Whole words only widen the search when off', async ({ page }) => {
  await find(page).fill('quorvane');
  await replaceWith(page).fill('tarnwick');
  await find(page).press('Enter');
  await expect(row(page, 'Projects').getByText('1 project · 1 occurrence')).toBeVisible();
  await expect(row(page, 'Characters').getByText('Nothing found')).toBeVisible();

  await page.getByRole('checkbox', { name: 'Match case' }).uncheck();
  await expect(row(page, 'Projects').getByText('1 project · 1 occurrence')).toBeHidden();
  await find(page).press('Enter');
  await expect(row(page, 'Characters').getByText(/^1 character · /)).toBeVisible();

  await find(page).fill('quorv');
  await find(page).press('Enter');
  await expect(row(page, 'Characters').getByText('Nothing found')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Whole words only' }).uncheck();
  await find(page).press('Enter');
  await expect(row(page, 'Characters').getByText(/^1 character · /)).toBeVisible();
});

test('the cards stand apart, and the last shelf of a group has no rule under it', async ({ page }) => {
  const gap = async (above: Locator, below: Locator) => {
    const [first, second] = [await above.boundingBox(), await below.boundingBox()];
    return first && second ? Math.round(second.y - (first.y + first.height)) : null;
  };
  const shelves = card(page, 'The Shelves');
  const tally = page.getByText('Run a search first, and the tally of what would change will appear here.');
  await expect.poll(() => gap(card(page, 'The Terms'), shelves)).toBe(24);
  // The same gap, then the bar's own padding.
  await expect.poll(() => gap(shelves, tally)).toBeGreaterThan(24 + 15);

  const rule = (name: string) => row(page, name).evaluate((item) => getComputedStyle(item).borderBottomWidth);
  await expect.poll(() => rule('Messages')).toBe('1px');
  await expect.poll(() => rule('Running summaries')).toBe('0px');
});
