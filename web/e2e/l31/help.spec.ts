/**
 * Help, as a person uses it (5.0 port, lane L31): search the Guide, open a
 * topic, follow its links, open the page a help button names, and ask a help
 * character.
 */

import { expect, test } from '../support/harness';
import { answer, ask, help, helper, helpTab, isHelpTurn, makeHelper, openHelp, openHelpHere, pageTitle, pastChats, pointTo, question, readyModel, said, topic } from './support';

test('the Guide is searched, a topic opened, and Back returns to where one was', async ({ page }) => {
  await openHelp(page);
  await expect(helpTab(page, 'Guide')).toHaveAttribute('aria-selected', 'true');
  await expect(help(page).getByText('Welcome to Quilltap')).toBeVisible();
  // The category of the page in front is open.
  await expect(topic(page, 'Homepage')).toBeVisible();

  const search = help(page).getByRole('textbox', { name: 'Search help topics' });
  await search.fill('keyboard shortcuts');
  await expect(topic(page, 'Keyboard Shortcuts')).toBeVisible();
  await expect(help(page).getByText('Welcome to Quilltap')).toBeHidden();

  const dialogs = 'Dialogs, Confirmations and Messages';
  await test.step('words found in a page’s text bring it too, with where they were', async () => {
    await search.fill('zzqx');
    await expect(help(page).getByText('No topics match “zzqx”')).toBeVisible();
    await search.fill('Keep editing');
    await expect(topic(page, dialogs)).toContainText('Keep editing');
  });

  await topic(page, dialogs).click();
  await expect(pageTitle(page, dialogs)).toBeVisible();
  await expect(help(page).getByRole('heading', { name: 'Related Pages' })).toBeAttached();
  await expect(help(page).getByRole('heading', { name: 'In-Chat Navigation' })).toHaveCount(0);
  const back = help(page).getByRole('button', { name: 'Getting Started', exact: true });

  await test.step('a link to another page turns to it, and Back comes back to the same place', async () => {
    const link = help(page).getByRole('button', { name: 'Character System Prompts', exact: true });
    await link.scrollIntoViewIfNeeded();
    const height = async () => Math.round((await link.boundingBox())?.y ?? -1);
    const left = await height();
    await expect(pageTitle(page, dialogs)).not.toBeInViewport();
    await link.click();
    await expect(pageTitle(page, /System Prompts/)).toBeInViewport();
    await help(page).getByRole('button', { name: 'Characters (Aurora)', exact: true }).click();
    await expect(link).toBeInViewport();
    await expect.poll(async () => Math.abs((await height()) - left)).toBeLessThan(3);
  });

  await back.click();
  await expect(search).toHaveValue('Keep editing');
  await help(page).getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
});

