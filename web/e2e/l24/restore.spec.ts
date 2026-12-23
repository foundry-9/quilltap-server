/**
 * Back up, and restore (5.0 port, lane L24). A restore can delete everything an
 * instance holds, so each way of it is followed by a look at what the instance
 * holds afterwards, through the API: what came back, what was replaced, what
 * was left alone. The tests of a file share an instance, in the order written.
 */

import type { Page } from '@playwright/test';

import { expect, recordedDifference, test, type Instance } from '../support/harness';
import { Instance as Quilltap } from '../support/instance';
import {
  archiveCharacter,
  browse,
  bytesOf,
  fileText,
  holdings,
  makeCharacter,
  makeChat,
  makeMemory,
  makeTag,
  openCard,
  press,
  tally,
  uploadsStore,
  watchPosts,
  wizard,
  type Holdings,
} from './data';

// One story told in order: a test that fails takes its instance, and the backup, with it.
test.describe.configure({ mode: 'serial' });

/** The backup the first test makes, and what the instance held when it was made. */
let backup: Buffer;
let backedUp: Holdings;
let ids: { peregrine: string; resting: string; chat: string; tag: string };

const theBackup = () => ({ name: 'quilltap-backup.zip', buffer: backup });

/** The restore wizard, opened, given the backup and brought to the step named. */
async function toStep(page: Page, step: 'preview' | 'mode') {
  await page.getByRole('button', { name: 'Restore from Backup' }).click();
  const dialog = wizard(page, 'Restore Backup');
  await expect(dialog).toContainText('Step 1 of 4');
  await browse(page, dialog, theBackup());
  await press(dialog, 'Next');
  await expect(dialog).toContainText('Step 2 of 4');
  if (step === 'mode') {
    await press(dialog, 'Next');
    await expect(dialog).toContainText('Step 3 of 4');
  }
  return dialog;
}

/** Close a finished restore and wait for the page to load again (#333). */
async function closeAndReload(page: Page, close: () => Promise<void>): Promise<void> {
  const loaded = page.waitForEvent('load');
  await close();
  await loaded;
  await expect(wizard(page, 'Restore Backup')).toHaveCount(0);
}

async function changeEverything(instance: Instance): Promise<{ newcomer: string }> {
  const newcomer = await makeCharacter(instance, 'Zebedee Marl', 'Arrived after the backup.');
  await makeTag(instance, 'afterthought');
  await fileText(instance, await uploadsStore(instance), 'late.txt', 'Written after the backup.');
  await fileText(instance, await uploadsStore(instance), 'ledger.txt', 'Tea, three shillings.');
  await instance.api(`/api/v1/characters/${ids.peregrine}`, { method: 'PUT', body: { description: 'Has given up the lamps.' } });
  return { newcomer };
}

test('a backup is made once, says what it was asked, and is saved', async ({ page, instance }) => {
  const peregrine = await makeCharacter(instance, 'Peregrine Slate');
  const resting = await makeCharacter(instance, 'Araminta Quill', 'Resting.');
  await makeMemory(instance, peregrine, 'The fourth lamp on the lane smokes.');
  const chat = await makeChat(instance, 'Tea at the boathouse', peregrine);
  const tag = await makeTag(instance, 'lamplight');
  await fileText(instance, await uploadsStore(instance), 'ledger.txt', 'Tea, two shillings.');
  await archiveCharacter(instance, resting);
  ids = { peregrine, resting, chat, tag };
  backedUp = await holdings(instance);
  expect(backedUp.bundles).toHaveLength(1);

  await openCard(page, 'backup-restore');
  const sent = watchPosts(page);
  await page.getByRole('button', { name: 'Create Backup' }).click();
  const dialog = wizard(page, 'Create Backup');
  await expect(dialog).toContainText('Create a complete backup of your Quilltap data');
  await expect(dialog.getByRole('listitem')).toHaveText([
    'All characters, chats, and messages',
    'Memories and relationships',
    'All uploaded files and images',
    'Connection, image, and embedding profiles',
    'Templates, projects, and character groups',
    'Plugin configurations and npm plugins',
  ]);
  const compact = dialog.getByRole('checkbox', { name: /^Compact backup/ });
  await expect(compact).not.toBeChecked();

  await test.step('cancelling makes none, and the tick is remembered', async () => {
    await compact.check();
    await press(dialog, 'Cancel');
    await expect(dialog).toHaveCount(0);
    expect(sent).toEqual([]);
    await page.getByRole('button', { name: 'Create Backup' }).click();
    await expect(compact).toBeChecked();
  });

  await test.step('a compact one, by a double click, is one', async () => {
    const saved = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download Backup' }).dblclick();
    const download = await saved;
    expect(download.suggestedFilename()).toMatch(/^quilltap-backup-.*\.zip$/);
    await expect(page.getByText('Backup downloaded successfully')).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(sent).toEqual([{ to: 'backup', said: { compact: true } }]);
  });

  await test.step('and a full one', async () => {
    await page.getByRole('button', { name: 'Create Backup' }).click();
    await compact.uncheck();
    const saved = page.waitForEvent('download');
    await press(dialog, 'Download Backup');
    backup = await bytesOf(await saved);
    expect(backup.subarray(0, 2).toString()).toBe('PK');
    expect(sent.at(-1)).toEqual({ to: 'backup', said: { compact: false } });
    expect(sent).toHaveLength(2);
  });
  expect(await holdings(instance)).toEqual(backedUp);
});

