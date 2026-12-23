/**
 * The Staff in the Salon (5.0 port, lane L5): their announcements in the
 * column and on the Call Board, the operator's own announcements, letters and
 * notes, a roll Pascal holds, and a Storyteller's round.
 */

import { expect, recordedDifference, test } from '../support/harness';
import { messageText } from '../support/provider-stand-in';
import { caretAtRest, composer, isTurn, line, makeChat, openChat, quiet, say, speak } from '../l3/support';
import { announce, heldTool, notice, seatsOf, stacks } from './support';

const OPENING = 'The kettle is on.';

test.describe('in a narrow chat', () => {
  test.use({ viewport: { width: 900, height: 800 } });

  test('an announcement is a chip that opens, and folds away again', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'Household Notices');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await announce(instance, chatId, 'librarian', 'The atlas is **overdue**.');
    await announce(instance, chatId, 'aurora', 'New gloves are in.');

    await expect(page.getByRole('heading', { name: 'The Call Board' })).toHaveCount(0);
    const chip = notice(page, 'The Librarian');
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByText('The atlas is overdue.')).toHaveCount(0);
    await chip.click();
    await expect(page.getByText('The atlas is overdue.')).toBeVisible();
    await expect(notice(page, 'Aurora')).toHaveAttribute('aria-expanded', 'false');
    await page.getByRole('button', { name: /The Librarian/, expanded: true }).click();
    await expect(page.getByText('The atlas is overdue.')).toHaveCount(0);
    await expect(notice(page, 'The Librarian')).toBeVisible();
  });

  test('a whisper says whom it is for', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'Behind the Curtain');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    const seats = await seatsOf(instance, chatId);
    await announce(instance, chatId, 'suparna', 'A word in your ear.', [seats['Percival Quoin']!]);
    await expect(notice(page, 'Suparṇā')).toContainText('to Percival Quoin');
  });
});

test.describe('in a wide chat', () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test('the Call Board stands beside the lines from 960 pixels, folds, and is remembered', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'The Long Gallery');
    speak(provider, OPENING, 'Quite so.');
    await openChat(page, chatId, OPENING);
    await announce(instance, chatId, 'librarian', 'The atlas is overdue.');
    const board = page.getByRole('heading', { name: 'The Call Board' });
    await expect(board).toBeVisible();
    await expect(page.getByRole('group', { name: 'Latest announcements' })).toContainText('The Librarian');

    // The next line takes the notice for its own.
    await say(page, 'I shall return it.');
    await quiet(page);
    await expect(page.getByRole('group', { name: 'Announcements before Ada Thimble’s message' })).toContainText('The Librarian');
    await notice(page, 'The Librarian').click();
    await expect(page.getByRole('region', { name: /The Librarian/ })).toContainText('The atlas is overdue.');

    await page.getByRole('button', { name: 'Fold the Call Board away', exact: true }).click();
    await expect(board).toHaveCount(0);
    await expect(stacks(page)).toHaveCount(0);
    await page.reload();
    const count = page.getByRole('button', { name: /announcements? before Ada Thimble’s message\. Show the Call Board\.$/ });
    await count.click();
    await expect(board).toBeVisible();
    await expect(notice(page, 'The Librarian')).toBeVisible();

    // Too narrow for it: the notices are chips in the column.
    await page.setViewportSize({ width: 900, height: 900 });
    await expect(board).toHaveCount(0);
    await expect(notice(page, 'The Librarian')).toBeVisible();
  });

  test('a line keeps its place when a notice opens above it', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'Steady On');
    speak(provider, OPENING, 'Quite so.');
    await openChat(page, chatId, OPENING);
    await announce(instance, chatId, 'librarian', Array.from({ length: 30 }, (_, n) => `Item ${n + 1} is overdue.`).join('\n\n'));
    await say(page, 'Good heavens.');
    await quiet(page);
    const header = notice(page, 'The Librarian');
    await expect(header).toBeVisible();
    // Where it stands as it is clicked: a slow page may still be moving until then.
    await page.evaluate(() => {
      const listen = (event: MouseEvent) => {
        const pressed = event.composedPath().find((one) => one instanceof HTMLButtonElement)!;
        document.documentElement.dataset['clickedAt'] = String(pressed.getBoundingClientRect().top);
      };
      document.addEventListener('click', listen, { capture: true, once: true });
    });
    await header.click();
    await expect(page.getByText('Item 1 is overdue.')).toBeVisible();
    const before = Number(await page.evaluate(() => document.documentElement.dataset['clickedAt']));
    expect(before).toBeGreaterThan(0);
    const moved = async () => Math.abs(((await header.boundingBox())?.y ?? -1) - before);
    await expect.poll(moved, { message: 'pixels the notice moved from under the pointer' }).toBeLessThanOrEqual(2);
  });

  test('six notices are four and a way to the rest', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'A Busy Morning');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    for (const staff of ['librarian', 'aurora', 'lantern', 'prospero', 'ariel', 'pascal']) await announce(instance, chatId, staff, `A word from ${staff}.`);
    const latest = page.getByRole('group', { name: 'Latest announcements' });
    await expect(latest.getByRole('button', { name: /^and \d+ more$/ })).toBeVisible();
    await expect(notice(page, 'Pascal')).toHaveCount(0);
    await latest.getByRole('button', { name: /^and \d+ more$/ }).click();
    await expect(notice(page, 'Pascal')).toBeVisible();
    await latest.getByRole('button', { name: 'Show fewer', exact: true }).click();
    await expect(notice(page, 'Pascal')).toHaveCount(0);
  });
});