test('a help button opens its page, and the page opens its screen', async ({ page }) => {
  await page.goto('/workspace?open=aurora');
  const button = page.getByRole('button', { name: 'Help: Characters', exact: true });
  await button.click();
  await expect(pageTitle(page)).toBeVisible();
  const title = await pageTitle(page).textContent();

  await test.step('asked for again, it is there again', async () => {
    await help(page).getByRole('button', { name: 'Characters (Aurora)', exact: true }).click();
    await expect(pageTitle(page)).toBeHidden();
    await helpTab(page, 'Ask').click();
    await help(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(help(page)).toBeHidden();
    await expect(button).toBeFocused();
    await button.click();
    await expect(pageTitle(page)).toHaveText(title!);
  });

  await page.goto('/workspace');
  await openHelpHere(page);
  await help(page).getByRole('textbox', { name: 'Search help topics' }).fill('Projects Overview');
  await topic(page, 'Projects Overview').first().click();
  await help(page).getByRole('button', { name: 'Open this page in Quilltap' }).click();
  await expect(page.getByRole('tab', { name: 'Projects · Prospero', exact: true })).toBeVisible();
  await expect(help(page)).toBeVisible();
});

test('a help character answers, and the conversation is kept, listed and deleted', async ({ page, provider, instance }) => {
  await readyModel(instance);
  answer(provider, 'Look under **Studio**, in the rail.', 'And the prompts are beside it.');
  await openHelp(page);
  await helpTab(page, 'Ask').click();
  await expect(helper(page, 'Lorian')).toBeVisible();
  await ask(page, 'Where are the themes?');

  const first = said(page, 'Look under Studio, in the rail.');
  const second = said(page, 'And the prompts are beside it.');
  await expect(first).toBeVisible();
  await expect(said(page, 'Where are the themes?')).toBeVisible();
  await expect(help(page).getByText('Lorian', { exact: true })).toBeVisible();
  await expect(question(page)).toBeFocused();
  expect(provider.chatRequests.filter(isHelpTurn)).toHaveLength(1);

  await ask(page, 'And the prompts?');
  await expect(second).toBeVisible();
  await expect(first).toHaveCount(1);

  await test.step('it is among the recent ones', async () => {
    await help(page).getByRole('button', { name: 'New help chat' }).click();
    await help(page).getByRole('button', { name: 'Close', exact: true }).click();
    await page.reload();
    await openHelpHere(page);
    await expect(helpTab(page, 'Ask')).toHaveAttribute('aria-selected', 'true');
    const title = (await pastChats(page).getAttribute('aria-label'))!.replace('Delete conversation ', '');
    await help(page).getByRole('button', { name: title, exact: true }).click();
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();
  });

  await test.step('and goes when its deletion is confirmed', async () => {
    await help(page).getByRole('button', { name: 'New help chat' }).click();
    await pastChats(page).click();
    const sure = help(page).getByRole('alertdialog', { name: 'Delete this conversation?' });
    await sure.getByRole('button', { name: 'Cancel' }).click();
    await expect(pastChats(page)).toHaveCount(1);
    await pastChats(page).click();
    await sure.getByRole('button', { name: 'Delete conversation' }).click();
    await expect(pastChats(page)).toHaveCount(0);
  });
});

test('a long answer is read from its end, and so is the one after it', async ({ page, provider, instance }) => {
  await readyModel(instance);
  const long = (end: string) => `${Array.from({ length: 40 }, (_, line) => `Step ${line + 1}.`).join('\n\n')}\n\n${end}`;
  answer(provider, long('That is the last step.'), long('And that is all of it.'));
  await openHelp(page);
  await helpTab(page, 'Ask').click();
  await expect(helper(page, 'Lorian')).toBeVisible();
  await ask(page, 'How is it done?');
  // Once the box may be typed in again, the answer is the stored one, drawn afresh.
  await expect(question(page)).toBeEditable();
  await expect(said(page, 'That is the last step.')).toBeInViewport({ ratio: 1 });
  await ask(page, 'And after that?');
  await expect(question(page)).toBeEditable();
  await expect(said(page, 'And that is all of it.')).toBeInViewport({ ratio: 1 });
});

test('a page a character points to is opened, once it is known which', async ({ page, instance }) => {
  await makeHelper(instance, 'Barnaby Quill');
  await pointTo(page, '/aurora/:id?section=prompts', [
    { url: '/aurora/:id?section=prompts', title: 'Prompts' },
    { url: '/calliope', title: 'The Atelier' },
  ]);
  await openHelp(page);
  await helpTab(page, 'Ask').click();
  await ask(page, 'Where are the prompts?');

  const offered = help(page).getByRole('button', { name: 'Characters → Prompts' });
  await expect(offered).toBeVisible();
  // What its searches found, without the page it offered outright.
  await expect(help(page).getByText('Related pages')).toBeVisible();
  await expect(help(page).getByRole('button', { name: 'The Atelier' })).toBeVisible();
  await expect(help(page).getByRole('button', { name: 'Prompts', exact: true })).toHaveCount(0);
  await offered.click();
  await expect(help(page).getByText('Select a Character')).toBeVisible();
  await help(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(help(page).getByText('Select a Character')).toBeHidden();
  await offered.click();
  await help(page).getByRole('button', { name: 'Barnaby Quill', exact: true }).click();
  await expect(help(page).getByText('Select a Character')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Barnaby Quill' }).first()).toBeVisible();
});

test('a refusal is said beside the question, and an unsent question outlives the window', async ({ page, provider, instance }) => {
  await readyModel(instance);
  answer(provider, { status: 400, message: 'The stand-in declines.' });
  await openHelp(page);
  await helpTab(page, 'Ask').click();
  await ask(page, 'Will you answer?');
  await expect(help(page).getByText('The stand-in declines.')).toBeVisible();
  await expect(said(page, 'Will you answer?')).toHaveCount(1);

  await question(page).fill('Then who will');
  await help(page).getByRole('button', { name: 'Close', exact: true }).click();
  await openHelpHere(page);
  await expect(question(page)).toHaveValue('Then who will');
});
