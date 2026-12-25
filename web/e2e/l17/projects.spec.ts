/**
 * Prospero (L17): a project is made, given a character and a store, edited and
 * struck from the list; its settings are saved as they are chosen; its cards
 * remember a visit.
 */

import { expect, test } from '../support/harness';
import { cardHead, cardOf, makeCharacter, makeProject, makeProjectChat, makeStore, openCard, openList, openProject, projectRecord } from './arrange';

test('a project is made, and given a character and a store', async ({ page, instance }) => {
  await makeCharacter(instance, 'Philippa Wren');
  await makeStore(instance, 'Tide tables');
  await openList(page);
  await expect(page.getByText('No projects yet')).toBeVisible();
  await page.getByRole('button', { name: 'Create your first project' }).click();

  const dialog = page.getByRole('dialog', { name: 'Create Project' });
  await dialog.getByLabel('Name').fill('The Harbour Almanac');
  await dialog.getByLabel('Description (optional)').fill('Tides and tempers.');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByText('Project created successfully!')).toBeVisible();
  await expect(dialog).toBeHidden();

  const card = cardOf(page, 'The Harbour Almanac');
  await expect(card).toContainText('Tides and tempers.');
  await expect(card).toContainText('0 chats');
  await card.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'The Harbour Almanac' })).toBeVisible();

  const roster = await openCard(page, 'Characters');
  const anyone = roster.getByRole('switch', { name: 'Allow Any Character' });
  if ((await anyone.getAttribute('aria-checked')) === 'true') {
    await anyone.click();
    await expect(anyone).toHaveAttribute('aria-checked', 'false');
  }
  await roster.getByRole('button', { name: 'Add character' }).click();
  await expect(roster.getByRole('textbox', { name: 'Search characters to add' })).toBeFocused();
  await roster.getByRole('textbox', { name: 'Search characters to add' }).fill('wren');
  await roster.getByRole('button', { name: /Philippa Wren/ }).click();
  await expect(page.getByText('Character added to the roster')).toBeVisible();
  await expect(cardHead(page, 'Characters')).toContainText('1 character in roster');
  await expect(roster.getByText('Every character is already on the roster.').or(roster.getByText('No characters match.'))).toBeVisible();

  const stores = await openCard(page, 'The Scriptorium');
  await stores.getByRole('button', { name: 'Link Document Store', exact: true }).click();
  await stores.getByRole('combobox', { name: 'Document store to link' }).selectOption({ label: 'Tide tables' });
  await stores.getByRole('button', { name: 'Link', exact: true }).click();
  await expect(stores.getByText('Tide tables')).toBeVisible();

  // Both are the server's to tell once the page is read afresh. A project
  // opened in place is not in the address, so a reload is back at the list.
  await page.reload();
  await card.getByRole('button', { name: 'Open' }).click();
  await expect(cardHead(page, 'Characters')).toContainText('1 character in roster');
  await openCard(page, 'The Scriptorium');
  await expect(stores.getByText('Tide tables')).toBeVisible();
});

test('the head and the instructions are saved apart', async ({ page, instance }) => {
  const id = await makeProject(instance, 'The Night Post');
  await openProject(page, id, 'The Night Post');
  const settings = await openCard(page, 'Project Settings');
  await page.getByRole('textbox', { name: 'Project instructions' }).click();
  await page.keyboard.type('Knock twice.');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('textbox', { name: 'Project name' }).fill('The Dawn Post');
  await page.getByRole('textbox', { name: 'Project description' }).fill('Letters before breakfast.');
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(page.getByText('Project updated!')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'The Dawn Post' })).toBeVisible();
  expect(await projectRecord(instance, id)).toMatchObject({ name: 'The Dawn Post', description: 'Letters before breakfast.' });
  expect((await projectRecord(instance, id)).instructions ?? null).toBeNull();

  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Project instructions saved')).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  expect(await projectRecord(instance, id)).toMatchObject({ name: 'The Dawn Post', instructions: 'Knock twice.' });
});

