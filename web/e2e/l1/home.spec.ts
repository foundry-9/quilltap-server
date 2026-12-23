/**
 * Home (lane L1): what a newcomer sees, the recent chats, and the ways on from
 * them. The chats a fresh instance lacks are made through the API.
 */

import { expect, test } from '../support/harness';
import { arrangeHome, type Arranged } from './arrange';

let home: Arranged;

const band = (name: string) => `.qt-homepage-section[data-section="${name}"]`;

test('a newcomer is greeted and invited to a first chat', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Welcome to Quilltap, Ottoline Marsh!' })).toBeVisible();
  await expect(page.getByText('The salon stands ready')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start your first chat' })).toHaveAttribute('href', '/salon/new');
  await expect(page.getByRole('link', { name: 'Start a Chat', exact: true })).toHaveAttribute('href', '/salon/new');
  await expect(page.getByRole('link', { name: 'Start Autonomous Room' })).toHaveAttribute('href', '/salon/new?autonomous=1');
  await expect(page.getByRole('button', { name: 'New Project' })).toBeVisible();
  await expect(page.locator(band('projects'))).toHaveCount(0);
});

test('Home shows the recent chats: the newest as the resume card, the rest beside it', async ({ page, instance }) => {
  home = await arrangeHome(instance);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Welcome back, Ottoline Marsh!' })).toBeVisible();

  const [oldest, middle, newest] = home.titles;
  const resume = page.locator(band('resume'));
  await expect(resume.getByRole('heading', { name: 'Where You Left Off' })).toBeVisible();
  await expect(resume.getByRole('heading', { name: newest })).toBeVisible();
  await expect(resume.getByText(/Percival Thrupp/)).toBeVisible();

  const recent = page.locator(band('chats'));
  await expect(recent.getByRole('heading', { name: 'Recent Conversations' })).toBeVisible();
  await expect(recent.locator('.qt-homepage-row')).toHaveText([new RegExp(middle!), new RegExp(oldest!)]);
});

test('the resume card opens its chat, in a tab beside Home', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: `Resume ${home.titles[2]}` }).click();
  await expect(page).toHaveURL(new RegExp(`/workspace\\?open=salon&.*${home.newestId}`));
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(page.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'false');

  // Home is as it was left when it comes back to the front.
  await page.getByRole('tab', { name: 'Home' }).click();
  await expect(page.getByRole('link', { name: `Resume ${home.titles[2]}` })).toBeVisible();
});

test('a portrait opens its card from the keyboard, with the way back into the latest chat', async ({ page }) => {
  await page.goto('/');
  const portrait = page.getByRole('button', { name: 'Start a chat with Percival Thrupp' });
  await expect(portrait).toBeVisible();
  // Tab, not a click: only keyboard focus asks for the card.
  await page.locator(band('characters')).getByRole('link', { name: /View all/ }).focus();
  await page.keyboard.press('Tab');
  while (!(await portrait.evaluate((element) => element === document.activeElement))) await page.keyboard.press('Tab');
  const card = page.locator('.qt-character-card-popover');
  await expect(card.getByText('Keeper of the Lamp')).toBeVisible();
  await expect(card.getByText('stand-in-chat')).toHaveCount(0);
  await expect(card.getByRole('link', { name: /^Resume/ })).toHaveAttribute('href', /^\/salon\//);
  await expect(card.getByRole('link', { name: 'Open Percival Thrupp’s page' })).toHaveAttribute('href', `/aurora/${home.characterId}`);
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
});

test('a project stands on the shelf and opens in its own tab', async ({ page }) => {
  await page.goto('/');
  const shelf = page.locator(band('projects'));
  await expect(shelf.getByRole('link', { name: 'Start a new chat in The Lighthouse Papers' })).toHaveAttribute(
    'href',
    `/salon/new?projectId=${home.projectId}`,
  );
  await shelf.getByRole('link', { name: /^The Lighthouse Papers/ }).click();
  await expect(page).toHaveURL(new RegExp(home.projectId));
  await expect(page.getByRole('tab')).toHaveCount(2);
});

test('New Project makes a project without leaving Home', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New Project' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create Project' });
  await dialog.getByLabel('Name').fill('The Tide Office');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('Project created successfully!')).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true');
  // The shelf does not hear of a new project, on either UI: it is there when Home is next read.
  await page.reload();
  await expect(page.locator(band('projects')).getByRole('link', { name: /^The Tide Office/ })).toBeVisible();
});

test('the Theme panel changes the colour mode and the theme', async ({ page }) => {
  await page.goto('/');
  const rail = page.getByRole('complementary', { name: 'Main navigation' });
  await rail.getByRole('button', { name: 'Studio' }).click();
  await page.getByRole('menuitem', { name: 'Theme…' }).click();
  const panel = page.getByRole('dialog', { name: 'Theme' });
  await panel.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
  await expect(panel).toBeVisible();

  await panel.getByRole('button', { name: 'Rains' }).click();
  await expect(panel).toBeHidden();
  await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('rains');
});
