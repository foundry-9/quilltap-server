/**
 * Where a reader of a long chat is, and stays (5.0 port, lane L3): at the end,
 * or at the line they were reading, whatever changes size round them. Measured
 * in pixels, and polled: rows go on being drawn for a moment after a change.
 */

import type { JSHandle, Page } from '@playwright/test';

import { expect, recordedDifference, test, type Instance } from '../support/harness';
import { announce, notice } from '../l5/support';
import { button, makeStore, writeFile } from '../l8/documents';
import { LINES, importLongChat } from './long-chat';
import { composer, latch, line, quiet, say, speak } from './support';

/** What scrolls the lines that are on screen. */
const transcript = (page: Page) =>
  page.waitForFunction(() => {
    for (const row of document.querySelectorAll('.qt-chat-message-row')) {
      let box = row.parentElement;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      if (box && box.clientHeight > 0) return box;
    }
    return null;
  }) as Promise<JSHandle<HTMLElement>>;
const jump = (page: Page) => button(page, 'Jump to latest message');
const newest = (page: Page) => line(page, `Entry ${LINES} of the log.`);

/** How far the view is from the end. */
const fromEnd = async (page: Page) => (await transcript(page)).evaluate((box) => Math.round(box.scrollHeight - box.scrollTop - box.clientHeight));
const top = async (page: Page) => (await transcript(page)).evaluate((box) => Math.round(box.scrollTop));
const width = async (page: Page) => (await transcript(page)).evaluate((box) => box.clientWidth);

/** Every reading for half a second is `value`, give or take a pixel, or as many as `within`. */
async function staysAt(page: Page, read: () => Promise<number>, value: number, within = 1): Promise<void> {
  await expect
    .poll(async () => {
      let worst = 0;
      for (let look = 0; look < 10; look++) {
        worst = Math.max(worst, Math.abs((await read()) - value));
        await page.evaluate(() => new Promise((next) => requestAnimationFrame(() => setTimeout(next, 40))));
      }
      return worst;
    })
    .toBeLessThanOrEqual(within);
}
const staysAtTheEnd = (page: Page) => staysAt(page, () => fromEnd(page), 0);

async function openLong(page: Page, instance: Instance, title: string): Promise<string> {
  const chatId = await importLongChat(instance, title);
  await page.goto(`/workspace?open=salon&chatId=${chatId}`);
  await expect(newest(page)).toBeInViewport();
  await staysAtTheEnd(page);
  return chatId;
}

/** How far down the view the line begins that says this. */
const placeOf = async (page: Page, words: string) =>
  (await transcript(page)).evaluate((box, named) => {
    const row = [...box.querySelectorAll('.qt-chat-message-row')].find((one) => one.textContent?.includes(named));
    return row ? Math.round(row.getBoundingClientRect().top - box.getBoundingClientRect().top) : NaN;
  }, words);

/** Where the view has come to rest. */
async function atRest(page: Page): Promise<void> {
  let before = -1;
  await expect
    .poll(async () => {
      const last = before;
      before = await top(page);
      return before === last;
    }, { intervals: [250] })
    .toBe(true);
}

/** Scrolls back with the wheel, and gives the line that is read then. */
async function readBack(page: Page): Promise<{ name: string; at: () => Promise<number> }> {
  await newest(page).hover();
  await page.mouse.wheel(0, -5000);
  // One long line may fill the view, and then none begins in it: on to where one does.
  await expect
    .poll(async () => {
      await atRest(page);
      const begins = await (await transcript(page)).evaluate((box) => {
        const { top, height } = box.getBoundingClientRect();
        return [...box.querySelectorAll('.qt-chat-message-row')].some((one) => {
          const down = one.getBoundingClientRect().top - top;
          return down >= 0 && down < height / 2;
        });
      });
      if (!begins) await page.mouse.wheel(0, -120);
      return begins;
    })
    .toBe(true);
  return lineRead(page);
}