test('a setting is saved as it is chosen, and stands after a reload', async ({ page, instance }) => {
  const id = await makeProject(instance, 'The Kite Society');
  await openProject(page, id, 'The Kite Society');
  await openCard(page, 'Model Behavior');
  await openCard(page, 'Image Generation');
  await page.getByRole('combobox', { name: 'Agent Mode' }).selectOption({ label: 'Disabled by default' });
  await expect(page.getByText('Agent mode disabled by default for project')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Agent Mode' })).toHaveValue('disabled');
  await page.getByRole('combobox', { name: 'Story Backgrounds' }).selectOption({ label: 'Latest chat background' });
  await expect(page.getByText('Background set to latest chat background')).toBeVisible();
  await expect(page.getByText('Shows the most recent background from any chat in this project.')).toBeVisible();
  expect(await projectRecord(instance, id)).toMatchObject({ defaultAgentModeEnabled: false, backgroundDisplayMode: 'latest_chat' });

  await page.reload();
  await openCard(page, 'Model Behavior');
  await expect(page.getByRole('combobox', { name: 'Agent Mode' })).toHaveValue('disabled');
});

test('the engine Brahma answers on, and the search provider, are inherited until one is named', async ({ page, instance }) => {
  const id = await makeProject(instance, 'The Switchboard');
  await openProject(page, id, 'The Switchboard');
  const card = await openCard(page, 'Model Behavior');
  const engine = card.getByRole('combobox', { name: 'Inline Brahma Engine' });
  await expect(engine).toHaveValue('');
  await expect(card.getByRole('combobox', { name: 'Web Search Provider' })).toHaveValue('');
  // The instance's own profile, the stand-in.
  await expect(engine.getByRole('option')).toHaveCount(2);
  await engine.selectOption({ index: 1 });
  await expect(page.getByText('Inline Brahma engine set for project')).toBeVisible();
  await expect(engine).not.toHaveValue('');
  await expect.poll(async () => (await projectRecord(instance, id)).brahmaConnectionProfileId).toBe(await engine.inputValue());
});

test('a project has a house style of its own, for scenes and for people', async ({ page, instance }) => {
  const id = await makeProject(instance, 'The Paint Box');
  await openProject(page, id, 'The Paint Box');
  const card = await openCard(page, 'Image Generation');
  const people = card.getByRole('textbox', { name: 'Default Character Aesthetic' });
  await expect(people).toBeVisible();
  const scenes = card.getByRole('textbox', { name: 'Default Image Aesthetic' });
  await scenes.click();
  await page.keyboard.type('Wet ink on rough paper.');
  await card.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(card.getByText('Saved', { exact: true })).toBeVisible();

  await page.reload();
  await openCard(page, 'Image Generation');
  await expect(scenes).toHaveText('Wet ink on rough paper.');
  await expect(people).toHaveText('');
});

test("a project's shelf of scenarios is stocked from its page", async ({ page, instance }) => {
  await openProject(page, await makeProject(instance, 'The Night Ferry'), 'The Night Ferry');
  await openCard(page, 'Scenarios (0)');
  await page.getByRole('button', { name: '+ New scenario' }).click();
  const editor = page.getByRole('dialog', { name: 'New scenario' });
  await editor.getByRole('textbox', { name: 'Filename' }).fill('quayside');
  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('The Quayside');
  await editor.getByRole('textbox', { name: 'Scenario body', exact: true }).click();
  await page.keyboard.type('Rope, tar and fog.');
  await editor.getByRole('button', { name: 'Create scenario' }).click();
  await expect(editor).toBeHidden();
  await expect(cardHead(page, 'Scenarios (1)')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Set The Quayside as project default' })).toBeVisible();
});

test('the cards are shut on a second visit, and open one by one', async ({ page, instance }) => {
  const id = await makeProject(instance, 'The Umbrella Stand');
  await openProject(page, id, 'The Umbrella Stand');
  await page.reload();
  for (const title of ['Files', 'The Scriptorium', 'Scenarios', 'Wardrobe', 'Inventory', 'The Atlas', 'Disguises', 'Characters', 'Model Behavior', 'Project Settings', 'Image Generation']) {
    await expect(cardHead(page, title)).toHaveAttribute('aria-expanded', 'false');
  }
  await openCard(page, 'Files');
  await expect(cardHead(page, 'Inventory')).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Browse All Files' }).click();
  const files = page.getByRole('dialog', { name: 'Project Files' });
  await expect(files.getByRole('searchbox')).toBeVisible();
  await files.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(files).toBeHidden();
  const wardrobe = await openCard(page, /^Wardrobe/);
  await expect(wardrobe.getByRole('button', { name: /^Dressing Instructions/ })).toBeVisible();
  await expect(wardrobe.getByRole('searchbox').first()).toBeVisible();
  const inventory = await openCard(page, /^Inventory/);
  await expect(inventory.getByRole('searchbox').first()).toBeVisible();
  const atlas = await openCard(page, /^The Atlas/);
  await expect(atlas.getByRole('searchbox').first()).toBeVisible();
  const disguises = await openCard(page, /^Disguises/);
  await expect(disguises.getByRole('searchbox').first()).toBeVisible();
});

test('a chat is listed, opened, and taken out of the project', async ({ page, instance }) => {
  const id = await makeProject(instance, 'The Lamp Room');
  const wren = await makeCharacter(instance, 'Philippa Wren');
  const chatId = await makeProjectChat(instance, id, 'Tea at the lighthouse', wren);
  await openProject(page, id, 'The Lamp Room');
  const card = page.locator('.qt-entity-card').filter({ has: page.getByRole('heading', { name: 'Tea at the lighthouse' }) });
  await card.getByRole('heading', { name: 'Tea at the lighthouse' }).click();
  await expect(page).toHaveURL(new RegExp(`/workspace\\?open=salon&.*${chatId}`));
  await page.getByRole('tab', { name: /^Projects/ }).click();
  await card.getByRole('button', { name: 'Remove from project' }).click();
  await expect(page.getByText('Chat removed from project')).toBeVisible();
  await expect(page.getByText('No chats in this project yet.')).toBeVisible();
});

test('a project with no chats invites one, and the way back leads to the list', async ({ page, instance }) => {
  const id = await makeProject(instance, 'The Empty Shelf');
  await openProject(page, id, 'The Empty Shelf');
  await expect(page.getByText('No chats in this project yet.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start a new chat' })).toHaveAttribute('href', `/salon/new?projectId=${id}`);
  await page.getByRole('button', { name: '← Projects' }).click();
  await expect(cardOf(page, 'The Empty Shelf')).toBeVisible();
});

test('a project is struck off only once it is confirmed', async ({ page, instance }) => {
  await makeProject(instance, 'The Lapsed Choir');
  await openList(page);
  const card = cardOf(page, 'The Lapsed Choir');
  const ask = page.getByRole('alertdialog');
  await card.getByRole('button', { name: 'Delete project' }).click();
  await expect(ask).toContainText('Strike this project from the ledger?');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Delete project' }).click();
  await ask.getByRole('button', { name: 'Delete project' }).click();
  await expect(page.getByText('Project deleted successfully!')).toBeVisible();
  await expect(card).toHaveCount(0);
});

test('typed work outlives a click outside the dialog, and Escape asks before losing it', async ({ page }) => {
  await openList(page);
  await page.getByRole('button', { name: 'Create Project', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create Project' });
  await dialog.getByLabel('Name').fill('Half a thought');
  await page.locator('.qt-dialog-overlay').click({ position: { x: 5, y: 5 } });
  await expect(dialog.getByLabel('Name')).toHaveValue('Half a thought');
  await dialog.getByLabel('Name').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('alertdialog')).toContainText('There are changes here not yet saved.');
});