test('a backup that cannot be made says why, and keeps the dialog', async ({ page }) => {
  await openCard(page, 'backup-restore');
  await page.route('**/api/v1/system/backup', (route) => route.fulfill({ status: 500, json: { error: 'The press is jammed' } }));
  await page.getByRole('button', { name: 'Create Backup' }).click();
  const dialog = wizard(page, 'Create Backup');
  await press(dialog, 'Download Backup');
  await expect(dialog).toContainText('The press is jammed');
  await expect(page.getByRole('alert').filter({ hasText: 'The press is jammed' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Download Backup' })).toBeEnabled();
  await press(dialog, 'Cancel');
  await page.getByRole('button', { name: 'Create Backup' }).click();
  await expect(dialog).not.toContainText('The press is jammed');
});

test('giving a restore up at any step changes nothing, and starts the next one afresh', async ({ page, instance }) => {
  await openCard(page, 'backup-restore');
  const sent = watchPosts(page);
  const dialog = wizard(page, 'Restore Backup');
  const open = () => page.getByRole('button', { name: 'Restore from Backup' }).click();
  const shut = () => expect(dialog).toHaveCount(0);

  await test.step('before a file is chosen', async () => {
    await open();
    await expect(dialog.getByRole('button', { name: 'Back', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await shut();
  });

  await test.step('with one chosen, and nothing sent for choosing it', async () => {
    await open();
    await browse(page, dialog, { name: 'notes.txt', buffer: Buffer.from('not a backup') });
    await expect(dialog).toContainText('"notes.txt" is not a .zip backup file');
    await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
    await browse(page, dialog, theBackup());
    await expect(dialog).toContainText('Selected: quilltap-backup.zip');
    await expect(dialog).not.toContainText('is not a .zip');
    await press(dialog, 'Cancel');
    await shut();
    expect(sent).toEqual([]);
  });

  await test.step('with its contents shown', async () => {
    await toStep(page, 'preview');
    const memories = Object.values(backedUp.memories).flat().length;
    await expect(dialog).toContainText(
      new RegExp(`${Object.keys(backedUp.characters).length}\\s*Characters\\s*1\\s*Chats\\s*\\d+\\s*Messages\\s*1\\s*Tags\\s*${memories}\\s*Memories`),
    );
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await shut();
  });

  await test.step('with replacing chosen and confirmed', async () => {
    await toStep(page, 'mode');
    await dialog.getByRole('radio', { name: /^Replace Existing Data/ }).check();
    await dialog.getByRole('checkbox', { name: 'I understand this action cannot be undone' }).check();
    await expect(dialog.getByRole('button', { name: 'Start Restore' })).toBeEnabled();
    await press(dialog, 'Cancel');
    await shut();
  });

  await test.step('and the next one begins at the beginning, beside what is here', async () => {
    await open();
    await expect(dialog).toContainText('Step 1 of 4');
    await expect(dialog).not.toContainText('Selected:');
    await browse(page, dialog, theBackup());
    await press(dialog, 'Next');
    await expect(dialog).toContainText('Step 2 of 4');
    await press(dialog, 'Next');
    await expect(dialog.getByRole('radio', { name: /^Import as New Data/ })).toBeChecked();
    await expect(dialog).not.toContainText('Warning: This will DELETE all your current data!');
    await press(dialog, 'Back');
    await expect(dialog).toContainText('Step 2 of 4');
    await press(dialog, 'Back');
    await expect(dialog).toContainText('Selected: quilltap-backup.zip');
    await press(dialog, 'Cancel');
    await shut();
  });

  // Uploads and previews only: a restore was never asked for.
  expect(sent.map((one) => one.to).filter((to) => !/action=(upload|preview)$/.test(to))).toEqual([]);
  expect(await holdings(instance)).toEqual(backedUp);
});

test('a file that is not a backup, and a restore the server refuses, say so and change nothing', async ({ page, instance }) => {
  await openCard(page, 'backup-restore');
  await page.getByRole('button', { name: 'Restore from Backup' }).click();
  const dialog = wizard(page, 'Restore Backup');
  await browse(page, dialog, { name: 'broken.zip', buffer: Buffer.from('PK but nothing after it') });
  await press(dialog, 'Next');
  await expect(page.getByRole('alert').filter({ has: page.getByRole('button', { name: 'Dismiss' }) })).toBeVisible();
  await expect(dialog).toContainText('Step 1 of 4');
  await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();
  await press(dialog, 'Cancel');

  await page.route(
    (url) => url.pathname === '/api/v1/system/restore' && url.search === '',
    (route) => route.fulfill({ status: 500, json: { error: 'The vault door stuck' } }),
  );
  await toStep(page, 'mode');
  await press(dialog, 'Start Restore');
  await expect(dialog).toContainText('The vault door stuck');
  await expect(dialog).toContainText('Step 3 of 4');
  await expect(page.getByRole('alert').filter({ hasText: 'The vault door stuck' })).toBeVisible();
  await press(dialog, 'Cancel');
  expect(await holdings(instance)).toEqual(backedUp);
});

test('replacing puts the backup in the place of everything, and only once it is confirmed', async ({ page, instance }) => {
  const { newcomer } = await changeEverything(instance);
  const late = await makeCharacter(instance, 'Lucasta Fen', 'Archived after the backup.');
  await archiveCharacter(instance, late);
  const before = await holdings(instance);
  expect(before.characters[newcomer]).toBeDefined();
  expect(before.bundles).toHaveLength(2);

  await openCard(page, 'backup-restore');
  const sent = watchPosts(page);
  const dialog = await toStep(page, 'mode');
  const start = dialog.getByRole('button', { name: 'Start Restore' });
  const replace = dialog.getByRole('radio', { name: /^Replace Existing Data/ });
  const sure = dialog.getByRole('checkbox', { name: 'I understand this action cannot be undone' });
  const spare = dialog.getByRole('checkbox', { name: 'Leave any archived-character bundles on the shelf' });

  await replace.check();
  await expect(dialog).toContainText('Warning: This will DELETE all your current data!');
  await expect(dialog).toContainText(
    "The wipe that precedes the restore will spare each archived character's .qtap bundle. Their character records are replaced with the backup's like everything else, so a spared bundle is a loose one — importable afresh, but not simply woken. Untick to sweep the shelf bare as well.",
  );
  await expect(sure).not.toBeChecked();
  await expect(spare).toBeChecked();
  await expect(start).toBeDisabled();
  await sure.check();
  await expect(start).toBeEnabled();

  await test.step('changing one’s mind and back takes the tick away', async () => {
    await dialog.getByRole('radio', { name: /^Import as New Data/ }).check();
    await replace.check();
    await expect(sure).not.toBeChecked();
    await expect(start).toBeDisabled();
  });
  expect(await holdings(instance)).toEqual(before);

  await sure.check();
  await start.dblclick();
  await expect(dialog).toContainText('Backup restored successfully!');
  await expect(dialog).toContainText('Step 4 of 4');
  await expect(page.getByText('Backup restored successfully', { exact: true })).toBeVisible();

  const [upload, preview, ...restores] = sent;
  expect([upload.to, preview.to]).toEqual(['restore?action=upload', 'restore?action=preview']);
  const { uploadId } = preview.said as { uploadId: string };
  expect(restores).toEqual([{ to: 'restore', said: { uploadId, mode: 'replace', keepArchivedCharacterBundles: true } }]);

  // The footer's Close; the header's is the first.
  await closeAndReload(page, () => dialog.getByRole('button', { name: 'Close', exact: true }).last().click());

  const after = await holdings(instance);
  // What the backup held is back as it was, under its own ids; what came later is gone.
  expect({ ...after, bundles: [] }).toEqual({ ...backedUp, bundles: [] });
  // The bundles were spared, the later one too.
  expect(after.bundles).toEqual(before.bundles);
});

test('replacing with the shelf swept takes the archived bundles the backup does not carry', async ({ page, instance }) => {
  const before = await holdings(instance);
  expect(before.bundles).toHaveLength(2);
  await openCard(page, 'backup-restore');
  const sent = watchPosts(page);
  const dialog = await toStep(page, 'mode');
  await dialog.getByRole('radio', { name: /^Replace Existing Data/ }).check();
  await dialog.getByRole('checkbox', { name: 'I understand this action cannot be undone' }).check();
  await dialog.getByRole('checkbox', { name: 'Leave any archived-character bundles on the shelf' }).uncheck();
  await press(dialog, 'Start Restore');
  await expect(dialog).toContainText('Backup restored successfully!');
  expect(sent.at(-1)!.said).toMatchObject({ mode: 'replace', keepArchivedCharacterBundles: false });

  // Escape is another way out of a finished restore, and loads the page again too (#333).
  await closeAndReload(page, () => dialog.press('Escape'));
  expect(await holdings(instance)).toEqual(backedUp);
});

test('importing as new data adds the backup beside what is here, and touches none of it', async ({ page, instance }) => {
  await changeEverything(instance);
  const before = await holdings(instance);
  await openCard(page, 'backup-restore');
  const sent = watchPosts(page);
  const dialog = await toStep(page, 'mode');
  await press(dialog, 'Start Restore');
  await expect(dialog).toContainText('Backup restored successfully!');
  const { uploadId } = sent[1].said as { uploadId: string };
  expect(sent.slice(2)).toEqual([{ to: 'restore', said: { uploadId, mode: 'new-account', keepArchivedCharacterBundles: true } }]);
  await closeAndReload(page, () => dialog.press('Escape'));

  const after = await holdings(instance);
  // Everything that was here is here still, unchanged.
  expect(after.characters).toMatchObject(before.characters);
  expect(after.chats).toMatchObject(before.chats);
  expect(after.tags).toMatchObject(before.tags);
  expect(after.profiles).toMatchObject(before.profiles);
  expect(after.memories).toMatchObject(before.memories);
  expect(after.uploads).toEqual(before.uploads);
  expect(after.bundles).toEqual(expect.arrayContaining(before.bundles));
  // And the backup's own came in under ids of their own.
  const names = tally(after.characters);
  expect(names['Peregrine Slate: Keeps the lamps.']).toBe(1);
  expect(names['Peregrine Slate: Has given up the lamps.']).toBe(1);
  expect(tally(after.chats)['Tea at the boathouse']).toBe(2);
});

test('a backup restored into a fresh instance brings everything with it', async ({ browser, ui }) => {
  const fresh = await Quilltap.start(ui, 'ready');
  const context = await browser.newContext({ baseURL: fresh.baseUrl });
  try {
    const own = await holdings(fresh);
    expect(own.chats).toEqual({});
    expect(own.characters[ids.peregrine]).toBeUndefined();
    const page = await context.newPage();
    await openCard(page, 'backup-restore');
    const dialog = await toStep(page, 'mode');
    await dialog.getByRole('radio', { name: /^Replace Existing Data/ }).check();
    await dialog.getByRole('checkbox', { name: 'I understand this action cannot be undone' }).check();
    await press(dialog, 'Start Restore');
    await expect(dialog).toContainText('Backup restored successfully!');
    await closeAndReload(page, () => dialog.press('Escape'));
    expect(await holdings(fresh)).toEqual(backedUp);
    const { json } = await fresh.api<{ chat: { title: string } }>(`/api/v1/chats/${ids.chat}`);
    expect(json!.chat.title).toBe('Tea at the boathouse');
  } finally {
    await context.close();
    await fresh.stop();
  }
});

test.describe('a restore is started by a press of its own', () => {
  recordedDifference(
    "web/port/L24/divergences.md, 'Guarded presses': in React the Next button becomes Start Restore and keeps the focus, so a second Enter runs it",
  );

  test('neither the second half of a double click nor a second Enter on Next runs it', async ({ page, instance }) => {
    await openCard(page, 'backup-restore');
    const sent = watchPosts(page);
    const before = await holdings(instance);

    let dialog = await toStep(page, 'mode');
    await dialog.getByRole('radio', { name: /^Replace Existing Data/ }).check();
    await dialog.getByRole('checkbox', { name: 'I understand this action cannot be undone' }).check();
    await press(dialog, 'Back');
    await dialog.getByRole('button', { name: 'Next', exact: true }).dblclick();
    await expect(dialog).toContainText('Step 3 of 4');
    await expect(dialog.getByRole('button', { name: 'Start Restore' })).toBeEnabled();

    await press(dialog, 'Back');
    await dialog.getByRole('button', { name: 'Next', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toContainText('Step 3 of 4');
    await expect(dialog).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(dialog).toContainText('Step 3 of 4');

    await press(dialog, 'Cancel');
    dialog = await toStep(page, 'preview');
    await press(dialog, 'Cancel');
    expect(sent.filter((one) => one.to === 'restore')).toEqual([]);
    expect(await holdings(instance)).toEqual(before);
  });
});

test.describe('a restore is of the backup it was agreed to for, and is seen everywhere', () => {
  recordedDifference("web/port/L24/divergences.md, 'One agreement, one backup' and 'A restore always loads the page again'");

  test('choosing a second backup takes back what was agreed to for the first', async ({ page, instance }) => {
    await openCard(page, 'backup-restore');
    const sent = watchPosts(page);
    const before = await holdings(instance);
    const dialog = await toStep(page, 'mode');
    const replace = dialog.getByRole('radio', { name: /^Replace Existing Data/ });
    const sure = dialog.getByRole('checkbox', { name: 'I understand this action cannot be undone' });
    await replace.check();
    await sure.check();
    await press(dialog, 'Back');
    await press(dialog, 'Back');
    await browse(page, dialog, { name: 'another.zip', buffer: backup });
    await press(dialog, 'Next');
    await expect(dialog).toContainText('Step 2 of 4');
    await press(dialog, 'Next');
    await expect(dialog.getByRole('radio', { name: /^Import as New Data/ })).toBeChecked();
    await replace.check();
    await expect(sure).not.toBeChecked();
    await expect(dialog.getByRole('button', { name: 'Start Restore' })).toBeDisabled();
    await press(dialog, 'Cancel');
    expect(sent.filter((one) => one.to === 'restore')).toEqual([]);
    expect(await holdings(instance)).toEqual(before);
  });

  test('closing the Settings tab while it runs still loads the page again when it is done', async ({ page, instance }) => {
    await changeEverything(instance);
    await openCard(page, 'backup-restore');
    const dialog = await toStep(page, 'mode');
    await dialog.getByRole('radio', { name: /^Replace Existing Data/ }).check();
    await dialog.getByRole('checkbox', { name: 'I understand this action cannot be undone' }).check();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      (url) => url.pathname === '/api/v1/system/restore' && url.search === '',
      async (route) => {
        await held;
        await route.continue();
      },
    );
    await press(dialog, 'Start Restore');
    await expect(dialog).toContainText('Restoring your backup...');
    await page.getByRole('tab', { name: /^Settings/ }).press('Delete');
    await expect(page.getByRole('tab', { name: /^Settings/ })).toHaveCount(0);
    const loaded = page.waitForEvent('load');
    release();
    await loaded;
    expect((await holdings(instance)).characters).toEqual(backedUp.characters);
  });
});
