/** The character page's lists and dialogs (L11): subprompts, scenarios, progressions, metadata, renaming, the Inventory. */

import { escapeFrom } from '../support/dialogs';
import { expect, test } from '../support/harness';
import { card, makeCharacter, makeChat, openPage, read, section } from './arrange';

test('a subprompt is added, and edited', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Wilhelmina Ash');
  await openPage(page, made, 'Wilhelmina Ash');
  await section(page, 'Prompts');
  await page.getByRole('button', { name: 'Create First Subprompt' }).click();

  const adding = page.getByRole('dialog', { name: 'New Subprompt for Wilhelmina Ash' });
  await expect(adding.getByRole('button', { name: 'Create' })).toBeDisabled();
  await adding.getByLabel(/^Title/).fill('Keep it brief');
  await adding.getByRole('textbox', { name: 'Subprompt instruction' }).click();
  await page.keyboard.type('You answer in one line.');
  await adding.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByText('Subprompt created')).toBeVisible();
  await expect(adding).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Keep it brief' })).toBeVisible();
  const held = async () =>
    (await instance.api<{ subprompts: { title: string; content: string }[] }>(`/api/v1/characters/${made.id}/subprompts`)).json!.subprompts;
  expect(await held()).toEqual([expect.objectContaining({ title: 'Keep it brief', content: expect.stringContaining('You answer in one line.') })]);

  await page.getByRole('button', { name: 'Edit subprompt Keep it brief' }).click();
  const editing = page.getByRole('dialog', { name: 'Edit Subprompt — Wilhelmina Ash' });
  await editing.getByLabel(/^Title/).fill('Keep it very brief');
  // A stray press outside does not throw the words away (#516).
  await page.mouse.click(5, 5);
  await expect(editing.getByLabel(/^Title/)).toHaveValue('Keep it very brief');
  await editing.getByRole('button', { name: 'Update' }).click();
  await expect(editing).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Keep it very brief' })).toBeVisible();
});

test('a scenario is added, starred as the default, and deleted', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Ignatius Pell');
  await openPage(page, made, 'Ignatius Pell');
  await section(page, 'Prompts');
  const scenarios = card(page, 'Scenarios');
  await scenarios.getByRole('button', { name: '+ Add Scenario' }).click();
  const adding = page.getByRole('dialog', { name: 'Add scenario' });
  await adding.getByLabel('Title').fill('The night ferry');
  await adding.getByRole('textbox', { name: 'Scenario content' }).click();
  await page.keyboard.type('Fog on the crossing.');
  await adding.getByRole('button', { name: 'Save' }).click();
  await expect(adding).toBeHidden();
  await expect(scenarios).toContainText('Fog on the crossing.');

  await scenarios.getByRole('button', { name: 'Use The night ferry by default' }).click();
  await expect(scenarios.getByRole('button', { name: 'Stop using The night ferry by default' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await read(instance, made.id)).defaultScenarioId).toBeTruthy();

  await scenarios.getByRole('button', { name: 'Delete scenario The night ferry' }).click();
  await page.getByRole('button', { name: 'Delete scenario', exact: true }).click();
  await expect(page.getByText('Scenario deleted')).toBeVisible();
  await expect(scenarios).toContainText('No scenarios yet.');
});

test('a progression and the fact sheet share metadata.json without treading on each other', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Mortimer Dray');
  await openPage(page, made, 'Mortimer Dray');
  const metadata = async () => (await read(instance, made.id)).metadata as Record<string, unknown>;

  await page.getByRole('button', { name: '+ Add Progression' }).click();
  const adding = page.getByRole('dialog', { name: 'New progression' });
  await adding.getByLabel('Name', { exact: true }).fill('High tide');
  await adding.getByRole('button', { name: '+1 day' }).click();
  await expect(adding.getByText('As Mortimer Dray would read it now:')).toBeVisible();
  await adding.getByRole('button', { name: 'Add progression' }).click();
  await expect(page.getByText('Progression added')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'High tide' })).toBeVisible();

  await page.getByRole('button', { name: 'Edit metadata.json…' }).click();
  const sheet = page.getByRole('dialog', { name: 'metadata.json — Mortimer Dray' });
  const keys = sheet.getByLabel('Keys (a JSON object)');
  // The reserved key is the other card's.
  await expect(keys).not.toHaveValue(/progressions/);
  await keys.fill('{"berth": 4}');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('metadata.json saved.')).toBeVisible();
  await expect(card(page, 'Metadata')).toContainText('1 key: berth');
  expect(await metadata()).toMatchObject({ berth: 4, progressions: { 'high-tide': { name: 'High tide' } } });
});

