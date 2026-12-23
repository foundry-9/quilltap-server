/**
 * The image profile a new chat is given (5.0 port, lane L22): the picker in
 * the New Chat dialog, which is lane L2's.
 */

import { expect, test } from '../support/harness';

test('a new chat is given the image profile chosen for it', async ({ page, instance }) => {
  // A made-up phrase, never used: nothing here asks a provider for a picture.
  await instance.api('/api/v1/api-keys', { method: 'POST', expect: 201, body: { label: 'Easel', provider: 'OPENAI', apiKey: 'not-a-key-only-a-pretence' } });
  const keys = await instance.api<{ apiKeys: { id: string; label: string }[] }>('/api/v1/api-keys');
  await instance.api('/api/v1/image-profiles', {
    method: 'POST',
    expect: 201,
    body: { name: 'Gallery', provider: 'OPENAI', modelName: 'gpt-image-1', apiKeyId: keys.json?.apiKeys.find((key) => key.label === 'Easel')?.id, parameters: {} },
  });
  await instance.api('/api/v1/characters', {
    method: 'POST',
    body: { name: 'Odile Marchbanks', title: 'Harbour pilot', personality: 'Dry and exact.', description: 'A pilot.', controlledBy: 'llm' },
  });

  await page.goto('/workspace?open=salon-list');
  await page.getByRole('complementary', { name: 'Main navigation' }).getByRole('button', { name: 'Conversations' }).click();
  await page.getByRole('menuitem', { name: 'New Chat…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /Odile Marchbanks/ }).click();
  await dialog.getByRole('button', { name: 'More options' }).click();
  await dialog.getByRole('combobox', { name: 'Image profile' }).selectOption({ label: 'Gallery (gpt-image-1)' });
  await expect(dialog.getByText('Gallery', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Start Chat' }).click();
  await expect(dialog).toBeHidden();

  const chosen = async () => {
    const chats = await instance.api<{ chats: { id: string }[] }>('/api/v1/chats');
    const id = chats.json?.chats[0]?.id;
    return id ? (await instance.api(`/api/v1/chats/${id}`)).text : '';
  };
  const profile = (await instance.api<{ profiles: { id: string }[] }>('/api/v1/image-profiles')).json?.profiles[0]?.id;
  await expect.poll(chosen).toContain(`"imageProfileId":"${profile}"`);
});
