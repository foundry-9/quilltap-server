/**
 * axe over the Salon's company (5.0 port, lane L4): the drawer with each of its
 * sections open, in a wide window and a narrow one, a raised hand, a seat taken
 * over, the Green Room, the notices in the composer's place, and the dialogs.
 */

import { audit, type KnownFinding } from '../support/axe';
import { expect, recordedDifference, test } from '../support/harness';
import { PLAYED, THIRD, VOICED, card, drawer, latch, line, makeCharacter, makeChat, makeRoom, openChat, openDrawer, openSection, quiet, say, speak } from './support';

const KNOWN: readonly KnownFinding[] = [
  {
    state: /^(the cast|the drawer's (Chat|Visibility|Organize|Edit Content)|a raised hand|a choice of speaker|a line under review|a chat without a seat|an autonomous room|the Green Room)$/,
    ui: 'both',
    rule: 'label-content-name-mismatch',
    target: /gap-1\\\.5.*aria-label="(Ada Thimble|Percival Quoin|Mabel Thrush|Beatrix Lamb)"/,
    reason: "A character's link in the page toolbar shows an initial, which its accessible name does not hold, where the name has no room. The toolbar is the frame's; Angular keeps React's markup until both change.",
  },
  {
    state: 'a choice of speaker',
    ui: 'both',
    rule: 'aria-input-field-name',
    target: /bottom-full/,
    reason: "The speaker selector's listbox has no name. Angular keeps React's markup until both change.",
  },
  {
    state: /^(a line under review|Create NPC)$/,
    ui: 'both',
    rule: 'label-content-name-mismatch',
    target: /qt-formatting-button/,
    reason: "The formatting toolbar's own buttons (H1, 1.), in every Markdown field; Angular keeps React's markup until both change.",
  },
  {
    state: 'Add Character',
    ui: 'both',
    rule: 'label-content-name-mismatch',
    target: /qt-formatting-button/,
    // It stands at the fold of the dialog, and axe leaves alone what is scrolled out of sight.
    sometimes: true,
    reason: "The formatting toolbar's own buttons (H1, 1.), in every Markdown field; Angular keeps React's markup until both change.",
  },
];

/** Nobody else's name: the characters of the other specs stay in the instance. */
const NEWCOMER = 'Beatrix Lamb';
const OPENING = 'The kettle is on.';

test('the drawer passes axe, each section open', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'Tea at Four', [THIRD]);
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await audit(page, ui, 'the cast', KNOWN);
  for (const title of ['Chat', 'Visibility', 'Organize', 'Edit Content'] as const) {
    await openSection(page, title);
    await audit(page, ui, `the drawer's ${title}`, KNOWN);
  }
  await drawer(page).getByRole('button', { name: 'Bulk Replace' }).click();
  await expect(page.getByRole('dialog', { name: 'Bulk Character Replace' })).toBeVisible();
  await audit(page, ui, 'the bulk replacement', KNOWN);
});

test('a raised hand passes axe', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'Point of Order', [THIRD]);
  const held = latch();
  speak(provider, OPENING, { text: 'Now where was I, before all this?', after: 3, until: held.settled });
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await say(page, 'The minutes, please.');
  await expect(page.getByText('Now where was')).toBeVisible();
  await page.getByRole('button', { name: 'Raise your hand to interrupt' }).click();
  await expect(page.getByText('Hand raised — the next speaker will be asked to yield')).toBeVisible();
  await audit(page, ui, 'a raised hand', KNOWN);
  held.release();
  await quiet(page);
});

