/**
 * What the settings cards show, on record (5.0 port, lane L23).
 * `cards-record.json` holds the accessible outline of each card, and of each of
 * its dialogs and unfolded states, so every word, control, name and state is
 * compared at once. It was taken from the old React UI; the Angular one matched
 * it.
 *
 * To take the record again after a change to a card (read the difference):
 *   L23_RECORD=1 npx playwright test web/e2e/l23 --project=angular
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { expect } from '../support/harness';

const RECORD = join(__dirname, 'cards-record.json');
const RECORDING = process.env.L23_RECORD === '1';

/** Left out of an outline: the help buttons, which every card with a help page has. */
const LEFT_OUT: readonly RegExp[] = [
  /^\s*- '?button "Help: /,
];
/** What differs from one run to the next, and what stands for it. */
const STAND_INS: readonly (readonly [RegExp, string])[] = [
  [/[A-Z][a-z]{2} \d{1,2}(, \d{4})?,? \d{1,2}:\d{2}(:\d{2})?\s[AP]M/g, '<date>'],
  [/\d{1,2}\/\d{1,2}\/\d{4}(, \d{1,2}:\d{2}(:\d{2})?\s[AP]M)?/g, '<date>'],
];

/** A piece of an outline, from the first line that matches to the next one that does, for a piece no role or hook names. */
export interface Slice {
  from: RegExp;
  to: RegExp;
}

async function outline(target: Locator, slice?: Slice): Promise<string[]> {
  let text = await target.ariaSnapshot();
  for (const [pattern, stand] of STAND_INS) text = text.replace(pattern, stand);
  const lines = text.split('\n').filter((line) => !LEFT_OUT.some((pattern) => pattern.test(line)));
  if (!slice) return lines;
  const start = lines.findIndex((line) => slice.from.test(line));
  const end = lines.findIndex((line, index) => index > start && slice.to.test(line));
  if (start < 0 || end < 0) return [];
  const depth = lines[start]!.search(/\S/);
  return lines.slice(start, end + 1).map((line) => line.slice(depth));
}

function read(): Record<string, string[]> {
  return existsSync(RECORD) ? (JSON.parse(readFileSync(RECORD, 'utf8')) as Record<string, string[]>) : {};
}

/** Hold `target` to what is on record under `name`; with `L23_RECORD=1`, take the record instead. */
export async function asRecorded(target: Locator, name: string, slice?: Slice): Promise<void> {
  if (RECORDING) {
    // Two readings alike, and neither a "Loading…": the card is as it will stay.
    let last = await outline(target, slice);
    await expect
      .poll(async () => {
        const now = await outline(target, slice);
        const still = JSON.stringify(now) === JSON.stringify(last);
        last = now;
        return still && !/(Loading|Consulting|Opening)\b.*(…|\.\.\.)/.test(last.join('\n'));
      }, { intervals: [600], timeout: 20_000 })
      .toBe(true);
    const all = { ...read(), [name]: last };
    const sorted = Object.fromEntries(Object.entries(all).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(RECORD, `${JSON.stringify(sorted, null, 1)}\n`);
  } else {
    const wanted = read()[name];
    if (!wanted) throw new Error(`No record of "${name}": take one with L23_RECORD=1`);
    await expect.poll(() => outline(target, slice), { message: name, timeout: 10_000 }).toEqual(wanted);
  }
  // A picture of each, for a person to compare: L23_SHOTS=<folder>.
  const shots = process.env.L23_SHOTS;
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await target.screenshot({ path: join(shots, `${name.replace(/[^\w-]+/g, '-')}.png`) });
  }
}

/** A settings card, by its title. */
export function card(page: Page, title: string): Locator {
  return page
    .locator('.qt-collapsible-card')
    .filter({ has: page.getByRole('heading', { level: 3, name: title, exact: true }) })
    .last();
}

/** Open the page at one card, unfolded. */
export async function openCard(page: Page, id: string, title: string): Promise<Locator> {
  await page.goto(`/settings?section=${id}`);
  const target = card(page, title);
  await expect(target.getByRole('button').first()).toHaveAttribute('aria-expanded', 'true');
  return target;
}
