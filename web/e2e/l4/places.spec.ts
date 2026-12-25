/**
 * What stands in the composer's place, and the drawer itself (5.0 port, lane
 * L4): a chat where the operator plays nobody, an autonomous room, the
 * drawer's sections and width, and the drawer in a narrow window.
 */

import { expect, test } from '../support/harness';
import { card, composer, drawer, kept, latch, line, makeChat, makeRoom, mode, openChat, openDrawer, openSection, PLAYED, say, speak, THIRD, VOICED } from './support';

const OPENING = 'The kettle is on.';

test('a chat with no seat for the operator offers them one', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Empty Chair');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await composer(page).click();
  await page.keyboard.type('Half a thought');
  await openDrawer(page);
  await card(page, PLAYED).getByRole('combobox', { name: `Connection profile for ${PLAYED}` }).selectOption({ index: 2 });
  const notice = page.getByRole('note').filter({ hasText: 'You have not taken a seat at this table' });
  await expect(notice).toBeVisible();
  await expect(composer(page)).toHaveCount(0);

  await notice.getByRole('button', { name: 'Add a character you play' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add Character to Chat' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await notice.getByRole('combobox', { name: 'Character to take over' }).selectOption(VOICED);
  await notice.getByRole('button', { name: 'Take over a character' }).click();
  await expect(notice).toBeHidden();
  await expect(composer(page)).toHaveText('Half a thought');
  await expect(page.getByRole('img', { name: `Speaking as ${VOICED}` })).toBeVisible();
});

test('an autonomous room has its controls where the composer would be, until the operator steps in', async ({ page, instance, provider }) => {
  speak(provider, 'And another thing.');
  const chatId = await makeRoom(instance, 'The Night Shift');
  await page.goto(`/workspace?open=salon&chatId=${chatId}`);
  const notice = page.getByRole('note').filter({ hasText: 'An autonomous room — the company converses without you' });
  // A room made this way sets off by itself.
  await expect(notice.getByText('Running', { exact: true })).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  await expect(line(page, 'And another thing.').first()).toBeVisible();
  await notice.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(notice.getByText('Stopped', { exact: true })).toBeVisible();
  await expect(notice).toContainText('Stopped by your hand.');

  await notice.getByRole('button', { name: 'Edit Enclave' }).click();
  const enclave = page.getByRole('dialog', { name: 'Edit Enclave' });
  await expect(enclave).toBeVisible();
  await enclave.getByRole('button', { name: 'Cancel' }).click();
  await notice.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(notice.getByText('Running', { exact: true })).toBeVisible();
  await notice.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(notice.getByText('Stopped', { exact: true })).toBeVisible();

  await notice.getByRole('combobox', { name: 'Character to take over' }).selectOption(THIRD);
  await notice.getByRole('button', { name: 'Take over a character' }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText(`Taking ${THIRD} makes this room an ordinary chat, permanently.`);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(notice).toBeVisible();
  expect((await kept(instance, chatId)).chatType).toBe('autonomous');

  await notice.getByRole('button', { name: 'Take over a character' }).click();
  await ask.getByRole('button', { name: 'Make it an ordinary chat' }).click();
  await expect(composer(page)).toBeVisible();
  await expect.poll(async () => (await kept(instance, chatId)).chatType).toBe('salon');
});

test('the drawer keeps the chat’s settings, and says where an inherited one comes from', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'House Rules');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await openSection(page, 'Visibility');
  const thinking = drawer(page).getByRole('combobox', { name: 'Thinking' });
  await expect(thinking.getByRole('option').first()).toHaveText(/^Inherit \((show|hide), /);
  await thinking.selectOption('Show');
  await expect.poll(async () => (await kept(instance, chatId)).showThinking).toBe(true);
  await drawer(page).getByRole('switch', { name: 'Shared Vaults' }).click();
  await expect(drawer(page).getByRole('switch', { name: 'Shared Vaults' })).toBeChecked();
  await expect.poll(async () => (await kept(instance, chatId)).allowCrossCharacterVaultReads).toBe(true);

  await openSection(page, 'Chat');
  await drawer(page).getByRole('combobox', { name: /The Concierge/ }).selectOption('Unmoderated');
  await expect(page.getByText('The uncensored door stands open', { exact: true })).toBeVisible();
  await expect.poll(async () => (await kept(instance, chatId)).conciergeState).toBe('unmoderated');
  await drawer(page).getByRole('combobox', { name: /The Story’s Clock/ }).selectOption('Story time');
  await expect(drawer(page).getByText(/The tale keeps its own hours/)).toBeVisible();

  await openSection(page, 'Organize');
  const [file] = await Promise.all([page.waitForEvent('download'), drawer(page).getByRole('button', { name: 'Export Markdown' }).click()]);
  expect(file.suggestedFilename()).toMatch(/House.Rules.*\.md$/i);
});

test.describe('a slow read', () => {
  test('what a person sets holds against a slower read of the chat', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'Slow Post');
    speak(provider, OPENING, 'Quite so.');
    await openChat(page, chatId, OPENING);
    await openDrawer(page);
    // Once the line has gone, the server answers the next read at once, and the answer is a long time on the way. Those after it wait their turn.
    const held = latch();
    const later = latch();
    let reads = 0;
    let arrived = false;
    let sent = false;
    page.on('request', (request) => (sent ||= request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/messages'));
    await page.route((url) => url.pathname === `/api/v1/chats/${chatId}` && !url.search, async (route) => {
      if (route.request().method() !== 'GET' || !sent) return route.continue();
      reads += 1;
      if (reads > 1) {
        await later.settled;
        return route.continue();
      }
      const response = await route.fetch();
      arrived = true;
      await held.settled;
      await route.fulfill({ response });
    });
    await say(page, 'Any letters?');
    await expect(line(page, 'Quite so.')).toBeVisible();
    await expect.poll(() => arrived).toBe(true);
    await page.getByRole('button', { name: 'Switch to composition mode', exact: true }).click();
    await mode(page, 'Manual').click();
    await expect.poll(async () => { const chat = await kept(instance, chatId); return [chat.documentEditingMode, chat.isPaused]; }).toEqual([true, true]);
    const answered = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/chats/${chatId}` && response.request().method() === 'GET');
    held.release();
    await (await answered).finished();
    await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
    await expect(page.getByRole('button', { name: /^Bold/ })).toBeVisible();
    await expect(mode(page, 'Manual')).toBeChecked();
    later.release();
    await expect.poll(() => reads).toBeGreaterThan(1);
    await expect(page.getByRole('button', { name: /^Bold/ })).toBeVisible();
    await expect(mode(page, 'Manual')).toBeChecked();
  });
});

test('the sidebar is there from the first drawing of a chat, however late the code comes, and moves no line aside', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Prompt Curtain');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  // What is on the page in the first frame that shows a line, kept where the test can read it.
  await page.addInitScript(() => {
    const look = () => {
      if (!document.querySelector('.qt-chat-message-row')) return requestAnimationFrame(look);
      document.documentElement.dataset['firstDrawn'] = document.querySelector('.qt-chat-sidebar-collapsed') ? 'with the sidebar' : 'without it';
    };
    requestAnimationFrame(look);
  });
  await page.route(/\.js$/, async (route) => {
    await new Promise((later) => setTimeout(later, 200));
    await route.continue().catch(() => {});
  });
  await page.reload();
  await expect(line(page, OPENING)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dataset['firstDrawn'])).toBe('with the sidebar');
});

test('the drawer is made wider, and stays so', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Elbow Room');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  const width = async () => Math.round((await drawer(page).boundingBox())?.width ?? 0);
  await expect.poll(width).toBe(288);
  const edge = page.getByRole('separator', { name: 'Resize chat sidebar' });
  const box = (await edge.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 100, box.y + 300, { steps: 4 });
  await page.mouse.up();
  // The pointer rests on whole pixels, the edge's middle need not.
  await expect.poll(async () => Math.abs((await width()) - 388)).toBeLessThanOrEqual(1);
  const dragged = await width();
  await edge.focus();
  // The end of the opening turn gives the composer the caret, but not out of a hand on the edge (#988).
  await expect(edge).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect.poll(width).toBe(dragged - 16);
  await page.reload();
  await expect(drawer(page)).toBeVisible();
  await expect.poll(width).toBe(dragged - 16);
});

test.describe('in a narrow window', () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test('the drawer opens from the toolbar, over the chat, and a press outside puts it away', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'By Telephone');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await expect(page.getByRole('button', { name: 'Expand chat sidebar' })).toHaveCount(0);
    const button = page.getByRole('button', { name: 'Participants', exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(card(page, VOICED)).toBeVisible();
    await expect.poll(async () => Math.round((await drawer(page).boundingBox())?.width ?? 0)).toBe(390);
    await button.click();
    await expect(drawer(page)).toHaveCount(0);
    await button.click();
    await expect(drawer(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveCount(0);
  });
});

test('the portrait of a speaker with no picture stands clear of the composer’s tools', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Elbow Room');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  const portrait = page.getByRole('img', { name: /^Speaking as / });
  await expect(portrait).toBeVisible();
  // The first column of tools, top to bottom.
  for (const name of ['Insert announcement', 'Attach file from library', 'Attach file']) {
    const tool = page.getByRole('button', { name, exact: true });
    await expect(tool).toBeVisible();
    await expect
      .poll(async () => {
        const [face, button] = await Promise.all([portrait.boundingBox(), tool.boundingBox()]);
        return face && button ? Math.round(button.x - (face.x + face.width)) : null;
      })
      .toBeGreaterThanOrEqual(0);
  }
});