test.describe('a seat taken over', () => {
  recordedDifference('React gives the floor away at the next read of the chat (web/port/L4/divergences.md, "The floor")');

  test('the choice of speaker and the review pass axe', async ({ page, ui, instance, provider }) => {
    await instance.api('/api/v1/settings/chat', { method: 'PUT', body: { impersonationVoiceMode: 'ask' } });
    const chatId = await makeChat(instance, 'Any Other Business', [THIRD]);
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await openDrawer(page);
    await card(page, VOICED).getByRole('button', { name: `Speak as ${VOICED}`, exact: true }).click();
    const speaker = page.getByRole('button', { expanded: false }).filter({ hasText: `Speaking as ${VOICED}` });
    await speaker.click();
    await expect(page.getByRole('option', { name: PLAYED })).toBeVisible();
    await audit(page, ui, 'a choice of speaker', KNOWN);
    await page.getByRole('option', { name: VOICED }).click();
    await say(page, 'I never touched the silver.');
    await expect(page.getByRole('dialog', { name: `In ${VOICED}'s own words` })).toBeVisible();
    await expect(page.getByRole('dialog', { name: `In ${VOICED}'s own words` }).getByRole('button', { name: /^Heading 1/ })).toBeVisible();
    await audit(page, ui, 'a line under review', KNOWN);
  });
});

test('an arrival passes axe', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'A Third Cup');
  const newcomer = await makeCharacter(instance, NEWCOMER);
  await instance.api(`/api/v1/characters/${newcomer}/inventory`, { method: 'POST', body: { name: 'opera glasses' } });
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await page.getByRole('button', { name: 'Add Character', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add Character to Chat' });
  await dialog.getByRole('button', { name: new RegExp(NEWCOMER) }).click();
  await dialog.getByRole('radio', { name: /^Let character choose/ }).check();
  await audit(page, ui, 'Add Character', KNOWN);
  await dialog.getByRole('button', { name: 'Add Character', exact: true }).click();
  const greenRoom = page.getByRole('region', { name: `${NEWCOMER} arrives` });
  await expect(greenRoom).toContainText('— the curtain is up.');
  await greenRoom.getByRole('button', { name: /the curtain is up/ }).click();
  await expect(card(page, NEWCOMER)).toBeVisible();
  await audit(page, ui, 'the Green Room', KNOWN);
});

test('a character made on the spot passes axe', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'Enter a Footman');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await page.getByRole('button', { name: 'Add Character', exact: true }).click();
  await page.getByRole('dialog', { name: 'Add Character to Chat' }).getByRole('button', { name: /^Create New NPC/ }).click();
  await expect(page.getByRole('dialog', { name: 'Create Ad-hoc NPC' }).getByRole('textbox', { name: /^Name/ })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Create Ad-hoc NPC' }).getByRole('button', { name: /^Heading 1/ }).first()).toBeVisible();
  await audit(page, ui, 'Create NPC', KNOWN);
});

test('the notices in the composer’s place pass axe', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Empty Chair');
  speak(provider, OPENING, 'And another thing.');
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await card(page, PLAYED).getByRole('combobox', { name: `Connection profile for ${PLAYED}` }).selectOption({ index: 2 });
  await expect(page.getByRole('note').filter({ hasText: 'You have not taken a seat at this table' })).toBeVisible();
  await audit(page, ui, 'a chat without a seat', KNOWN);

  const roomId = await makeRoom(instance, 'The Night Shift');
  await page.goto(`/workspace?open=salon&chatId=${roomId}`);
  const notice = page.getByRole('note').filter({ hasText: 'An autonomous room' });
  await expect(line(page, 'And another thing.').first()).toBeVisible();
  await notice.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(notice.getByText('Stopped', { exact: true })).toBeVisible();
  await audit(page, ui, 'an autonomous room', KNOWN);
});

test.describe('in a narrow window', () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test('the drawer over the chat passes axe', async ({ page, ui, instance, provider }) => {
    const chatId = await makeChat(instance, 'By Telephone');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await page.getByRole('button', { name: 'Participants', exact: true }).click();
    await expect(card(page, VOICED)).toBeVisible();
    await audit(page, ui, 'the drawer in a narrow window', KNOWN);
  });
});
