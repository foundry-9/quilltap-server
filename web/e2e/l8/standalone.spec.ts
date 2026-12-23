/**
 * Document Mode without a chat (5.0 port, lane L8). What matters is the file:
 * each test reads it back through the API.
 */

import { mkdtemp, readdir, rm, symlink, utimes, writeFile as writeOnDisk } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Page } from '@playwright/test';

import { expect, recordedDifference, test, type Instance } from '../support/harness';
import { addressOf, button, diagram, editor, leaveEditor, makeStore, openFile, openPicker, pickFile, readFile, source, status, takeABreath, typeAtEnd, watchWrites, writeFile, type Store } from './documents';

/** Markdown the rich editor would write another way, with policy flags in its frontmatter. */
const FRONTMATTER = '---\ntitle:   "The Brass Orchard"\ncharacter_read: false\nembed:    false\ntags: [pears, plums]\n---\n';
const AWKWARD = `${FRONTMATTER}
# The Brass Orchard

* pears
* plums
   * damsons, tart

|Tree|Fruit|
|:-|-:|
|Pear|12|

***

<details><summary>Hidden</summary>under the leaf</details>

\`\`\`mermaid
graph TD; A-->B
\`\`\`

\`\`\`js
let  a = 1
\`\`\`

A word with_under_scores and a * star.
`;

let store: Store;
test.beforeEach(async ({ instance }) => {
  store = await makeStore(instance, `The Potting Shed ${(shed += 1)}`);
});
let shed = 0;

test('a document is found from the rail, edited, saved on leaving it, and there after a reload', async ({ page, instance }) => {
  await writeFile(instance, store, 'letters/quay.md', 'It rained on the quay.');
  await page.goto('/workspace');
  await pickFile(page, store, 'letters', 'quay.md');

  await expect(editor(page)).toHaveText('It rained on the quay.');
  await expect(page.getByRole('tab', { name: /quay/ })).toBeVisible();
  await expect(status(page, '5 words')).toBeVisible();
  await expect(status(page, 'Saved')).toBeVisible();

  await typeAtEnd(page, ' All night.');
  await expect(status(page, 'Unsaved')).toBeVisible();
  await leaveEditor(page);
  await expect(status(page, 'Unsaved')).toHaveCount(0);
  await expect.poll(() => readFile(instance, store, 'letters/quay.md')).toBe('It rained on the quay. All night.');

  await page.reload();
  await expect(editor(page)).toHaveText('It rained on the quay. All night.');
});

test('a document only looked at is never written', async ({ page, instance }) => {
  await writeFile(instance, store, 'orchard.md', AWKWARD);
  const writes = watchWrites(page);
  await openFile(page, store, 'orchard.md', 'damsons, tart');
  await expect(page.getByText('Document Info')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'false' }).first()).toBeVisible();
  await editor(page).getByText('damsons, tart').click();
  await leaveEditor(page);
  await button(page, 'Read').click();
  await expect(page.getByRole('region', { name: 'Document reading view' })).toContainText('damsons, tart');
  await button(page, 'Exit document mode').click();
  await expect(page.getByRole('tab', { name: /orchard/ })).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await readFile(instance, store, 'orchard.md')).toBe(AWKWARD);
});

test('an edit of the source changes only what was typed', async ({ page, instance }) => {
  await writeFile(instance, store, 'source.md', AWKWARD);
  await openFile(page, store, 'source.md', 'damsons, tart');
  await button(page, 'Edit markdown source').click();
  const text = await source(page).inputValue();
  expect(text.startsWith(FRONTMATTER)).toBe(true);
  await source(page).fill(AWKWARD.replace('tart', 'sweet'));
  await expect(status(page, 'Unsaved')).toBeVisible();
  await button(page, 'Switch to rich text editor').click();
  await expect(editor(page)).toContainText('damsons, sweet');
  await expect.poll(() => readFile(instance, store, 'source.md')).toBe(AWKWARD.replace('tart', 'sweet'));
});

test('an edit in the rich editor changes only the line it was made on', async ({ page, instance }) => {
  await writeFile(instance, store, 'rich.md', AWKWARD);
  await openFile(page, store, 'rich.md', 'damsons, tart');
  await editor(page).getByText('A word with').click();
  await takeABreath(page);
  await page.keyboard.press('End');
  await page.keyboard.type(' Truly.');
  await leaveEditor(page);
  await expect.poll(() => readFile(instance, store, 'rich.md')).toBe(AWKWARD.replace('* star.', '* star. Truly.'));
});

