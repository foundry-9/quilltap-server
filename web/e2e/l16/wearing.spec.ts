/**
 * Wearing a disguise in a chat, and the chat's ledger (5.0 port, lane L16): a
 * seat puts a face on from its card, changes it, takes it off, and the dialog
 * tells what it wore before; and a character arrives in one in New Chat.
 *
 * "A Change of Face" is opened from a participant card, and "Arrives as" is a
 * slot of New Chat's form, so on Angular these wait for those surfaces.
 */

import type { Page } from '@playwright/test';

import { expect, notPortedYet, test } from '../support/harness';
import { character, chatWith, hang } from './arrange';

const ADA = 'Ada Finch';

interface LedgerRow {
  kind: string;
  disguiseName: string | null;
  announcement: string;
}

const openFace = async (page: Page) => {
  await page.getByRole('button', { name: `A change of face for ${ADA}` }).click();
  const dialog = page.getByRole('dialog', { name: 'A Change of Face' });
  await expect(dialog.getByText('Rummaging through the dressing room…')).toBeHidden();
  return dialog;
};

test.describe('in the Salon', () => {
  notPortedYet('L4', 'the participant card, whose mask button opens A Change of Face');

  test('a seat puts a disguise on, changes it, takes it off, and the ledger remembers', async ({ page, instance }) => {
    await hang(instance, 'Count Orlov', { aliases: ['the Count'], age: 54, identity: 'A Russian count in exile.' });
    await hang(instance, 'Mrs Brown');
    const chatId = await chatWith(instance, 'At the Hotel Splendide', await character(instance, ADA));
    await page.goto(`/salon/${chatId}`);
    // The sidebar starts folded to a strip of faces; one of them unfolds it.
    await page.getByRole('button', { name: new RegExp(`^${ADA}.*, expand sidebar$`) }).click();

    let dialog = await openFace(page);
    await expect(dialog.getByText(`${ADA}, as themself`)).toBeVisible();
    await expect(dialog.getByText('Their own face — no disguise at present.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Put It On' })).toBeDisabled();
    await dialog.getByRole('group', { name: 'General' }).getByRole('button', { name: /Count Orlov/ }).click();
    const chosen = dialog.getByRole('region', { name: 'The chosen disguise' });
    await expect(chosen).toContainText('Also known as the Count');
    await expect(chosen).toContainText('age 54');
    await dialog.getByRole('button', { name: 'Put It On' }).click();
    await expect(page.getByText('The disguise is on.')).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(`${ADA}, in disguise`, { exact: true })).toBeVisible();

    dialog = await openFace(page);
    await expect(dialog.getByText(`${ADA}, presently going about as Count Orlov`)).toBeVisible();
    await expect(dialog.getByText('Nobody else is in on it.')).toBeVisible();
    await dialog.getByRole('button', { name: /Mrs Brown/ }).click();
    await dialog.getByRole('radio', { name: 'Not a word' }).click();
    await dialog.getByRole('button', { name: 'Change', exact: true }).click();
    await expect(page.getByText('A new face, and nobody the wiser.')).toBeVisible();

    dialog = await openFace(page);
    await expect(dialog.getByText(`${ADA}, presently going about as Mrs Brown`)).toBeVisible();
    await dialog.getByRole('radio', { name: 'Not a word' }).click();
    await dialog.getByRole('button', { name: 'Take It Off' }).click();
    await expect(page.getByText('The disguise is off.')).toBeVisible();

    dialog = await openFace(page);
    const before = dialog.getByRole('group', { name: 'Earlier disguises in this chat' });
    await expect(before).toHaveText(/Earlier in this chat:.*Mrs Brown — .+ to .+Count Orlov — .+ to .+/);

    const { json } = await instance.api<{ data: { rows: LedgerRow[] } }>(`/api/v1/chats/${chatId}?action=disguise-ledger`);
    const rows = json!.data.rows.map(({ kind, disguiseName, announcement }) => [kind, disguiseName, announcement]);
    expect(rows[0]).toEqual(['on', 'Count Orlov', 'swap']);
    expect(rows.at(-1)).toEqual(['off', 'Mrs Brown', 'none']);
  });
});

test.describe('in New Chat', () => {
  notPortedYet('L2', 'New Chat, whose form holds a place for "Arrives as"');

  test('a character arrives in a disguise', async ({ page, instance }) => {
    await character(instance, ADA);
    await hang(instance, 'Count Orlov');
    await page.goto('/workspace?open=salon-list');
    await page.getByRole('link', { name: 'New Chat', exact: true }).click();
    const form = page.getByRole('dialog', { name: /^Start Chat/ });
    await form.getByRole('button', { name: new RegExp(ADA) }).first().click();
    await form.getByRole('button', { name: 'More options' }).click();
    await form.getByRole('button', { name: `${ADA} As themself` }).click();
    const arrives = form.getByRole('radiogroup', { name: `How ${ADA} arrives` });
    await arrives.getByRole('radio', { name: /Count Orlov/ }).check();
    await arrives.getByRole('checkbox', { name: 'The company knows who it is' }).check();
    await expect(form.getByRole('button', { name: `${ADA} As Count Orlov` })).toBeVisible();
    await form.getByRole('button', { name: 'Start Chat' }).click();
    await expect(form).toBeHidden();

    await expect(page).toHaveURL(/chatId=/);
    const chatId = new URL(page.url()).searchParams.get('chatId');
    const { json } = await instance.api<{ data: { rows: LedgerRow[] } }>(`/api/v1/chats/${chatId}?action=disguise-ledger`);
    expect(json!.data.rows.map((one) => one.disguiseName)).toEqual(['Count Orlov']);
  });
});
