/**
 * What React shows, on record (5.0 port, lane L23). `react-record.json` holds
 * the accessible outline of each settings card, and of each of its dialogs and
 * unfolded states, as the React UI draws it; both UIs are held to it, so every
 * word, control, name and state is compared at once.
 *
 * To take the record again after a change to a React card:
 *   L23_RECORD=1 npx playwright test web/e2e/l23 --project=react
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { expect, type Ui } from '../support/harness';

const RECORD = join(__dirname, 'react-record.json');
const RECORDING = process.env.L23_RECORD === '1';

/** Pieces of a card another lane ports, so the Angular page has none yet; and what differs from one run to the next. */
const LEFT_OUT: readonly RegExp[] = [
  // Lane L31's help buttons.
  /^\s*- '?button "Help: /,
  // Lanes L3 and L8's formatting toolbar, inside the Markdown field's group.
  /^\s*- button "(Bold|Italic|Heading \d \(H\d\)|Unordered List|Ordered List|Blockquote|Outdent list item|Indent list item|Code block|Insert emoji|Insert a symbol|Edit markdown source)"/,
];
const STAND_INS: readonly (readonly [RegExp, string])[] = [
  [/[A-Z][a-z]{2} \d{1,2}(, \d{4})?,? \d{1,2}:\d{2}(:\d{2})?\s[AP]M/g, '<date>'],
  [/\d{1,2}\/\d{1,2}\/\d{4}(, \d{1,2}:\d{2}(:\d{2})?\s[AP]M)?/g, '<date>'],
];

async function outline(target: Locator): Promise<string[]> {
  let text = await target.ariaSnapshot();
  for (const [pattern, stand] of STAND_INS) text = text.replace(pattern, stand);
  return text.split('\n').filter((line) => !LEFT_OUT.some((pattern) => pattern.test(line)));
}

function read(): Record<string, string[]> {
  return existsSync(RECORD) ? (JSON.parse(readFileSync(RECORD, 'utf8')) as Record<string, string[]>) : {};
}

/** Hold `target` to what React showed under `name`; on React, with `L23_RECORD=1`, take the record instead. */
export async function asRecorded(ui: Ui, target: Locator, name: string): Promise<void> {
  if (RECORDING && ui === 'react') {
    // Two readings alike, and neither a "Loading…": the card is as it will stay.
    let last = await outline(target);
    await expect
      .poll(async () => {
        const now = await outline(target);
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
    if (!wanted) throw new Error(`No record of "${name}": take one with L23_RECORD=1 on the react project`);
    await expect.poll(() => outline(target), { message: name, timeout: 10_000 }).toEqual(wanted);
  }
  // A picture of each, for a person to compare: L23_SHOTS=<folder>.
  const shots = process.env.L23_SHOTS;
  if (shots) {
    mkdirSync(join(shots, ui), { recursive: true });
    await target.screenshot({ path: join(shots, ui, `${name.replace(/[^\w-]+/g, '-')}.png`) });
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
