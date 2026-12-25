/** Closing a scene from a line of the transcript, and what is left of it there (5.0 port, lane L7). */

import { expect, test } from '../support/harness';
import { OPENING, PLAYED, VOICED, action, keepRecord, line, openNewChat, quiet, say } from './support';

const DRAFT = {
  title: 'Tea is made',
  items: [
    { lead: 'The kettle was put on', text: 'Percival Quoin put the kettle on.', first_line: 1, last_line: 1 },
    { lead: 'The cat was fed', text: 'Nobody could agree who fed the cat.', first_line: 1, last_line: 1 },
  ],
};
const CLOSE = 'Close the scene through here';

test('a scene is closed from a line: the draft is corrected, filed, and marked in the transcript', async ({ page, instance, provider }) => {
  keepRecord(provider, OPENING, DRAFT);
  const chatId = await openNewChat(page, instance, 'Tea at Four');
  await action(line(page, OPENING), CLOSE).click();
  const dialog = page.getByRole('dialog', { name: 'Close the scene' });
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Tea is made');
  await expect(dialog.getByRole('textbox', { name: 'Lead' })).toHaveCount(2);
  await dialog.getByRole('textbox', { name: 'Item text' }).first().fill('Percival Quoin put the kettle on, twice.');
  await expect(dialog.getByRole('group', { name: 'Witnesses' }).first().getByRole('button', { name: VOICED })).toBeVisible();
  await expect(dialog.getByRole('group', { name: 'Witnesses' }).first().getByRole('button', { name: PLAYED })).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove item' }).last().click();
  await expect(dialog.getByRole('textbox', { name: 'Lead' })).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Next: confirm' }).click();
  await expect(dialog.getByText(/1 item goes to the memories of/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Close the scene', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const divider = page.getByRole('separator', { name: 'Scene closed: Tea is made' });
  await expect(divider).toBeVisible();
  await expect(action(line(page, OPENING), CLOSE)).toHaveCount(0);
  const { json } = await instance.api<{ closes: Array<{ title: string; record: Array<{ text: string }> }> }>(`/api/v1/chats/${chatId}?action=scene-closes`);
  expect(json!.closes.map((close) => [close.title, close.record.map(({ text }) => text)])).toEqual([
    ['Tea is made', ['Percival Quoin put the kettle on, twice.']],
  ]);
});

test('the latest close is read from its divider, and struck out', async ({ page, instance, provider }) => {
  keepRecord(provider, OPENING, DRAFT);
  await openNewChat(page, instance, 'Supper at Eight');
  await action(line(page, OPENING), CLOSE).click();
  const dialog = page.getByRole('dialog', { name: 'Close the scene' });
  await dialog.getByRole('button', { name: 'Next: confirm' }).click();
  await dialog.getByRole('button', { name: 'Close the scene', exact: true }).click();
  await page.getByRole('button', { name: 'Scene closed: Tea is made' }).click();
  const record = page.getByRole('dialog', { name: 'Tea is made' });
  await expect(record.getByText('The cat was fed')).toBeVisible();
  // Refused while the witnesses' memories are still being written, so it is asked until it is done.
  await expect(async () => {
    await record.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.getByRole('button', { name: 'Remove close' }).click();
    await expect(page.getByRole('separator', { name: /Scene closed/ })).toHaveCount(0, { timeout: 2000 });
  }).toPass({ timeout: 25_000 });
  await expect(action(line(page, OPENING), CLOSE)).toBeVisible();
});

test('a draft that fails says so, and is asked for again', async ({ page, instance, provider }) => {
  let broken = true;
  keepRecord(provider, OPENING, () => (broken ? { status: 400, message: 'No ink.' } : JSON.stringify(DRAFT)));
  await openNewChat(page, instance, 'Luncheon at One');
  await action(line(page, OPENING), CLOSE).click();
  const dialog = page.getByRole('dialog', { name: 'Close the scene' });
  await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible();
  broken = false;
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Lead' }).first()).toHaveValue('The kettle was put on');
});

test('everything before a line is dismissed', async ({ page, instance, provider }) => {
  keepRecord(provider, OPENING, DRAFT);
  await openNewChat(page, instance, 'Breakfast at Nine');
  await say(page, 'Two sugars, please.');
  await expect(line(page, 'Two sugars, please.')).toBeVisible();
  await quiet(page);
  // Opened afresh, so that the line is the server's: the old React UI offered the button on one whose id the server did
  // not know yet.
  await page.reload();
  await expect(line(page, 'Two sugars, please.')).toBeVisible();
  await action(line(page, 'Two sugars, please.'), 'Dismiss everything before here').click();
  await page.getByRole('button', { name: 'Dismiss earlier messages' }).click();
  await expect(page.getByRole('separator', { name: 'Dismissed' })).toBeVisible();
  await expect(action(line(page, 'Two sugars, please.'), CLOSE)).toBeVisible();
});

test('each close stands where it ended, whether the notices are on the Call Board or in the column', async ({ page, instance, provider }) => {
  keepRecord(provider, OPENING, DRAFT);
  await page.setViewportSize({ width: 1400, height: 1000 });
  const chatId = await openNewChat(page, instance, 'Elevenses');
  type Line = { id: string; role: string; content: string; systemSender?: string | null; participantId?: string | null };
  const lines = async () => (await instance.api<{ chat: { messages: Line[] } }>(`/api/v1/chats/${chatId}`)).json!.chat.messages;
  const dismiss = (throughMessageId: string, title: string) =>
    instance.api(`/api/v1/chats/${chatId}?action=scene-close`, { method: 'POST', body: { throughMessageId, title, dismiss: true, items: [] } });
  const before = await lines();
  const spoken = before.findIndex((one) => one.content === OPENING);
  await dismiss(before[spoken - 1].id, 'Arrivals');
  await dismiss(before[spoken].id, 'The kettle');
  // The Librarian has said so, and nobody has spoken since.
  await dismiss((await lines()).at(-1)!.id, 'Afterwards');

  const tops = async () => {
    const top = async (name: string | RegExp) => (await page.getByRole('separator', { name }).boundingBox())!.y;
    return [await top('Dismissed: Arrivals'), (await line(page, OPENING).boundingBox())!.y, await top('Dismissed: The kettle'), await top('Dismissed: Afterwards')];
  };
  const inOrder = async () => {
    for (const name of ['Arrivals', 'The kettle', 'Afterwards']) await expect(page.getByRole('separator', { name: `Dismissed: ${name}` })).toHaveCount(1);
    // The rows are measured, and settle, after they are drawn.
    await expect.poll(async () => { const all = await tops(); return all.every((y, at) => at === 0 || y > all[at - 1]); }).toBe(true);
  };
  await page.reload();
  await expect(page.locator('.qt-call-board-header')).toBeVisible();
  await inOrder();
  await page.setViewportSize({ width: 860, height: 1000 });
  await expect(page.locator('.qt-call-board-header')).toHaveCount(0);
  await expect(page.locator('.qt-chat-announcement-group').first()).toBeVisible();
  await inOrder();
});

test('the inspector shows what was asked of the model, from the toolbar and from a line', async ({ page, instance, provider }) => {
  keepRecord(provider, OPENING, DRAFT);
  await openNewChat(page, instance, 'A Look Behind the Curtain');
  await page.getByRole('button', { name: 'Toggle LLM Inspector' }).click();
  const panel = page.getByRole('dialog', { name: /Inspector/ });
  await expect(panel.getByText('stand-in-chat').first()).toBeVisible();
  await panel.getByRole('button', { name: /Close/ }).first().click();
  await expect(panel).not.toBeInViewport();
  await action(line(page, OPENING), 'View LLM request/response logs').click();
  await expect(panel).toBeInViewport();
});