test('renaming is previewed, then carried out', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Agnes Holt', { description: 'Agnes Holt keeps bees.' });
  await openPage(page, made, 'Agnes Holt');
  await section(page, 'History');
  await page.getByRole('button', { name: /^Rename \/ Replace/ }).click();
  await page.getByLabel('New Name').fill('Agnes Moor');
  await page.getByRole('button', { name: 'Preview Changes' }).click();
  await expect(page.getByRole('heading', { name: 'Preview Results' })).toBeVisible();
  expect((await read(instance, made.id)).name).toBe('Agnes Holt');
  await page.getByRole('button', { name: /^Execute \d+ Replacements$/ }).click();
  await page.getByRole('dialog').or(page.getByRole('alertdialog')).getByRole('button', { name: 'Execute', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Agnes Moor' })).toBeVisible();
  expect((await read(instance, made.id)).description).toBe('Agnes Moor keeps bees.');
});

test('the Inventory opens over the character', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Clementine Voss');
  await openPage(page, made, 'Clementine Voss');
  await page.getByRole('button', { name: /objects?$/ }).first().click();
  await expect(page.getByRole('dialog').filter({ hasText: 'Clementine Voss' })).toBeVisible();
});

test('the sections keep their distances', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Percival Lunn');
  await openPage(page, made, 'Percival Lunn');
  /** The gaps between one card and the next, and between a card's heading and its body. */
  const gaps = () =>
    page.locator('.qt-character-page').evaluate((root) => {
      const cards = [...root.querySelectorAll('.qt-section-card')].map((one) => one.getBoundingClientRect());
      const between = cards.slice(1).map((one, at) => Math.round(one.top - cards[at].bottom));
      const inside = [...root.querySelectorAll('.qt-section-card')].flatMap((one) => {
        const [head, body] = ['.qt-section-card-header', '.qt-section-card-body'].map((hook) => one.querySelector(hook)?.getBoundingClientRect());
        return head && body ? [Math.round(body.top - head.bottom)] : [];
      });
      return { between, inside };
    });
  await section(page, 'Abilities');
  await expect(card(page, 'Control')).toBeVisible();
  await expect.poll(gaps).toEqual({ between: [24, 24, 24], inside: [16, 16, 16, 16] });
});

test("the character's conversations are cards that open, and are deleted after asking", async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Theodora Wick');
  const chat = await makeChat(instance, 'Tea at the lock gates', made.id);
  await openPage(page, made, 'Theodora Wick', '?section=history&anchor=conversations');
  const tea = card(page, 'Conversations').getByRole('button').filter({ has: page.getByRole('heading', { name: 'Tea at the lock gates' }) });
  await expect(tea).toBeVisible();
  // The card ends the list: nothing is left under it but the section card's own padding.
  const under = () =>
    card(page, 'Conversations').evaluate((one) => {
      const [body, list] = [one.querySelector('.qt-section-card-body')!, [...one.querySelectorAll('.qt-entity-card')].at(-1)!];
      return Math.round(body.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom);
    });
  await expect.poll(under).toBe(0);
  await tea.getByRole('button', { name: 'Delete chat' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete chat' }).click();
  await expect(card(page, 'Conversations').getByText('No conversations with Theodora Wick yet')).toBeVisible();
  await instance.api(`/api/v1/chats/${chat}`, { expect: 404 });
});

test('Start Chat opens New Chat with the character seated', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Jemima Stroud');
  await openPage(page, made, 'Jemima Stroud');
  await page.getByRole('button', { name: 'Start Chat' }).click();
  const newChat = page.getByRole('dialog', { name: /^Start Chat/ });
  await expect(newChat).toContainText('Jemima Stroud');
  await expect(newChat.getByRole('button', { name: 'Start Chat' })).toBeEnabled();
});

