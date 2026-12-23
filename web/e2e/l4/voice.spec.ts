/**
 * In Their Own Words (5.0 port, lane L4): a line typed as a character the
 * operator has taken over is looked at before it goes, and may be said again
 * by the character's own model.
 */

import { expect, recordedDifference, test } from '../support/harness';
import { card, composer, line, makeChat, openChat, openDrawer, say, speak, VOICED } from './support';

const OPENING = 'The kettle is on.';

test.describe('a line typed for a seat taken over', () => {
  recordedDifference('React gives the floor away at the next read of the chat (web/port/L4/divergences.md, "The floor")');

  test('a line is reviewed before it is sent, and goes as written', async ({ page, instance, provider }) => {
    await instance.api('/api/v1/settings/chat', { method: 'PUT', body: { impersonationVoiceMode: 'ask' } });
    const chatId = await makeChat(instance, 'Elocution');
    speak(provider, OPENING, 'Hear, hear.');
    await openChat(page, chatId, OPENING);
    await openDrawer(page);
    await card(page, VOICED).getByRole('button', { name: `Speak as ${VOICED}`, exact: true }).click();
    await expect(page.getByRole('img', { name: `Speaking as ${VOICED}` })).toBeVisible();

    await say(page, 'I say.');
    const review = page.getByRole('dialog', { name: `In ${VOICED}'s own words` });
    await expect(review).toContainText('Would be spoken through');
    await expect(line(page, 'I say.')).toHaveCount(0);
    await review.getByRole('button', { name: 'Edit original' }).click();
    await expect(review).toBeHidden();
    await expect(composer(page)).toHaveText('I say.');

    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await review.getByRole('textbox', { name: 'Your draft' }).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' What?');
    await review.getByRole('button', { name: 'Send as written' }).click();
    await expect(review).toBeHidden();
    await expect(line(page, 'I say. What?')).toContainText(VOICED);
    await expect(composer(page)).toHaveText('');
  });

  test('a line is said again by the character’s own model, seen, and sent', async ({ page, instance, provider }) => {
    await instance.api('/api/v1/settings/chat', { method: 'PUT', body: { impersonationVoiceMode: 'ask' } });
    const chatId = await makeChat(instance, 'Better Said');
    speak(provider, OPENING, 'Hear, hear.');
    await openChat(page, chatId, OPENING);
    await openDrawer(page);
    await card(page, VOICED).getByRole('button', { name: `Speak as ${VOICED}`, exact: true }).click();
    await expect(page.getByRole('img', { name: `Speaking as ${VOICED}` })).toBeVisible();
    await say(page, 'I never touched the silver.');
    const review = page.getByRole('dialog', { name: `In ${VOICED}'s own words` });
    provider.reply = () => 'Silver? One has never so much as polished it.';
    await review.getByRole('button', { name: 'Restate in their voice' }).click();
    await expect(review.getByText(`What ${VOICED} will say`)).toBeVisible();
    await expect(review.getByText('One has never so much as polished it.')).toBeVisible();
    await expect(line(page, 'One has never so much as polished it.')).toHaveCount(0);
    // It may be changed before it goes.
    await review.getByRole('textbox', { name: `What ${VOICED} will say` }).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' Ever.');
    await review.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(review).toBeHidden();
    await expect(line(page, 'One has never so much as polished it. Ever.')).toContainText(VOICED);
  });
});
