/**
 * What the transcript draws with other lanes' parts (5.0 port, lane L3): a
 * `qtap://` link to a picture (L24), and the face a seat goes about in (L16).
 */

import type { Instance } from '../support/harness';
import { expect, test } from '../support/harness';
import { picture } from '../l18/library';
import { line, makeChat, openChat, quiet, say, speak, VOICED } from './support';

test('a link to a picture in a line opens the picture over the chat', async ({ page, instance, provider }) => {
  const { json } = await instance.api<{ mountPoints: Array<{ id: string; name: string }> }>('/api/v1/mount-points');
  const store = json!.mountPoints.find((one) => one.name === 'Quilltap Uploads')!;
  const filed = await page.request.post(`/api/v1/mount-points/${store.id}/blobs`, {
    multipart: { path: 'chart.png', file: await picture('chart.png', '#2b3a67') },
  });
  expect(filed.ok()).toBe(true);
  speak(provider, 'Here is [the chart](qtap://Quilltap%20Uploads/chart.png), and [a lost one](qtap://Quilltap%20Uploads/lost.png).');
  await openChat(page, await makeChat(instance, 'A Chart of the Shoals'), 'Here is the chart');

  const said = line(page, 'Here is the chart');
  const link = said.getByRole('link', { name: 'the chart' });
  await expect(link).toHaveAttribute('title', /in the image viewer$/);
  await expect(said.getByRole('link', { name: 'a lost one' })).toHaveCount(0);
  await link.click();
  const viewer = page.getByRole('dialog');
  await expect(viewer.getByRole('img')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
  await expect(said).toBeVisible();
});

/** The seat of the voiced character puts on a disguise made for it. */
async function putOn(instance: Instance, chatId: string, name: string): Promise<void> {
  await instance.api('/api/v1/disguises', { method: 'POST', body: { name } });
  const { json } = await instance.api<{ chat: { participants: Array<{ id: string; characterId: string; character?: { name: string } }> } }>(`/api/v1/chats/${chatId}`);
  const seat = json!.chat.participants.find((one) => one.character?.name === VOICED)!;
  const { json: pool } = await instance.api<{ disguises: Array<{ name: string; mountPointId: string; path: string }> }>(`/api/v1/characters/${seat.characterId}/disguises`);
  const { mountPointId, path } = pool!.disguises.find((one) => one.name === name)!;
  await instance.api(`/api/v1/chats/${chatId}?action=disguise`, {
    method: 'POST',
    body: { participantId: seat.id, op: 'put-on', disguise: { mountPointId, path }, announce: 'none', knownTo: [], dress: false },
  });
}

test('a line goes by the face its speaker wore when it was spoken', async ({ page, instance, provider }) => {
  speak(provider, 'I am quite myself.', 'I have the honour to be a baron.');
  const chatId = await makeChat(instance, 'A Baron at the Door');
  await openChat(page, chatId, 'I am quite myself.');
  await expect(line(page, 'I am quite myself.')).toContainText(VOICED);

  await putOn(instance, chatId, 'Baron Vole');
  await say(page, 'And who are you, sir?');
  await expect(line(page, 'I have the honour to be a baron.')).toBeVisible();
  await quiet(page);
  await expect(line(page, 'I have the honour to be a baron.')).toContainText('Baron Vole');
  await expect(line(page, 'I am quite myself.')).toContainText(VOICED);
  await expect(line(page, 'I am quite myself.')).not.toContainText('Baron Vole');
});