test('the wardrobe opens from its figure in the header, and how they dress is set on the page', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Gideon Sorrel');
  await openPage(page, made, 'Gideon Sorrel');
  await page.getByRole('button', { name: /wardrobe items?$/ }).click();
  const wardrobe = page.getByRole('dialog').filter({ hasText: 'Outfit Builder' });
  await expect(wardrobe).toContainText('Gideon Sorrel');
  await escapeFrom(page, wardrobe);
  await expect(wardrobe).toBeHidden();

  await section(page, 'Appearance');
  await expect(card(page, 'Wardrobe').getByRole('button', { name: /^Dressing Instructions/ })).toBeVisible();
  await section(page, 'Abilities');
  await page.getByRole('checkbox', { name: /^Let this character choose their opening outfit/ }).click();
  await expect.poll(async () => (await read(instance, made.id)).canChooseOutfit).toBe(true);
});

test('the Atlas opens on what only they know', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Barnabas Yarrow');
  await openPage(page, made, 'Barnabas Yarrow');
  await section(page, 'Appearance');
  await expect(card(page, 'The Atlas')).toContainText("0 entries in Barnabas Yarrow's private atlas.");
  await page.getByRole('button', { name: 'Open atlas' }).click();
  await expect(page.getByRole('dialog').filter({ hasText: 'Atlas' })).toContainText('Barnabas Yarrow');
});

test('the Disguises open on their own shelf', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Marcus Teale');
  await openPage(page, made, 'Marcus Teale');
  await section(page, 'Appearance');
  await expect(card(page, 'Disguises')).toContainText("0 disguises kept in Marcus Teale's own vault.");
  await page.getByRole('button', { name: 'Open disguises' }).click();
  await expect(page.getByRole('dialog').filter({ hasText: 'New disguise' })).toContainText('Marcus Teale');
});

test('the depiction guidelines and the timestamps save themselves', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Lavinia Croft');
  await openPage(page, made, 'Lavinia Croft');
  await section(page, 'Appearance');
  const guidelines = page.getByRole('textbox', { name: 'Depiction Guidelines (the Ariel Clause)' });
  await guidelines.click();
  await page.keyboard.type('Never without the hat.');
  await expect
    .poll(async () => (await instance.api<{ content: string }>(`/api/v1/characters/${made.id}?action=depiction-guidelines`)).json?.content.trim())
    .toBe('Never without the hat.');
  await section(page, 'Chat Defaults');
  await card(page, 'Timestamps').getByRole('radio', { name: /^Every Message/ }).click();
  await expect.poll(async () => (await read(instance, made.id)).defaultTimestampConfig).toMatchObject({ mode: 'EVERY_MESSAGE' });
  await card(page, 'Timestamps').getByRole('radio', { name: /^Disabled/ }).click();
  await expect.poll(async () => (await read(instance, made.id)).defaultTimestampConfig ?? null).toBeNull();
});

test('the default image profile saves as it is chosen, and can be none again', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Cressida Loam');
  const { json: key } = await instance.api<{ apiKey?: { id: string }; id?: string }>('/api/v1/api-keys', {
    method: 'POST',
    body: { provider: 'OPENAI', label: 'Easel key', apiKey: 'not-a-real-key' },
  });
  await instance.api('/api/v1/image-profiles', {
    method: 'POST',
    body: { name: 'The Brass Easel', provider: 'OPENAI', apiKeyId: key?.apiKey?.id ?? key?.id, modelName: 'gpt-image-1', parameters: {} },
  });
  await openPage(page, made, 'Cressida Loam');
  await section(page, 'Chat Defaults');
  const picker = page.getByRole('combobox', { name: 'Image profile' });
  await picker.selectOption({ label: 'The Brass Easel (gpt-image-1)' });
  await expect.poll(async () => (await read(instance, made.id)).defaultImageProfileId ?? null).not.toBeNull();
  await picker.selectOption({ label: 'No image generation' });
  await expect.poll(async () => (await read(instance, made.id)).defaultImageProfileId ?? null).toBeNull();
});