/** For a reader who has scrolled back: the first line that begins in the view, and how far down it does. */
async function lineRead(page: Page): Promise<{ name: string; at: () => Promise<number> }> {
  await expect(jump(page)).toBeVisible();
  await atRest(page);
  const name = await (await transcript(page)).evaluate((box) => {
    const { top: from, bottom: to } = box.getBoundingClientRect();
    const row = [...box.querySelectorAll('.qt-chat-message-row')].map((one) => ({ one, at: one.getBoundingClientRect().top })).find(({ at }) => at >= from && at < to)?.one;
    return /Entry \d+ of the log\.|And the tide\?|Is the log in order\?|Noted, at length\./.exec(row?.textContent ?? '')?.[0] ?? '';
  });
  expect(name).not.toBe('');
  return { name, at: () => placeOf(page, name) };
}

/**
 * Puts a finger on the transcript, draws it down this far, holds it still and
 * lifts it. Each step waits for the page to have had the one before. (The
 * browser's own ready-made swipe reports that it is over, whether or not the
 * page was scrolled by it.) Fails here when the page was not given the touches.
 */
async function dragDown(page: Page, distance: number): Promise<void> {
  const view = await transcript(page);
  const { x, y } = await view.evaluate((one) => {
    one.addEventListener('touchmove', () => (one.dataset['touched'] = String(Number(one.dataset['touched'] ?? 0) + 1)), { passive: true });
    const box = one.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + 60 };
  });
  const finger = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', down?: number) =>
    finger.send('Input.dispatchTouchEvent', { type, touchPoints: down === undefined ? [] : [{ x, y: y + down }] });
  await touch('touchStart', 0);
  for (let down = 20; down <= distance; down += 20) await touch('touchMove', down);
  await expect.poll(() => view.evaluate((one) => Number(one.dataset['touched'] ?? 0)), { message: 'touches the transcript was given' }).toBeGreaterThan(0);
  await atRest(page);
  await touch('touchEnd');
  await finger.detach();
}