test('two documents open at once each keep their own words', async ({ page, instance }) => {
  await writeFile(instance, store, 'one.md', 'First.');
  await writeFile(instance, store, 'two.md', 'Second.');
  await openFile(page, store, 'one.md', 'First.');
  await pickFile(page, store, '', 'two.md');
  const writes = watchWrites(page);
  const shown = page.getByRole('textbox', { name: 'Document editor' }).and(page.locator(':visible'));

  await page.getByRole('tab', { name: /one/ }).click();
  await expect(shown).toHaveText('First.');
  await shown.click();
  await takeABreath(page);
  await page.keyboard.press('End');
  await page.keyboard.type(' Mine.');
  await takeABreath(page);
  await page.getByRole('tab', { name: /two/ }).click();
  await expect(shown).toHaveText('Second.');
  await shown.click();
  await takeABreath(page);
  await page.keyboard.press('End');
  await page.keyboard.type(' Yours.');
  await takeABreath(page);
  await page.getByRole('tab', { name: /one/ }).click();

  await expect.poll(() => readFile(instance, store, 'one.md')).toBe('First. Mine.');
  await expect.poll(() => readFile(instance, store, 'two.md')).toBe('Second. Yours.');
  expect(writes.map(({ filePath, content }) => [filePath, content])).toEqual([
    ['one.md', 'First. Mine.'],
    ['two.md', 'Second. Yours.'],
  ]);
});

test('a path the store refuses is answered as such, on both routes, naming no place on disk', async ({ instance }) => {
  const folder = await mkdtemp(join(tmpdir(), 'quilltap-l8-'));
  const outside = await mkdtemp(join(tmpdir(), 'quilltap-l8-outside-'));
  try {
    await writeOnDisk(join(folder, 'notes.md'), 'A file.');
    await symlink(outside, join(folder, 'way-out'));
    const { id } = await makeStore(instance, `The Cellar ${(shed += 1)}`, folder);
    const made = await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name: 'Hester Quill' } });
    const chat = await instance.api<{ chat: { id: string } }>('/api/v1/chats', {
      method: 'POST',
      body: { title: 'By the Stairs', participants: [{ type: 'CHARACTER', characterId: made.json!.character.id, controlledBy: 'user' }] },
    });
    for (const route of ['/api/v1/documents', `/api/v1/chats/${chat.json!.chat.id}`]) {
      for (const filePath of ['../escaped.md', 'way-out/new.md', 'notes.md/deep.md']) {
        for (const createOnly of [undefined, true]) {
          const { json } = await instance.api(`${route}?action=write-document`, {
            method: 'POST',
            expect: 400,
            body: { filePath, scope: 'document_store', mountPoint: id, content: 'x', createOnly },
          });
          const said = JSON.stringify(json);
          expect(said).toContain(`Could not write ${filePath}: `);
          expect(said).not.toMatch(/quilltap-l8|\/(private|var|tmp)\//);
        }
      }
    }
    expect(await readdir(outside)).toEqual([]);
  } finally {
    for (const place of [folder, outside]) await rm(place, { recursive: true, force: true });
  }
});

