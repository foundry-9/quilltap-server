/**
 * The Writing Assistant (5.0 port, lane L26): name its sources, have a piece
 * written, see its source, and file it in a document store.
 */

import { expect, test } from '../support/harness';
import { answer, ask, isConsoleTurn, makeStore, openConsole, query, question, readyEngine, said, stored, tab } from './support';

test('a piece is written from its sources, and filed', async ({ page, provider, instance }) => {
  await readyEngine(instance);
  const shelf = await makeStore(instance, 'Harbour Papers');
  await instance.api('/api/v1/projects', { method: 'POST', body: { name: 'The Night Ferry' } });
  answer(provider, '# The Lamp\n\nIt burned *low*.', '# The Lamp\n\nIt burned high.');
  await openConsole(page);
  const console = tab(page);
  const sources = console.getByRole('group', { name: 'Sources for this piece' });

  await console.getByRole('switch', { name: 'Writing Assistant' }).click();
  await expect(console.getByRole('switch', { name: 'Writing Assistant' })).toBeChecked();
  await expect(sources).toContainText('No sources named.');
  await expect(question(console)).toHaveAttribute('placeholder', 'Describe the piece you need…');

  await test.step('sources are named, and one thought better of', async () => {
    await sources.getByRole('button', { name: 'Add to context' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add to the Context' });
    await dialog.getByRole('checkbox', { name: 'The Night Ferry', exact: true }).check();
    await dialog.getByRole('checkbox', { name: 'Harbour Papers' }).check();
    await dialog.getByRole('button', { name: 'Add 2' }).click();
    await expect(dialog).toHaveCount(0);
    await sources.getByRole('button', { name: 'Remove The Night Ferry from the context' }).click();
    await expect(sources.getByText('The Night Ferry')).toHaveCount(0);
    await expect(sources.getByText('Harbour Papers')).toBeVisible();
  });

  await ask(console, 'A paragraph about a lamp.');
  await expect(console.getByRole('heading', { name: 'The Lamp' })).toBeVisible();
  expect(JSON.stringify(provider.chatRequests.find(isConsoleTurn)!.messages)).toContain('Harbour Papers');
  await expect(console.getByTitle(/^The mode is settled when a conversation opens/)).toBeVisible();
  const controls = console.getByRole('toolbar', { name: 'Output controls' });

  await test.step('its source is what will be copied and filed', async () => {
    await controls.getByRole('button', { name: 'Source' }).click();
    await expect(console.getByText('# The Lamp It burned *low*.')).toBeVisible();
    await controls.getByRole('button', { name: 'Rendered' }).click();
    await expect(console.getByRole('heading', { name: 'The Lamp' })).toBeVisible();
    const download = page.waitForEvent('download');
    await controls.getByRole('button', { name: 'Download a-fresh-sheet-at-the-writing-desk.md' }).click();
    expect((await download).suggestedFilename()).toBe('a-fresh-sheet-at-the-writing-desk.md');
  });

  const save = page.getByRole('dialog', { name: /to a folder$/ });
  await test.step('it is filed under a name of its own', async () => {
    await controls.getByRole('button', { name: 'Save to a document store' }).click();
    await save.getByRole('combobox', { name: 'Store' }).selectOption({ label: 'Harbour Papers' });
    await save.getByRole('option', { name: 'Top of the store' }).click();
    await save.getByRole('textbox', { name: 'File name' }).fill('lamp.md');
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Filed in Harbour Papers: lamp.md')).toBeVisible();
    await expect(save).toHaveCount(0);
    expect(await stored(instance, shelf, 'lamp.md')).toBe('# The Lamp\n\nIt burned *low*.');
    await expect(console.getByText('Saved to')).toBeVisible();
  });

  await test.step('a second piece takes its place only when told to', async () => {
    await ask(console, 'Brighter, if you please.');
    await expect(controls).toHaveCount(2);
    await expect(question(console)).toBeEditable();
    await controls.last().getByRole('button', { name: 'Save to a document store' }).click();
    await expect(save.getByRole('textbox', { name: 'File name' })).toHaveValue('a-fresh-sheet-at-the-writing-desk-2.md');
    await save.getByRole('combobox', { name: 'Store' }).selectOption({ label: 'Harbour Papers' });
    await save.getByRole('option', { name: 'Top of the store' }).click();
    await save.getByRole('textbox', { name: 'File name' }).fill('lamp.md');
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(save.getByText('A file of that name already sits there.')).toBeVisible();
    expect(await stored(instance, shelf, 'lamp.md')).toContain('*low*');
    await save.getByRole('button', { name: 'Overwrite it' }).click();
    await expect(save).toHaveCount(0);
    expect(await stored(instance, shelf, 'lamp.md')).toBe('# The Lamp\n\nIt burned high.');
  });

  await test.step('the conversation keeps its sources, which may still be changed', async () => {
    await page.reload();
    await expect(sources.getByText('Harbour Papers')).toBeVisible();
    await sources.getByRole('button', { name: 'Remove Harbour Papers from the context' }).click();
    await expect(sources).toContainText('No sources named.');
    await expect(sources.getByRole('button', { name: 'Add to context' })).toBeEnabled();
    await page.reload();
    await expect(sources).toContainText('No sources named.');
    await expect(controls).toHaveCount(2);
  });
});

test('what is written beside a query is notes, not a piece', async ({ page, provider, instance }) => {
  await readyEngine(instance);
  answer(provider, { text: 'First, the ledger.', ...(query('SELECT 1 AS one') as object) } as never, 'The ledger is short.');
  await openConsole(page);
  const console = tab(page);
  await console.getByRole('switch', { name: 'Writing Assistant' }).click();
  await ask(console, 'A line about the ledger.');
  await expect(console.getByRole('toolbar', { name: 'Output controls' })).toHaveCount(1);
  await expect(said(console, 'The ledger is short.')).toBeVisible();
  await expect(console.locator('.qt-console-notes')).toContainText('First, the ledger.');
  await expect(console.locator('.qt-console-output')).toHaveCount(1);
});