/** Opens a document beside the chat, which is then half as wide. */
async function openBeside(page: Page, instance: Instance, storeName: string): Promise<void> {
  const store = await makeStore(instance, storeName);
  await writeFile(instance, store, 'ledger.md', 'As it was.');
  const before = await width(page);
  await button(page, 'Open document').click();
  const picker = page.getByRole('dialog', { name: 'Open Document' });
  await picker.getByRole('checkbox', { name: /Look everywhere/ }).check();
  await picker.getByRole('button', { name: storeName, exact: true }).click();
  await page.getByRole('dialog', { name: 'Select File' }).getByRole('button', { name: 'ledger.md', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Document editor' })).toHaveText('As it was.');
  await expect.poll(() => width(page)).toBeLessThan(before * 0.7);
}

/** A line with an address in it is drawn in the browser, and not shown from the server's HTML. */
const DRAWN_HERE = 'See qtap://project/tides.md';

/** Holds back the code that draws a message's words, where it is a file of its own. */
async function holdWords(page: Page): Promise<{ release: () => void; held: () => number }> {
  const words = latch();
  let held = 0;
  await page.route(/chunk-.*\.js/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (/export\{[^}]*as renderMarkdownHtml/.test(body)) {
      held += 1;
      await words.settled;
    }
    await route.fulfill({ response, body });
  });
  return { release: words.release, held: () => held };
}

test.describe('words drawn late', () => {
  recordedDifference('React has no such file to wait for (web/port/L3/divergences.md, "A reader at the end stays there")');

  test('a chat opens at its newest line, however late its words are drawn', async ({ page, instance }) => {
    const words = await holdWords(page);
    const chatId = await importLongChat(instance, 'Late Tides', DRAWN_HERE);
    await page.goto(`/workspace?open=salon&chatId=${chatId}`);
    await expect.poll(words.held).toBe(1);
    await expect(page.locator('.qt-chat-message-row').last()).toBeInViewport();
    // Settled, and still without words.
    await staysAtTheEnd(page);
    words.release();
    await expect(newest(page)).toBeInViewport();
    await staysAtTheEnd(page);
    await expect(jump(page)).toHaveCount(0);
  });

  test('and is there when it comes back from behind another tab', async ({ page, instance }) => {
    const words = await holdWords(page);
    const chatId = await importLongChat(instance, 'Later Tides', DRAWN_HERE);
    await page.goto(`/workspace?open=salon&chatId=${chatId}`);
    await expect.poll(words.held).toBe(1);
    await expect(page.locator('.qt-chat-message-row').last()).toBeInViewport();
    await page.getByRole('tab', { name: 'Home', exact: true }).click();
    await expect(composer(page)).toBeHidden();
    words.release();
    await page.getByRole('tab').nth(1).click();
    await expect(newest(page)).toBeInViewport();
    await staysAtTheEnd(page);
  });
});

test.describe('a document beside a long chat', () => {
  recordedDifference('React leaves the reader above the end, and elsewhere when reading back (web/port/L3/divergences.md, "A reader at the end stays there")');

  test('leaves a reader at the end at the end, and so does its closing', async ({ page, instance }) => {
    await openLong(page, instance, 'Beside the Tides');
    const before = await width(page);
    await openBeside(page, instance, 'The Reading Room');
    await staysAtTheEnd(page);
    await composer(page).click();
    await page.keyboard.press('ControlOrMeta+Shift+KeyD');
    await expect.poll(() => width(page)).toBeGreaterThan(before * 0.9);
    await staysAtTheEnd(page);
  });

  test('leaves a reader who has scrolled back at their line, and so does its closing', async ({ page, instance }) => {
    await openLong(page, instance, 'Back among the Tides');
    const before = await width(page);
    const reading = await readBack(page);
    const place = await reading.at();
    await openBeside(page, instance, 'The Map Room');
    await staysAt(page, reading.at, place);
    await expect(line(page, reading.name)).toBeInViewport();
    await composer(page).click();
    await page.keyboard.press('ControlOrMeta+Shift+KeyD');
    await expect.poll(() => width(page)).toBeGreaterThan(before * 0.9);
    await staysAt(page, reading.at, place);
  });
});

test.describe('a reply to a long chat', () => {
  recordedDifference('React lets go of the end while a chased reply arrives, and of the place when any reply ends (web/port/L3/divergences.md, "A reader at the end stays there")');

  const REPLY = `Noted, at length. ${'The log is in order. '.repeat(400)}The end.`;
  const chase = (instance: Instance, on: boolean) =>
    instance.api('/api/v1/settings/chat', { method: 'PUT', body: { autoScrollOnResponseComplete: on } });

  test('grows under a view that holds its position, when replies are not chased', async ({ page, instance, provider }) => {
    await chase(instance, false);
    await openLong(page, instance, 'Letting the Tide Go');
    const rest = latch();
    speak(provider, { text: REPLY, after: 20, until: rest.settled });
    await say(page, 'Is the log in order?');
    await expect(line(page, 'Is the log in order?')).toBeInViewport();
    await expect(page.getByText('Noted, at length.')).toBeVisible();
    await atRest(page);
    const place = await placeOf(page, 'Is the log in order?');
    rest.release();
    await quiet(page);
    await expect(line(page, 'Noted, at length.')).toHaveCount(1);
    await staysAt(page, () => placeOf(page, 'Is the log in order?'), place);
    await expect(line(page, 'Is the log in order?')).toBeInViewport();
    await expect.poll(() => fromEnd(page)).toBeGreaterThan(500);
    // The next line of one's own goes to the end all the same.
    speak(provider, 'Quite.');
    await say(page, 'Thank you.');
    await expect(line(page, 'Thank you.')).toBeInViewport();
  });

  test('is followed to its end by a reader who is there, when replies are chased', async ({ page, instance, provider }) => {
    await chase(instance, true);
    await openLong(page, instance, 'Chasing the Tide');
    const rest = latch();
    speak(provider, { text: REPLY, after: 1000, until: rest.settled });
    await say(page, 'Is the log in order?');
    await expect(page.getByText('Noted, at length.')).toBeVisible();
    await staysAtTheEnd(page);
    rest.release();
    await quiet(page);
    await expect(line(page, 'Noted, at length.')).toHaveCount(1);
    await staysAtTheEnd(page);
    await expect(jump(page)).toHaveCount(0);
  });

  for (const on of [true, false]) {
    test(`leaves a reader who has scrolled back at their line, when it is ${on ? '' : 'not '}chased`, async ({ page, instance, provider }) => {
      await chase(instance, on);
      await openLong(page, instance, `Reading ${on ? 'against' : 'beside'} the Tide`);
      const rest = latch();
      speak(provider, { text: REPLY, after: 40, until: rest.settled });
      await say(page, 'Is the log in order?');
      await expect(page.getByText('Noted, at length.')).toBeVisible();
      const reading = await readBack(page);
      const place = await reading.at();
      rest.release();
      await quiet(page);
      await staysAt(page, reading.at, place);
    });
  }

  test('is left, and gone back to, with the keys and with a finger', async ({ page, instance, provider }) => {
    await chase(instance, true);
    await openLong(page, instance, 'Hand over Hand');
    const [more, rest] = [latch(), latch()];
    // Replies shorter than the view, so that a line begins wherever the reader stops.
    const text = `Noted, at length. ${'The log is in order. '.repeat(70)}The end.`;
    speak(provider, { text, after: 200, until: more.settled }, { text, after: 200, until: rest.settled });
    await say(page, 'Is the log in order?');
    await expect(page.getByText('Noted, at length.')).toBeVisible();
    await staysAtTheEnd(page);
    // The keys scroll what holds the focus: here, one of a line's own buttons.
    const inside = (name: string) => line(page, name).getByRole('button').first().evaluate((one) => (one as HTMLElement).focus({ preventScroll: true }));
    await inside('Is the log in order?');
    // Past the reply that is arriving, to the lines before it.
    for (let presses = 0; presses < 6; presses++) await page.keyboard.press('PageUp');
    const read = await lineRead(page);
    const place = await read.at();
    more.release();
    await quiet(page);
    await staysAt(page, read.at, place);
    // The reply's end gives the composer the caret, a moment after the chat has been read.
    await expect(composer(page)).toBeFocused();
    await inside(read.name);
    await page.keyboard.press('End');
    await expect(jump(page)).toHaveCount(0);
    await staysAtTheEnd(page);

    await say(page, 'And the tide?');
    await expect(page.getByText('Noted, at length.')).toHaveCount(2);
    await staysAtTheEnd(page);
    await dragDown(page, 400);
    const now = await lineRead(page);
    const there = await now.at();
    rest.release();
    await quiet(page);
    await staysAt(page, now.at, there);
  });

  test.describe('in a narrow chat', () => {
    test.use({ viewport: { width: 900, height: 800 } });

    test('ends as a notice over it is opened, which stays under the pointer', async ({ page, instance, provider }) => {
      await chase(instance, true);
      const chatId = await openLong(page, instance, 'Notice of the Tide');
      await announce(instance, chatId, 'lantern', Array.from({ length: 30 }, (_, n) => `Item ${n + 1} is overdue.`).join('\n\n'));
      speak(provider, 'Quite so.');
      await say(page, 'Good heavens.');
      await quiet(page);
      const chip = notice(page, 'The Lantern');
      const opened = page.getByRole('button', { name: /The Lantern/, expanded: true });
      const down = () => opened.evaluate((one) => Math.round(one.getBoundingClientRect().top));
      await chip.evaluate((one) => one.addEventListener('click', () => (document.documentElement.dataset['pressedAt'] = String(Math.round(one.getBoundingClientRect().top)))));
      // The chip gives way to the notice itself, which is another row.
      await chip.click();
      await expect(opened).toBeVisible();
      const pressedAt = Number(await page.evaluate(() => document.documentElement.dataset['pressedAt']));
      expect(pressedAt).toBeGreaterThan(0);
      // The open notice's bar begins a little lower in its row than the chip did.
      await staysAt(page, down, pressedAt, 2);
    });
  });
});
