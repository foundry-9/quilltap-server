/**
 * A long chat (5.0 port, lane L3): only the lines near the view are in the
 * page, so opening at the newest, going back to the newest, finding an early
 * line and reading while somebody speaks each have to be got right.
 */

import { expect, test } from '../support/harness';
import type { Instance } from '../support/instance';
import { composer, latch, line, quiet, say, speak } from './support';

const LINES = 240;

/** A chat of many lines, brought in from another program's file. */
async function importLongChat(instance: Instance, title: string): Promise<string> {
  const { json: profiles } = await instance.api<{ profiles: Array<{ id: string }> }>('/api/v1/connection-profiles');
  const connectionProfileId = profiles!.profiles[0].id;
  const messages = Array.from({ length: LINES }, (_, index) => ({
    name: index % 2 ? 'Percival Quoin' : 'Ada Thimble',
    is_user: index % 2 === 0,
    is_name: true,
    send_date: Date.UTC(2026, 9, 1, 9, index),
    mes: `Entry ${index + 1} of the log. ${'The tide came in and went out again. '.repeat(1 + (index % 5))}`,
  }));
  const { json } = await instance.api<{ id: string }>('/api/v1/chats?action=import', {
    method: 'POST',
    body: {
      title,
      chatData: { messages },
      defaultConnectionProfileId: connectionProfileId,
      createMemories: false,
      mappings: [
        { speakerName: 'Ada Thimble', isUser: true, mappingType: 'create_character', entityName: 'Ada Thimble', controlledBy: 'user' },
        { speakerName: 'Percival Quoin', isUser: false, mappingType: 'create_character', entityName: 'Percival Quoin', connectionProfileId, controlledBy: 'llm' },
      ],
    },
  });
  return json!.id;
}

test('a long chat opens at its newest line, and is read from there', async ({ page, instance, provider }) => {
  const chatId = await importLongChat(instance, 'The Tide Log');
  await page.goto(`/workspace?open=salon&chatId=${chatId}`);
  const newest = line(page, `Entry ${LINES} of the log.`);
  await expect(newest).toBeInViewport();
  // Far fewer lines are in the page than in the chat.
  expect(await page.locator('.qt-chat-message-row').count()).toBeLessThan(60);

  // Reading back, a reply does not pull the page down; the button does.
  const back = page.getByRole('button', { name: 'Jump to latest message' });
  await newest.hover();
  // The first scroll to the end comes once the rows have settled, and undoes a turn of the wheel before it.
  await expect(async () => {
    await page.mouse.wheel(0, -6000);
    await expect(back).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(newest).not.toBeInViewport();
  await back.click();
  await expect(newest).toBeInViewport();
  await expect(back).toHaveCount(0);

  // A line sent goes to the end, and the reply is followed as it grows.
  const pause = latch();
  speak(provider, { text: `Noted, at length. ${'The log is in order. '.repeat(120)}The end.`, after: 40, until: pause.settled });
  await say(page, 'Is the log in order?');
  await expect(line(page, 'Is the log in order?')).toBeInViewport();
  await expect(page.getByText('Noted, at length.')).toBeVisible();
  pause.release();
  await quiet(page);
  await expect(line(page, 'Noted, at length.')).toHaveCount(1);
  await expect(composer(page)).toBeFocused();
});

test('an early line of a long chat is found by a search', async ({ page, instance }) => {
  const chatId = await importLongChat(instance, 'The Other Tide Log');
  await page.goto(`/workspace?open=salon&chatId=${chatId}`);
  await expect(line(page, `Entry ${LINES} of the log.`)).toBeInViewport();
  await expect(line(page, 'Entry 37 of the log.')).toHaveCount(0);
  await page.getByPlaceholder(/Search this chat/).click();
  await page.keyboard.type('Entry 37 of');
  await page.getByRole('option', { name: /Entry 37 of/ }).or(page.getByRole('button', { name: /Entry 37 of/ })).first().click();
  await expect(line(page, 'Entry 37 of the log.')).toBeInViewport();
});
