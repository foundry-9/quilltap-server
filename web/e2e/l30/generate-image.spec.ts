/**
 * The Generate Image studio (5.0 port, lane L30): a picture is generated from
 * options changed for it alone and found in the attempt log, a character is
 * put into the prompt by name, and a refusal is kept beside the try that
 * worked. The pictures come from the provider stand-in.
 */

import { expect, notPortedYetStep, test } from '../support/harness';
import { PROFILE, SITTER, attempts, generateButton, openStudio, promptBox } from './studio';

test('with no image profile there is nothing to paint with', async ({ page }) => {
  await page.goto('/workspace?open=generate-image');
  await expect(page.getByRole('tab', { name: 'Generate Image' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Generate Image', level: 1 })).toBeVisible();
  await expect(page.getByText('No image profiles available. Create one in Settings first.')).toBeVisible();
  await expect(page.getByText('Nothing painted yet. Enter a prompt and press Generate.')).toBeVisible();
  await promptBox(page).fill('A lighthouse');
  await expect(generateButton(page)).toBeDisabled();

  await page.getByRole('link', { name: 'Back to Home' }).click();
  await expect(page.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true');
});

test('a picture is generated from options, and found in the attempt log', async ({ page, instance, provider, ui }) => {
  await openStudio(page, instance);

  // The default profile is chosen, and its saved options shown.
  await expect(page.getByRole('combobox', { name: 'Image profile' }).getByRole('option', { selected: true })).toHaveText(
    `${PROFILE} (gpt-image-1) [Default]`,
  );
  const quality = page.getByRole('combobox', { name: 'Quality' });
  await expect(quality).toHaveValue('low');
  await expect(generateButton(page)).toBeDisabled();

  await test.step('change the options for this picture', async () => {
    await quality.selectOption('high');
    await page.getByRole('combobox', { name: 'Default Size' }).selectOption('1536x1024');
    await expect(page.getByText('2 changed from the profile')).toBeVisible();
    await page.getByRole('combobox', { name: 'Images:' }).selectOption('2');
    await promptBox(page).fill('  A lighthouse at dusk  ');
  });

  await test.step('watch it run', async () => {
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    const paint = provider.painting;
    provider.painting = async (body) => {
      await held;
      return paint(body);
    };
    await generateButton(page).click();
    await expect(page.getByRole('button', { name: 'Generating...' })).toBeDisabled();
    await expect(attempts(page)).toHaveAttribute('aria-busy', 'true');
    await expect(attempts(page).getByRole('status')).toContainText('Waiting on the provider — ');
    finish();
  });

  const entry = attempts(page);
  await expect(entry).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('heading', { name: 'Attempts (1)' })).toBeVisible();
  await expect(entry).toContainText(PROFILE);
  await expect(entry).toContainText('OPENAI · gpt-image-1 · 2 pictures');
  await expect(entry.getByText('quality: high')).toBeVisible();
  await expect(entry.getByText('size: 1536x1024')).toBeVisible();
  const pictures = entry.getByRole('img', { name: 'A lighthouse at dusk' });
  await expect(pictures).toHaveCount(2);
  for (const picture of await pictures.all()) {
    await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(64);
  }
  expect(provider.imageRequests).toMatchObject([
    { model: 'gpt-image-1', prompt: 'A lighthouse at dusk', n: 2, quality: 'high', size: '1536x1024' },
  ]);

  await test.step('download it', async () => {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      entry.getByRole('button', { name: 'Download picture' }).first().click(),
    ]);
    expect(file.suggestedFilename()).toMatch(/\.webp$/);
  });

  await notPortedYetStep(ui, 'L3', 'the picture, full screen', async () => {
    await entry.getByRole('button', { name: 'View picture' }).first().click();
    await expect(page.getByRole('dialog').getByRole('img')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  await test.step('the profile is left as it was saved', async () => {
    await page.getByRole('button', { name: "Restore the profile's settings" }).click();
    await expect(quality).toHaveValue('low');
    await expect(page.getByText('changed from the profile')).toBeHidden();
    const saved = await instance.api<{ profiles: Array<{ parameters: unknown }> }>('/api/v1/image-profiles');
    expect(saved.json?.profiles).toMatchObject([{ parameters: { quality: 'low' } }]);
  });
});

test('a character is put into the prompt by name, at the caret', async ({ page, instance, provider }) => {
  await openStudio(page, instance);
  await promptBox(page).fill('A portrait of , smiling');
  await promptBox(page).evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(14, 14));

  await page.getByRole('button', { name: 'Other Characters...' }).click();
  await page.getByRole('textbox', { name: 'Search characters' }).fill('zzz');
  await expect(page.getByText('No matches found')).toBeVisible();
  await page.getByRole('textbox', { name: 'Search characters' }).fill('arAM');
  await page.getByRole('button', { name: SITTER }).click();
  await expect(page.getByRole('textbox', { name: 'Search characters' })).toBeHidden();
  await expect(promptBox(page)).toHaveValue(`A portrait of {{${SITTER}}}, smiling`);
  await expect(promptBox(page)).toBeFocused();
  await page.keyboard.type(' in the rain');
  await expect(promptBox(page)).toHaveValue(`A portrait of {{${SITTER}}} in the rain, smiling`);

  // The name is written out by the prompt crafter, which the stand-in answers for.
  const crafted = 'A tall woman in a green travelling coat, in the rain, smiling.';
  provider.reply = crafted;
  await generateButton(page).click();
  await expect(attempts(page)).toHaveAttribute('aria-busy', 'false');
  await attempts(page).getByText('The prompt as sent').click();
  await expect(attempts(page).getByText(crafted)).toBeVisible();
  expect(provider.imageRequests).toMatchObject([{ prompt: crafted }]);

  // The list closes when the press lands elsewhere.
  await page.getByRole('button', { name: 'Other Characters...' }).click();
  await expect(page.getByRole('textbox', { name: 'Search characters' })).toBeVisible();
  await page.getByRole('heading', { name: 'Generate Image', level: 1 }).click();
  await expect(page.getByRole('textbox', { name: 'Search characters' })).toBeHidden();
});

test('a try that fails stays in the log, with what the provider said', async ({ page, instance, provider }) => {
  await openStudio(page, instance);
  await promptBox(page).fill('A brass band on the pier');
  provider.painting = () => ({ status: 400, message: 'The canvas is not of a permitted size.' });
  await generateButton(page).click();

  const alert = attempts(page).getByRole('alert');
  await expect(alert).toContainText(
    'Failed while waiting on the provider: The provider rejected the request; an option may not suit this model.',
  );
  await expect(alert).toContainText('The provider said: ');
  await expect(alert).toContainText('The canvas is not of a permitted size.');

  provider.reset();
  await page.getByRole('button', { name: 'Generate Again' }).click();
  await expect(page.getByRole('heading', { name: 'Attempts (2)' })).toBeVisible();
  // Newest first.
  await expect(attempts(page).first().getByRole('img', { name: 'A brass band on the pier' })).toBeVisible();
  await expect(attempts(page).last().getByRole('alert')).toBeVisible();
});

test('the parts of the studio stand apart', async ({ page, instance, provider }) => {
  await openStudio(page, instance);
  await promptBox(page).fill('A kite');
  await generateButton(page).click();
  await expect(attempts(page)).toHaveAttribute('aria-busy', 'false');
  await generateButton(page).click();
  await expect(attempts(page)).toHaveCount(2);
  await expect.poll(() => provider.imageRequests.length).toBe(2);

  const box = async (locator: ReturnType<typeof promptBox>) => {
    const found = await locator.boundingBox();
    if (!found) throw new Error('not on screen');
    return found;
  };
  const gap = async (above: ReturnType<typeof promptBox>, below: ReturnType<typeof promptBox>) => {
    const [upper, lower] = [await box(above), await box(below)];
    return Math.round(lower.y - (upper.y + upper.height));
  };
  // The spacing React's stack gives: 0.75rem between entries, 1rem between the form's parts.
  await expect.poll(() => gap(attempts(page).first(), attempts(page).last())).toBe(12);
  const options = page.locator('.qt-card', { hasText: 'Options for this picture' }).last();
  await expect.poll(() => gap(options, page.getByText('Quick Insert'))).toBe(16);
  // The search and the prompt share a row at this width.
  await expect
    .poll(async () => (await box(promptBox(page))).x - (await box(page.getByRole('button', { name: 'Other Characters...' }))).x)
    .toBeGreaterThan(150);
});
