/**
 * The Brahma Console, as a person uses it (5.0 port, lane L26): ask, see what
 * was looked up, come back to it, attach a file, and consult the floating
 * Console over a dialog.
 */

import { expect, test } from '../support/harness';
import { plainPicture } from '../support/provider-stand-in';
import { latch } from '../l3/support';
import { answer, ask, drawn, floating, isConsoleTurn, openConsole, query, question, readyEngine, said, tab, textFile } from './support';

test('the Console answers, and the conversation is kept, listed and deleted', async ({ page, provider, instance }) => {
  await readyEngine(instance);
  answer(provider, 'There are **three** ledgers.', 'The oldest is green.');
  await openConsole(page);
  const console = tab(page);
  await expect(console.getByText('No prior conversations. Pose a question below to open a fresh line to the engine.')).toBeVisible();
  await expect(console.getByRole('button', { name: 'OpenAI-Compatible - stand-in-chat' })).toBeVisible();
  await ask(console, 'How many ledgers are there?');

  await expect(said(console, 'There are three ledgers.')).toBeVisible();
  await expect(said(console, 'How many ledgers are there?')).toBeVisible();
  await expect(question(console)).toBeFocused();
  await expect(question(console)).toHaveValue('');
  await expect(console.getByRole('switch', { name: 'Writing Assistant' })).toHaveCount(0);

  await test.step('it remembers what was said', async () => {
    await ask(console, 'And the oldest?');
    await expect(said(console, 'The oldest is green.')).toBeVisible();
    const turns = provider.chatRequests.filter(isConsoleTurn);
    expect(turns).toHaveLength(2);
    expect(JSON.stringify(turns[1].messages)).toContain('There are **three** ledgers.');
  });

  await test.step('it is there after a reload, and among the past ones', async () => {
    await page.reload();
    await expect(said(console, 'The oldest is green.')).toBeVisible();
    await console.getByRole('button', { name: 'Past conversations' }).click();
    await expect(console.getByText('Recent Console Conversations')).toBeVisible();
    await expect(question(console)).toBeFocused();
    await console.getByRole('button', { name: 'A Fresh Audience at the Console', exact: true }).click();
    await expect(said(console, 'There are three ledgers.')).toBeVisible();
  });

  await test.step('and deleted', async () => {
    await console.getByRole('button', { name: 'New conversation' }).click();
    await console.getByRole('button', { name: 'Delete A Fresh Audience at the Console' }).click();
    await expect(console.getByText(/^No prior conversations/)).toBeVisible();
  });
});

test('what the engine looked up is shown, with the reason when a query fails', async ({ page, provider, instance }) => {
  await readyEngine(instance);
  const held = latch();
  answer(provider, query("SELECT 'Lamplight' AS title, NULL AS shelf, 7 AS pages"), query('SELECT total FROM nowhere'), {
    text: 'Seven pages, on no shelf.',
    after: 2,
    until: held.settled,
  });
  await openConsole(page);
  const console = tab(page);
  await ask(console, 'How long is Lamplight?');

  // Each disclosure is a group; the card's own line says what was asked and how it went.
  const found = console.getByRole('group').filter({ hasText: 'Lamplight' }).first();
  const failed = console.getByRole('group').filter({ hasText: 'nowhere' }).first();
  const seeBoth = async () => {
    await expect(found).toContainText('1 row');
    await expect(failed).toContainText('Failed');
    await found.getByText('Ran SQL').click();
    await expect(found.getByRole('columnheader')).toHaveText(['title', 'shelf', 'pages']);
    await expect(found.getByRole('cell')).toHaveText(['Lamplight', 'NULL', '7']);
    await failed.getByText('Ran SQL').click();
    await expect(failed).toContainText('no such table: nowhere');
    await expect(failed).not.toContainText(instance.dataDir);
  };
  await test.step('while the answer is still being written', async () => {
    await expect(said(console, 'Seven pages,')).toBeVisible();
    await seeBoth();
  });
  held.release();
  await expect(said(console, 'Seven pages, on no shelf.')).toBeVisible();
  await expect(question(console)).toBeEditable();
  await test.step('and in the conversation it leaves', async () => {
    await page.reload();
    await expect(said(console, 'Seven pages, on no shelf.')).toBeVisible();
    await seeBoth();
  });
});