test.describe('a document changed elsewhere while it holds unsaved words', () => {
  /** Mine typed, theirs written behind it, and the save that finds out. */
  async function clash(page: Page, instance: Instance): Promise<void> {
    await writeFile(instance, store, 'shared.md', 'As it was.');
    await openFile(page, store, 'shared.md', 'As it was.');
    await writeFile(instance, store, 'shared.md', 'A character wrote this.');
    await typeAtEnd(page, ' And I this.');
    await leaveEditor(page);
    await expect(page.getByText('Another hand has been at this document.')).toBeVisible();
    await expect(status(page, 'Changed elsewhere')).toBeVisible();
    await expect(editor(page)).toHaveText('As it was. And I this.');
    expect(await readFile(instance, store, 'shared.md')).toBe('A character wrote this.');
  }
  const settled = (page: Page) => expect(page.getByText('Another hand has been at this document.')).toHaveCount(0);

  test('mine is kept when I say so, and saving goes on', async ({ page, instance }) => {
    await clash(page, instance);
    await button(page, 'Keep mine, replace theirs').click();
    await settled(page);
    await expect.poll(() => readFile(instance, store, 'shared.md')).toBe('As it was. And I this.');
    await typeAtEnd(page, ' Again.');
    await leaveEditor(page);
    await expect.poll(() => readFile(instance, store, 'shared.md')).toBe('As it was. And I this. Again.');
  });

  test('theirs is taken when I say so', async ({ page, instance }) => {
    await clash(page, instance);
    await button(page, 'Take theirs, discard mine').click();
    await settled(page);
    await expect(editor(page)).toHaveText('A character wrote this.');
    await expect(status(page, 'Saved')).toBeVisible();
    expect(await readFile(instance, store, 'shared.md')).toBe('A character wrote this.');
  });

  test('both are kept, mine under another name', async ({ page, instance }) => {
    await writeFile(instance, store, 'shared (my copy).md', 'An older copy.');
    await clash(page, instance);
    await button(page, 'Keep both').click();
    await expect(page.getByText('Your version has been filed as "shared (my copy 2).md".')).toBeVisible();
    await settled(page);
    await expect(editor(page)).toHaveText('A character wrote this.');
    expect(await readFile(instance, store, 'shared.md')).toBe('A character wrote this.');
    expect(await readFile(instance, store, 'shared (my copy).md')).toBe('An older copy.');
    expect(await readFile(instance, store, 'shared (my copy 2).md')).toBe('As it was. And I this.');
  });

  test('mine is written even when it is the text I opened', async ({ page, instance }) => {
    await clash(page, instance);
    await editor(page).click();
    await page.keyboard.press('ControlOrMeta+End');
    for (let key = 0; key < ' And I this.'.length; key++) await page.keyboard.press('Backspace');
    await expect(editor(page)).toHaveText('As it was.');
    await takeABreath(page);
    await button(page, 'Keep mine, replace theirs').click();
    await settled(page);
    await expect.poll(() => readFile(instance, store, 'shared.md')).toBe('As it was.');
  });

  test('a copy never replaces a file in a folder on disk, not even one dated 1970', async ({ page, instance }) => {
    const folder = await mkdtemp(join(tmpdir(), 'quilltap-l8-'));
    try {
      const held = join(folder, 'shared (my copy).md');
      await writeOnDisk(held, 'An older copy.');
      await utimes(held, new Date(0), new Date(0));
      store = await makeStore(instance, `The Attic ${(shed += 1)}`, folder);
      await clash(page, instance);
      await button(page, 'Keep both').click();
      await settled(page);
      await expect(editor(page)).toHaveText('A character wrote this.');
      expect(await readFile(instance, store, 'shared (my copy).md')).toBe('An older copy.');
      expect(await readFile(instance, store, 'shared (my copy 2).md')).toBe('As it was. And I this.');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  test('nothing is written until I choose: not by the clock, by leaving, nor by closing', async ({ page, instance }) => {
    await page.clock.install();
    await clash(page, instance);
    const writes = watchWrites(page);
    await typeAtEnd(page, ' And more.');
    await takeABreath(page);
    await page.clock.fastForward(31_000);
    await page.clock.fastForward(31_000);
    await leaveEditor(page);
    await button(page, 'Exit document mode').click();
    await expect(page.getByText(/^This document was altered elsewhere, so it stays open/).first()).toBeVisible();
    await page.getByRole('tab', { name: /shared/ }).focus();
    await page.keyboard.press('Delete');
    await expect(editor(page)).toHaveText('As it was. And I this. And more.');
    expect(writes).toEqual([]);
    expect(await readFile(instance, store, 'shared.md')).toBe('A character wrote this.');
    await button(page, 'Keep mine, replace theirs').click();
    await expect.poll(() => readFile(instance, store, 'shared.md')).toBe('As it was. And I this. And more.');
  });
});

test('a document left open saves itself half a minute after the last key, once', async ({ page, instance }) => {
  await writeFile(instance, store, 'slow.md', 'Slowly.');
  await page.clock.install();
  await openFile(page, store, 'slow.md', 'Slowly.');
  const writes = watchWrites(page);
  await typeAtEnd(page, ' Surely.');
  await expect(status(page, 'Unsaved')).toBeVisible();
  await takeABreath(page);
  await page.clock.fastForward(20_000);
  await page.keyboard.type(' So.');
  await takeABreath(page);
  await page.clock.fastForward(20_000);
  expect(writes).toEqual([]);
  await page.clock.fastForward(11_000);
  await expect.poll(() => readFile(instance, store, 'slow.md')).toBe('Slowly. Surely. So.');
  expect(writes.map(({ content }) => content)).toEqual(['Slowly. Surely. So.']);
});

test('a refused save keeps the words, says why, and holds the tab open', async ({ page, instance }) => {
  await writeFile(instance, store, 'stubborn.md', 'Before.');
  await openFile(page, store, 'stubborn.md', 'Before.');
  await page.route(/action=write-document/, (route) => route.fulfill({ status: 503, json: { error: 'The shelves are being dusted' } }));
  await typeAtEnd(page, ' After.');
  await button(page, 'Exit document mode').click();
  await expect(page.getByText('The shelves are being dusted').first()).toBeVisible();
  await expect(page.getByText('The Librarian could not file your latest changes').first()).toBeVisible();
  await expect(editor(page)).toHaveText('Before. After.');

  await page.unroute(/action=write-document/);
  await button(page, 'Exit document mode').click();
  await expect(page.getByRole('tab', { name: /stubborn/ })).toHaveCount(0);
  expect(await readFile(instance, store, 'stubborn.md')).toBe('Before. After.');
});

test('a document is renamed with its unsaved words, and deleted after a yes', async ({ page, instance }) => {
  await writeFile(instance, store, 'draft.md', 'A start.');
  await openFile(page, store, 'draft.md', 'A start.');
  await typeAtEnd(page, ' And on.');
  await button(page, 'draft.md').click();
  await page.getByRole('textbox', { name: 'Document title' }).fill('chapter');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: /chapter/ })).toBeVisible();
  expect(await readFile(instance, store, 'chapter.md')).toBe('A start. And on.');

  await typeAtEnd(page, ' Later.');
  await leaveEditor(page);
  await expect.poll(() => readFile(instance, store, 'chapter.md')).toBe('A start. And on. Later.');

  await button(page, 'Delete document').click();
  const question = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: 'This removes the underlying file and cannot be undone.' });
  await question.getByRole('button', { name: 'Delete document' }).click();
  await expect(page.getByRole('tab', { name: /chapter/ })).toHaveCount(0);
  const gone = await instance.api('/api/v1/documents?action=read-document', {
    method: 'POST',
    body: { filePath: 'chapter.md', scope: 'document_store', mountPoint: store.id },
    expect: 404,
  });
  expect(gone.status).toBe(404);
});

