/**
 * The Salon beside everything else (5.0 port, lane L3): a reply that goes on
 * arriving behind another tab, a line sent from another window, words that
 * outlive a reload, a room of several, the composer's own help with typing, a
 * line found by the header's search, and what is done with a picture or with a
 * line's speaker.
 */

import type { Page } from '@playwright/test';

import { expect, recordedDifference, test } from '../support/harness';
import { plainPicture } from '../support/provider-stand-in';
import { PLAYED, VOICED, action, caretAtRest, composer, latch, line, makeChat, openChat, quiet, saved, say, speak, stopButton } from './support';

/** One of the choices under the caret. */
const suggestion = (page: Page, text: string) => page.locator('.qt-typeahead-option').filter({ hasText: text }).first();

const OPENING = 'The kettle is on.';

/** Puts a small picture, `square.png`, with the line being written. */
async function attachSquare(page: Page): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach file', exact: true }).click();
  await (await chooser).setFiles({ name: 'square.png', mimeType: 'image/png', buffer: plainPicture([42, 157, 143]) });
  await expect(page.getByRole('button', { name: /^Remove attachment square/ })).toBeVisible();
}

test('a reply goes on arriving while another tab is in front', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Behind the Curtain');
  const pause = latch();
  speak(provider, OPENING, { text: 'First the soup, and then the scandal.', after: 3, until: pause.settled });
  await openChat(page, chatId, OPENING);
  await say(page, 'Tell me everything.');
  await expect(page.getByText('First the soup')).toBeVisible();

  await page.getByRole('tab', { name: 'Home', exact: true }).click();
  await expect(composer(page)).toBeHidden();
  pause.release();
  await expect
    .poll(async () => {
      const { json } = await instance.api<{ chat: { messages: Array<{ content: string }> } }>(`/api/v1/chats/${chatId}`);
      return json!.chat.messages.some((message) => message.content.includes('and then the scandal'));
    })
    .toBe(true);
  await page.getByRole('tab', { name: 'Behind the Curtain', exact: true }).click();
  await expect(line(page, 'First the soup, and then the scandal.')).toHaveCount(1);
  await quiet(page);
});

test('a line sent in one window is read in the other', async ({ page, context, instance, provider }) => {
  const chatId = await makeChat(instance, 'Two Windows');
  speak(provider, OPENING, 'From the other side of the glass.');
  await openChat(page, chatId, OPENING);
  const other = await context.newPage();
  await openChat(other, chatId, OPENING);
  await say(other, 'Can you hear me?');
  await expect(line(page, 'Can you hear me?')).toHaveCount(1);
  await expect(line(page, 'From the other side of the glass.')).toHaveCount(1);
  await other.close();
});

test('words not sent are there after a reload', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Half a Thought');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await composer(page).click();
  await page.keyboard.type('I have been meaning to');
  await expect.poll(() => page.evaluate((id) => localStorage.getItem(`quilltap-draft-${id}`), chatId)).toBe('I have been meaning to');
  await page.reload();
  await expect(composer(page)).toHaveText('I have been meaning to');
});

test('in a room of several, Stop pauses the room as well', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'A Full Table', ['Inez Marrow']);
  const never = latch();
  speak(provider, OPENING, { text: 'I shall not be brief at all.', after: 3, until: never.settled });
  await openChat(page, chatId, OPENING);
  await say(page, 'Who is next?');
  await expect(page.getByText('I shall not')).toBeVisible();
  await stopButton(page).click();
  await expect(page.getByText('Stopped. The floor is yours, and the room is paused.')).toBeVisible();
  await quiet(page);
  await expect(line(page, 'I shall not')).toHaveCount(1);
  await expect
    .poll(async () => (await instance.api<{ chat: { isPaused: boolean } }>(`/api/v1/chats/${chatId}`)).json!.chat.isPaused)
    .toBe(true);
  never.release();
});