test('the operator announces something, as the Staff and as a fact', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'By Proclamation');
  speak(provider, OPENING);
  await page.clock.install();
  await openChat(page, chatId, OPENING);
  await caretAtRest(page);
  await page.getByRole('button', { name: 'Insert announcement', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Insert Announcement' });
  await dialog.getByLabel('Staff member').selectOption({ label: 'The Lantern' });
  await dialog.getByRole('textbox', { name: 'Announcement body' }).click();
  await page.keyboard.type('The lamps are lit.');
  await dialog.getByRole('button', { name: 'Post Announcement', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await notice(page, 'The Lantern').click();
  await expect(page.getByText('The lamps are lit.')).toBeVisible();

  await page.getByRole('button', { name: 'Insert announcement', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Deus Ex Machina' }).click();
  await dialog.getByRole('textbox', { name: 'Fact' }).click();
  await page.keyboard.type('It is snowing.');
  await dialog.getByRole('button', { name: 'Establish', exact: true }).click();
  // A fact is never folded.
  await expect(line(page, 'It is snowing.')).toBeVisible();
});

test('an absent character says it in their own words', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'By Telegram');
  await instance.api('/api/v1/characters', { method: 'POST', body: { name: 'Zebedee Crane' } });
  speak(provider, OPENING, 'I am DETAINED, stop. Carry on, stop.');
  await page.clock.install();
  await openChat(page, chatId, OPENING);
  await caretAtRest(page);
  await page.getByRole('button', { name: 'Insert announcement', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Insert Announcement' });
  await dialog.getByRole('tab', { name: 'Off-scene character' }).click();
  await dialog.getByRole('button', { name: 'Zebedee Crane' }).click();
  await dialog.getByRole('textbox', { name: 'Announcement body' }).click();
  await page.keyboard.type('He is late.');
  await dialog.getByRole('button', { name: 'Preview in character', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Proposed announcement' })).toHaveText('I am DETAINED, stop. Carry on, stop.');
  await dialog.getByRole('button', { name: 'Post Announcement', exact: true }).click();
  await expect(line(page, 'I am DETAINED, stop.').or(notice(page, 'Zebedee Crane')).first()).toBeVisible();
});

test('a note waits for a seat’s next turn, and is withdrawn', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'A Quiet Word');
  speak(provider, OPENING, 'A carriage? At this hour?');
  await page.clock.install();
  await openChat(page, chatId, OPENING);
  await caretAtRest(page);
  const write = async (words: string) => {
    await page.getByRole('button', { name: 'Inform the cast', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Inform the cast' });
    await dialog.getByRole('textbox', { name: 'What they are told' }).click();
    await page.keyboard.type(words);
    await dialog.getByRole('button', { name: 'Inform', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  };
  await write('You hear a carriage.');
  const chip = page.getByText('Informing Percival Quoin before their next turn');
  await expect(chip).toBeVisible();
  await page.getByRole('button', { name: 'Withdraw the inform for Percival Quoin' }).click();
  await expect(chip).toHaveCount(0);

  await write('You hear a carriage.');
  await say(page, 'What was that?');
  await expect(line(page, 'A carriage? At this hour?')).toBeVisible();
  // Told, it is gone.
  await expect(chip).toHaveCount(0);
  const told = provider.chatRequests.filter(isTurn).at(-1)!;
  expect(told.messages!.map((message) => messageText(message)).join('\n')).toContain('You hear a carriage.');
});

test('a letter is posted, and read in the chat of the one it is for', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Post Room');
  speak(provider, OPENING);
  await page.clock.install();
  await openChat(page, chatId, OPENING);
  await caretAtRest(page);
  await page.getByRole('button', { name: 'Post a letter', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Compose Mail' });
  await expect(dialog.getByLabel('Signed by')).toContainText('Ada Thimble');
  await dialog.getByLabel('Addressed to').selectOption({ label: 'Percival Quoin' });
  await dialog.getByRole('textbox', { name: 'The body of your letter' }).click();
  await page.keyboard.type('Dear Percival, the drains again.');
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Suparṇā has the letter and is already aloft.')).toBeVisible();
  await expect(dialog).toHaveCount(0);
});

test('the toolbar over the words sets them, in each dialog', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Fair Copies');
  speak(provider, OPENING);
  await page.clock.install();
  await openChat(page, chatId, OPENING);
  await caretAtRest(page);
  for (const [button, name, words] of [
    ['Insert announcement', 'Insert Announcement', 'Announcement body'],
    ['Post a letter', 'Compose Mail', 'The body of your letter'],
    ['Inform the cast', 'Inform the cast', 'What they are told'],
  ] as const) {
    await page.getByRole('button', { name: button, exact: true }).click();
    const dialog = page.getByRole('dialog', { name });
    const body = dialog.getByRole('textbox', { name: words, exact: true });
    await body.click();
    await dialog.getByRole('button', { name: 'Bold', exact: true }).click();
    await page.keyboard.type('Hark');
    await expect(body.getByRole('strong')).toHaveText('Hark');
    // The source is the same words, and what is written there is written in the editor.
    await dialog.getByRole('button', { name: 'Edit markdown source', exact: true }).click();
    const source = dialog.getByRole('textbox', { name: `${words} (markdown source)`, exact: true });
    await expect(source).toHaveValue('**Hark**');
    await source.fill('# Hark');
    await dialog.getByRole('button', { name: 'Switch to rich text editor', exact: true }).click();
    await expect(body.getByRole('heading', { name: 'Hark', level: 1 })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test('an Escape in the emoji menu closes the menu, and the note stays', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Small Pictures');
  await page.clock.install();
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  // React moves the caret to the composer shortly after a reply ends; the note is typed once it has.
  await caretAtRest(page);
  await page.getByRole('button', { name: 'Inform the cast', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Inform the cast' });
  const body = dialog.getByRole('textbox', { name: 'What they are told', exact: true });
  await body.click();
  // The emoji names are fetched at the first colon.
  await expect(async () => {
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Bring a :lante');
    await expect(page.locator('.qt-typeahead-option').first()).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await page.keyboard.press('Escape');
  await expect(page.locator('.qt-typeahead-option')).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(body).toHaveText('Bring a :lante');
});

test.describe('a letter half written', () => {
  recordedDifference('React throws it away at an Escape (web/port/L5/divergences.md, "What a person has written")');

  test('is not lost to an Escape', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'Interrupted');
    speak(provider, OPENING);
    await page.clock.install();
    await openChat(page, chatId, OPENING);
    await caretAtRest(page);
    await page.getByRole('button', { name: 'Post a letter', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Compose Mail' });
    const body = dialog.getByRole('textbox', { name: 'The body of your letter' });
    await body.click();
    await page.keyboard.type('Dear sir,');
    await page.keyboard.press('Escape');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click();
    await expect(body).toHaveText('Dear sir,');
    await page.keyboard.press('Escape');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });
});

test('Pascal holds a roll until the operator has had a word', async ({ page, instance, provider }) => {
  await heldTool(instance);
  const chatId = await makeChat(instance, 'The Green Baize');
  speak(provider, OPENING, 'Well, I never.');
  await openChat(page, chatId, OPENING);
  await say(page, "I'll wager it rains.");
  const held = page.getByRole('dialog', { name: 'Pascal holds: A Wager' });
  await expect(held).toContainText('The house pays out.');
  // It waits on the server: a reload finds it still.
  await page.reload();
  await expect(held).toBeVisible();
  await held.getByRole('button', { name: /failure/ }).click();
  await expect(held).toContainText('1 change pinned');
  await expect(held.getByRole('textbox', { name: 'Message' })).toHaveValue('The house keeps it.');
  await held.getByRole('textbox', { name: 'Message' }).fill('The house declines.');
  await expect(held).toContainText('2 changes pinned');
  await held.getByRole('button', { name: 'Deal it', exact: true }).click();
  await expect(held).toHaveCount(0);
  await expect(line(page, 'The house declines.')).toBeVisible();
});

test('a Storyteller’s round is bid for, chosen and run', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Once Upon a Time', ['Inez Marrow']);
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await instance.api(`/api/v1/chats/${chatId}`, { method: 'PUT', body: { turnMode: 'storyteller' } });
  await page.reload();
  await expect(composer(page)).toBeEditable();
  provider.reply = (body) => {
    if (!isTurn(body)) return '{}';
    const asked = (body.messages ?? []).map((message) => messageText(message)).join('\n');
    return asked.includes('BID:') ? 'BID: speak\nTIER: simple\nTOOLS: none\nPLAN: To mention the weather.' : 'It looks like rain.';
  };
  await say(page, 'Who will begin?');
  const board = page.getByRole('region', { name: "The storyteller's board" });
  await expect(board.getByText('To mention the weather.')).toHaveCount(2);
  await quiet(page);
  await board.getByRole('checkbox', { name: 'Let Inez Marrow go ahead' }).check();
  await board.getByRole('button', { name: 'Run in order', exact: true }).click();
  await expect(line(page, 'It looks like rain.')).toHaveCount(1);
  await expect(page.getByText('Last round: Inez Marrow')).toBeVisible();
});

test.describe('a turn the Courier carries', () => {
  recordedDifference('React loses the pasted reply when the chat goes behind another tab (web/port/L5/divergences.md, "What a person has written")');

  test('keeps the pasted reply while the operator looks elsewhere, and takes it', async ({ page, instance, provider }) => {
    speak(provider, OPENING);
    const chatId = await makeChat(instance, 'By Hand');
    const { json } = await instance.api<{ profile: { id: string } }>('/api/v1/connection-profiles', {
      method: 'POST',
      body: { name: 'By Courier', provider: 'OPENAI_COMPATIBLE', modelName: 'elsewhere', transport: 'courier' },
    });
    const seats = await seatsOf(instance, chatId);
    await instance.api(`/api/v1/chats/${chatId}?action=update-participant`, {
      method: 'POST',
      body: { updateParticipant: { participantId: seats['Percival Quoin'], connectionProfileId: json!.profile.id } },
    });
    await page.goto(`/workspace?open=salon&chatId=${chatId}`);
    const field = page.getByRole('textbox', { name: 'Paste the reply from your LLM:' });
    await field.fill('Carried a long way.');
    await page.getByRole('complementary', { name: 'Main navigation' }).getByRole('link', { name: 'Characters' }).click();
    await expect(field).toHaveCount(0);
    await page.getByRole('tab', { name: 'By Hand', exact: true }).click();
    await expect(field).toHaveValue('Carried a long way.');
    await page.getByRole('button', { name: 'Submit reply', exact: true }).click();
    await expect(line(page, 'Carried a long way.')).toBeVisible();
    await expect(field).toHaveCount(0);
  });
});