test('a JSON file keeps its bytes round an edit', async ({ page, instance }) => {
  const json = '{\r\n\t"trees": 3,\r\n\t"wound":   true\r\n}\r\n';
  await writeFile(instance, store, 'orchard.json', json);
  await page.goto(addressOf(store, 'orchard.json'));
  const code = page.getByRole('textbox', { name: 'Document content' });
  await expect(code).toContainText('trees');
  await expect(status(page, 'JSON')).toBeVisible();
  await code.getByText('3', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('4');
  await leaveEditor(page);
  await expect.poll(() => readFile(instance, store, 'orchard.json')).toBe(json.replace('3', '34'));
});

test('a plain file keeps its bytes round an edit, and an emptied one is empty', async ({ page, instance }) => {
  await writeFile(instance, store, 'list.txt', '* not a list\n\n\n  two  spaces\n');
  await page.goto(addressOf(store, 'list.txt'));
  const text = page.getByRole('textbox', { name: 'Document content' });
  await expect(text).toHaveValue('* not a list\n\n\n  two  spaces\n');
  await text.press('ControlOrMeta+End');
  await text.press('ControlOrMeta+ArrowDown');
  await page.keyboard.type('end');
  await leaveEditor(page);
  await expect.poll(() => readFile(instance, store, 'list.txt')).toBe('* not a list\n\n\n  two  spaces\nend');
  await text.fill('');
  await leaveEditor(page);
  await expect.poll(() => readFile(instance, store, 'list.txt')).toBe('');
});

test('a diagram file draws, and draws again when its source changes', async ({ page, instance }) => {
  await writeFile(instance, store, 'flow.mmd', 'graph TD\n  Seed --> Pear\n');
  await page.goto(addressOf(store, 'flow.mmd'));
  const drawing = page.getByRole('region', { name: 'Diagram drawing' });
  await expect(diagram(drawing)).toContainText('Pear');
  await page.getByRole('textbox', { name: 'Diagram source' }).fill('graph TD\n  Seed --> Quince\n');
  await expect(diagram(drawing)).toContainText('Quince');
  await leaveEditor(page);
  await expect.poll(() => readFile(instance, store, 'flow.mmd')).toBe('graph TD\n  Seed --> Quince\n');

  await drawing.getByRole('button', { name: 'Enlarge' }).click();
  const lightbox = page.getByRole('dialog', { name: 'Diagram, enlarged' });
  await expect(lightbox).toContainText('Quince');
  await lightbox.getByRole('button', { name: '100%' }).click();
  await expect(lightbox.getByLabel('Zoom 100%')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(lightbox).toHaveCount(0);
  await expect(diagram(drawing)).toBeFocused();
});

test('the reading view draws a fence and a diagram beside the document', async ({ page, instance }) => {
  await writeFile(instance, store, 'diagrams/leaf.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><circle cx="9" cy="9" r="4"/><text x="2" y="18">leaf</text></svg>');
  await writeFile(instance, store, 'notes/plan.md', 'The plan.\n\n```dot\ndigraph { Root -> Branch }\n```\n\n![A leaf](../diagrams/leaf.svg)\n');
  await openFile(page, store, 'notes/plan.md', 'The plan.');
  await button(page, 'Read').click();
  const reading = page.getByRole('region', { name: 'Document reading view' });
  await expect(diagram(reading).first()).toContainText('Branch');
  await expect(reading.getByRole('figure', { name: 'A leaf' })).toContainText('leaf');
});

test('a new blank document is made once, and is the same one after a reload', async ({ page, instance }) => {
  await page.goto('/workspace');
  await openPicker(page);
  await page.getByRole('dialog', { name: 'Open Document' }).getByRole('button', { name: /^New blank document/ }).click();
  await expect(editor(page)).toHaveText('');
  await expect(status(page, '0 words')).toBeVisible();
  await typeAtEnd(page, 'A beginning.');
  await leaveEditor(page);
  await expect(status(page, 'Unsaved')).toHaveCount(0);
  await expect(status(page, 'Saved')).toBeVisible();
  await page.reload();
  await expect(editor(page)).toHaveText('A beginning.');
  const { json } = await instance.api<{ content: string }>('/api/v1/documents?action=read-document', {
    method: 'POST',
    body: { filePath: 'Untitled Document.md', scope: 'general' },
  });
  expect(json!.content).toBe('A beginning.');
  await instance.api('/api/v1/documents?action=read-document', { method: 'POST', body: { filePath: 'Untitled Document 1.md', scope: 'general' }, expect: 404 });
});

test.describe('an edit that is the first thing done to a document', () => {
  // React takes it for the document read back, and says Saved without saving it.
  recordedDifference('web/port/L8/divergences.md, "The first edit is always an edit"');

  test('a block button pressed before the text is clicked is saved', async ({ page, instance }) => {
    await writeFile(instance, store, 'heading.md', 'A line.');
    await openFile(page, store, 'heading.md', 'A line.');
    await button(page, 'Heading 1 (H1)').click();
    await expect(page.getByRole('heading', { name: 'A line.' })).toBeVisible();
    await button(page, 'Exit document mode').click();
    await expect(page.getByRole('tab', { name: /heading/ })).toHaveCount(0);
    expect(await readFile(instance, store, 'heading.md')).toBe('# A line.');
  });

  test('frontmatter pasted into a blank document is written once', async ({ page, context, instance }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await writeFile(instance, store, 'blank.md', '');
    await page.goto(addressOf(store, 'blank.md'));
    await editor(page).click();
    await page.evaluate(() => navigator.clipboard.writeText('---\nembed: false\n---\n\nHello'));
    await page.keyboard.press('ControlOrMeta+v');
    await expect(editor(page)).toContainText('Hello');
    await takeABreath(page);
    await page.keyboard.type(' you');
    await leaveEditor(page);
    await expect.poll(() => readFile(instance, store, 'blank.md')).toContain('Hello you');
    expect((await readFile(instance, store, 'blank.md')).match(/embed: false/g)).toHaveLength(1);
  });

  test('text under a frontmatter fence that ends the file goes on a line of its own', async ({ page, instance }) => {
    const fence = '---\ncharacter_read: false\n---';
    await writeFile(instance, store, 'flags.md', fence);
    await page.goto(addressOf(store, 'flags.md'));
    await expect(page.getByText('Document Info')).toBeVisible();
    await editor(page).click();
    await page.keyboard.type('Private.');
    await leaveEditor(page);
    await expect.poll(() => readFile(instance, store, 'flags.md')).toBe(`${fence}\nPrivate.`);
  });
});

test("the picker's shelves stand apart, not edge to edge", async ({ page }) => {
  await page.goto('/workspace');
  await openPicker(page);
  const picker = page.getByRole('dialog', { name: 'Open Document' });
  const shelf = (name: string) => picker.getByRole('button', { name: new RegExp(`^${name}`) });
  await expect(picker.getByRole('button', { name: store.name, exact: true })).toBeVisible();
  // From the foot of the last store on one shelf to the head of the next shelf: the card's own padding, and the gap.
  await expect
    .poll(async () => {
      const last = await picker.getByRole('button', { name: store.name, exact: true }).boundingBox();
      const next = await shelf('Filesystem-backed').boundingBox();
      return Math.round(next!.y - (last!.y + last!.height));
    })
    .toBe(30);
});