test('the composer completes a name and an emoji, and sets an ellipsis', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Fair Copy');
  speak(provider, OPENING, 'Beautifully put.');
  await openChat(page, chatId, OPENING);
  await composer(page).click();
  // The emoji names are fetched at the first colon.
  await expect(async () => {
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(':umbrella');
    await expect(suggestion(page, 'umbrella')).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('@Perci');
  await expect(suggestion(page, VOICED)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(composer(page)).toContainText(VOICED);
  await page.keyboard.type(' waits... :umbrella');
  await expect(suggestion(page, 'umbrella')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(composer(page)).toContainText('waits…');
  await expect(composer(page)).toContainText(/[☂☔]/);
  await expect(composer(page)).not.toContainText(':umbrella');
});

test('a pointer at rest where the command list opens picks nothing', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Idle Hands');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  const commands = page.locator('.qt-typeahead-option');
  const type = async () => {
    await composer(page).press('ControlOrMeta+a');
    await page.keyboard.type('/attach');
    await expect(commands.nth(0)).toContainText('Attach file');
    await expect(commands.nth(1)).toContainText('Attach from library');
  };
  // The pointer is left where the second command will be when the list opens again.
  // It comes by way of the first: a page's first pointer event tells of no movement.
  await type();
  await commands.nth(0).hover();
  await commands.nth(1).hover();
  await expect(commands.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(commands).toHaveCount(0);
  await type();
  // The browser has seen what lies under the pointer.
  await expect.poll(() => commands.nth(1).evaluate((row) => row.matches(':hover'))).toBe(true);
  await expect(commands.nth(0)).toHaveAttribute('aria-selected', 'true');
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await chooser;
});

test('the header search finds a line in the chat and lights the words', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Emerald Affair');
  await page.clock.install();
  speak(provider, OPENING, 'The emerald was paste all along.');
  await openChat(page, chatId, OPENING);
  await say(page, 'And the emerald?');
  await expect(line(page, 'paste all along')).toBeVisible();
  await caretAtRest(page);
  await page.getByRole('combobox', { name: /Search/ }).or(page.getByPlaceholder(/Search this chat/)).first().click();
  await page.keyboard.type('paste');
  await page.getByRole('option', { name: /paste all along/ }).or(page.getByRole('button', { name: /paste all along/ })).first().click();
  await expect(line(page, 'paste all along')).toHaveClass(/qt-memory-source-highlight/);
});

test('a picture sent with a line is looked at, kept, and deleted', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Photograph');
  await page.clock.install();
  speak(provider, OPENING, 'A handsome square.');
  await openChat(page, chatId, OPENING);
  await attachSquare(page);
  await say(page, 'What do you make of this?');
  const mine = line(page, 'What do you make of this?');
  await expect(mine.getByRole('img', { name: /^square/ })).toBeVisible();
  await expect(line(page, 'A handsome square.')).toBeVisible();
  await caretAtRest(page);
  await saved(mine);

  await action(mine, 'Save image to a photo album').click();
  const album = page.getByRole('dialog', { name: 'Save image to album' });
  await expect(album.getByLabel('Album')).toContainText(`${PLAYED}`);
  await album.getByLabel(/^Caption/).fill('A teal one');
  await album.getByRole('button', { name: 'Save image', exact: true }).click();
  await expect(album).toHaveCount(0);
  await expect(page.getByText(/^Saved to /)).toBeVisible();

  await mine.getByRole('img', { name: /^square/ }).click();
  const viewer = page.getByRole('dialog');
  await expect(viewer.getByRole('img', { name: /^square/ })).toBeVisible();
  await viewer.getByTitle('Delete image').click();
  await page.getByRole('button', { name: 'Delete photo', exact: true }).click();
  await expect(page.getByText('Image deleted')).toBeVisible();
  await expect(mine.getByRole('img', { name: /^square/ })).toHaveCount(0);
});

test.describe('a picture whose line the server has not given back yet', () => {
  recordedDifference('React opens a dialog on the bubble that can never save (web/port/L3/divergences.md, "What a person has written")');

  test('is kept only once its line is saved', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'The Hasty Photograph');
    speak(provider, OPENING, 'A handsome square.');
    await openChat(page, chatId, OPENING);
    await attachSquare(page);
    // The reads that bring the saved line, held back.
    const held = latch();
    await page.route(
      (url) => url.searchParams.get('action') === 'transcript' || url.pathname === `/api/v1/chats/${chatId}`,
      async (route) => {
        await held.settled;
        await route.fallback();
      },
    );
    await say(page, 'What do you make of this?');
    const keep = action(line(page, 'What do you make of this?'), 'Save image to a photo album');
    await expect(keep).toBeDisabled();
    held.release();
    await keep.click();
    const album = page.getByRole('dialog', { name: 'Save image to album' });
    await expect(album.getByLabel('Album')).toContainText(PLAYED);
    await album.getByRole('button', { name: 'Save image', exact: true }).click();
    await expect(page.getByText(/^Saved to /)).toBeVisible();
    await expect(album).toHaveCount(0);
  });
});

test('a line is given to another speaker', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Mistaken Identity');
  speak(provider, OPENING, 'It was I.');
  await openChat(page, chatId, OPENING);
  await say(page, 'Who broke the vase?');
  await expect(line(page, 'It was I.')).toBeVisible();
  await quiet(page);
  await action(line(page, 'It was I.'), 'Re-attribute to a different participant').click();
  const dialog = page.getByRole('dialog', { name: 'Re-attribute Message' });
  await dialog.getByRole('button', { name: new RegExp(PLAYED) }).click();
  await dialog.getByRole('button', { name: 'Re-attribute', exact: true }).click();
  await expect(page.getByText(`Message re-attributed to ${PLAYED}.`)).toBeVisible();
  await expect(line(page, 'It was I.')).toContainText(PLAYED);
});

test('a file from the library is noted by the Librarian', async ({ page, instance, provider }) => {
  const { json } = await instance.api<{ mountPoint: { id: string } }>('/api/v1/mount-points', {
    method: 'POST',
    body: { name: 'The Ledger', mountType: 'database', storeType: 'documents' },
  });
  await instance.api(`/api/v1/mount-points/${json!.mountPoint.id}/files/accounts.md`, {
    method: 'PUT',
    body: { content: '# Accounts\n\nNine shillings owing.' },
  });
  const chatId = await makeChat(instance, 'The Accounts');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await page.getByRole('button', { name: 'Attach file from library', exact: true }).click();
  await page.getByRole('dialog', { name: 'Choose File Source' }).getByRole('button', { name: /The Ledger/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Browse Files — The Ledger' });
  await dialog.getByText('accounts.md').first().click();
  await expect(page.getByText('Attached "accounts.md" — the Librarian has noted it')).toBeVisible();
  await expect(dialog).toHaveCount(0);
});