test('a file and a picture go with a question, and leave with the conversation', async ({ page, provider, instance }) => {
  await readyEngine(instance);
  answer(provider, 'Rain, by the look of it.');
  await openConsole(page);
  const console = tab(page);
  const waiting = console.getByRole('list', { name: 'Attachments to send' });

  const chooser = page.waitForEvent('filechooser');
  await console.getByRole('button', { name: 'Attach files' }).click();
  await (await chooser).setFiles([
    textFile('forecast.txt', 'Rain by four, from the west.'),
    textFile('mistake.txt', 'Not this one.'),
    { name: 'sky.png', mimeType: 'image/png', buffer: plainPicture([120, 130, 150]) },
  ]);
  await expect(waiting.getByRole('listitem')).toHaveCount(3);
  await expect(waiting.getByText('Uploading…')).toHaveCount(0);
  // The picture's own thumbnail, not a broken one (#844).
  await expect.poll(() => drawn(waiting)).toBe(true);
  await console.getByRole('button', { name: 'Remove mistake.txt' }).click();
  await ask(console, 'What does it say?');

  await expect(said(console, 'Rain, by the look of it.')).toBeVisible();
  await expect(waiting).toHaveCount(0);
  const sent = console.getByRole('list', { name: 'Attachments', exact: true });
  await expect(sent.getByRole('link', { name: 'forecast.txt' })).toBeVisible();
  await expect(console.getByText('mistake.txt')).toHaveCount(0);
  expect(JSON.stringify(provider.chatRequests.filter(isConsoleTurn).at(-1)!.messages)).toContain('Rain by four, from the west.');

  await test.step('the picture opens full size', async () => {
    await sent.getByRole('button', { name: /^View sky/ }).click();
    const viewer = page.getByRole('dialog', { name: /sky/ });
    await expect(viewer.getByRole('img', { name: /sky/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
  });

  await test.step('deleting asks first, for the files go too', async () => {
    await console.getByRole('button', { name: 'Past conversations' }).click();
    const remove = console.getByRole('button', { name: 'Delete A Fresh Audience at the Console' });
    await remove.click();
    const sure = page.getByRole('alertdialog', { name: 'Delete this conversation?' });
    await expect(sure).toContainText('carries 2 attached files, kept in the Brahma folder of Quilltap General.');
    await sure.getByRole('button', { name: 'Cancel' }).click();
    await expect(remove).toHaveCount(1);
    await remove.click();
    await sure.getByRole('button', { name: 'Delete conversation' }).click();
    await expect(console.getByText(/^No prior conversations/)).toBeVisible();
    await expect(sure).toHaveCount(0);
  });
});

test('the floating Console is there over a dialog, keeps its place, and is apart from the tab', async ({ page, provider, instance }) => {
  await readyEngine(instance);
  const held = latch();
  answer(provider, { text: 'A brass key, I should think.', after: 2, until: held.settled });
  await page.goto('/workspace');
  // Any dialog of the page's will do.
  await expect(page.getByRole('button', { name: 'Open the Brahma Console' })).toBeVisible();
  await page.keyboard.press('Shift+?');
  const form = page.getByRole('dialog', { name: /shortcuts/i });
  await expect(form).toBeVisible();

  await page.getByRole('button', { name: 'Open the Brahma Console' }).click();
  const console = floating(page);
  await expect(console).toBeVisible();
  await ask(console, 'What opens the cabinet?');
  await expect(said(console, 'A brass')).toBeVisible();

  await test.step('hidden, its answer still arrives, and the dialog beneath is as it was', async () => {
    await page.getByRole('button', { name: 'Hide the Brahma Console' }).click();
    await expect(console).toBeHidden();
    await expect(form).toBeVisible();
    held.release();
    await page.getByRole('button', { name: 'Open the Brahma Console' }).click();
    await expect(said(console, 'A brass key, I should think.')).toBeVisible();
    await console.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(console).toBeHidden();
    await expect(form).toBeVisible();
  });

  await openConsole(page);
  await expect(tab(page).getByText('Recent Console Conversations')).toBeVisible();
  await page.getByRole('button', { name: 'Open the Brahma Console' }).click();
  await expect(said(console, 'What opens the cabinet?')).toBeVisible();
});

test('a long answer is read from its end, in the tab and in the floating Console opened again', async ({ page, provider, instance }) => {
  await readyEngine(instance);
  answer(provider, `${Array.from({ length: 40 }, (_, line) => `Entry ${line + 1}.`).join('\n\n')}\n\nThat is the last of them.`);
  await openConsole(page);
  await ask(tab(page), 'Read me the ledger.');
  await expect(said(tab(page), 'That is the last of them.')).toBeInViewport();
  await page.getByRole('button', { name: 'Open the Brahma Console' }).click();
  const console = floating(page);
  await console.getByRole('button', { name: 'A Fresh Audience at the Console', exact: true }).click();
  await expect(said(console, 'That is the last of them.')).toBeInViewport();
  await console.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(console).toBeHidden();
  await page.getByRole('button', { name: 'Open the Brahma Console' }).click();
  await expect(said(console, 'That is the last of them.')).toBeInViewport();
});

test('a conversation goes on with another engine', async ({ page, provider, instance }) => {
  await readyEngine(instance);
  answer(provider, 'Good evening.');
  const { json } = await instance.api<{ profile: { id: string } }>('/api/v1/connection-profiles', {
    method: 'POST',
    body: { name: 'The small engine', provider: 'OPENAI_COMPATIBLE', modelName: 'stand-in-chat-small', baseUrl: provider.baseUrl, maxContext: 200_000 },
  });
  expect(json?.profile.id).toBeTruthy();
  await openConsole(page);
  const console = tab(page);
  await ask(console, 'Who is there?');
  await expect(said(console, 'Good evening.')).toBeVisible();

  await console.getByRole('button', { name: 'OpenAI-Compatible - stand-in-chat' }).click();
  await console.getByRole('option', { name: /The small engine/ }).click();
  await expect(console.getByRole('listbox')).toHaveCount(0);
  await expect(console.getByRole('button', { name: 'The small engine' })).toBeVisible();
  await ask(console, 'And now?');
  await expect.poll(() => provider.chatRequests.filter(isConsoleTurn).at(-1)?.model).toBe('stand-in-chat-small');
  await page.reload();
  await expect(console.getByRole('button', { name: 'The small engine' })).toBeVisible();
});

test('what was written when Quilltap is locked is kept', async ({ page, provider, instance }) => {
  await readyEngine(instance);
  const held = latch();
  answer(provider, { text: 'The first half, and the second.', after: 3, until: held.settled });
  await openConsole(page);
  await ask(tab(page), 'Tell me all of it.');
  await expect(said(tab(page), 'The first half,')).toBeVisible();
  await instance.lock();
  held.release();
  await instance.unlock();
  await page.goto('/workspace?open=brahma');
  await expect(said(tab(page), 'Tell me all of it.')).toBeVisible();
  await expect(said(tab(page), 'The first half,')).toHaveText('The first half,');
  await expect(question(tab(page))).toBeEditable();
});
