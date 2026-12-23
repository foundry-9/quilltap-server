/**
 * The sentences React's source writes with HTML entities (`&rsquo;`,
 * `&mdash;`, `&quot;`), as they read on screen. The census compares source
 * with source, so it lists each; this is the evidence that the Angular page
 * says the same (`web/port/L11/divergences.md`).
 */

import { By } from '@angular/platform-browser';

import type { CharacterPageSection } from '@/lib/characters/page-sections';

import { clearBody, settle } from '../../testing/dom';
import { button, dialog, text } from '../aurora/spec-harness';
import { ArchiveCharacterDialog } from './archive-character-dialog';
import { CharacterHeader } from './character-header';
import { DetailsSection } from './sections/details-section';
import { openPage, server } from './spec-harness';

const show = (initialSection: CharacterPageSection, fields: object = {}, routes: object = {}) =>
  openPage(server(fields as never, routes as never).routes, { initialSection });
/** The page's words, with the space the reader puts before a mark taken out again. */
const words = () => text(document.body).replace(/\s+([’.,)])/g, '$1');

describe('the page’s words, where React writes entities', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('Details', async () => {
    const bed = await show('details', { metadata: { progressions: {} } });
    expect(bed.fixture.debugElement.query(By.directive(DetailsSection))).not.toBeNull();
    for (const line of [
      "A real date of birth. Set one and the character's age is reckoned from it — a year older every birthday, with no further fuss — and leads the identity others are given. Leave it empty and their age is whatever the prose says.",
      'The freeform fact sheet in the vault’s metadata.json : keys of your own that Pascal’s custom tools can test ( when.metadata.<key>',
      'Ada is carrying — a gestation, a recharging weapon, a fermentation. Each turn, Quilltap works out how far along it is and tells them so, without the model having to do arithmetic or remember that time has passed. They live in the vault’s metadata.json',
    ]) {
      expect(words()).toContain(line);
    }
    button('+ Add Progression').click();
    await settle(bed.fixture);
    expect(words()).toContain('How it’s told');
    expect(words()).toContain(
      'A public progression is part of what others are told about the character — the Host’s introduction and the identity a tool looks up — in plain third-person wording, never your description or template. A private one is still reported to the character themselves.',
    );
    [...dialog()!.querySelectorAll('label')].find((one) => text(one).startsWith('No end'))!.control!.click();
    await settle(bed.fixture);
    expect(words()).toContain('It never finishes; it only tells how long it has been since it began, such as a child’s age.');
  });

  it('Prompts', async () => {
    const bed = await show('prompts');
    expect(words()).toContain(
      'Named settings for a conversation — the stage, never the actor. One is chosen when a chat begins; the starred one is chosen for you. Archiving hides a scenario from the chat pickers without deleting it. Kept in the vault’s Scenarios/ folder.',
    );
    expect(words()).toContain('Ada may carry into a particular chat. Each lives as a Markdown file in the vault’s Subprompts/ folder');
    button('Import Template').click();
    await bed.until(() => expect(words()).toContain('No templates available. Create templates in Settings > Prompts.'));
  });

  it('Appearance', async () => {
    const bed = await show('appearance');
    for (const line of [
      'Untick for a character with no head, shoulders or body to speak of — a cluster of interlocking spheres, a drifting lattice of light. The Lantern and Aurora will then paint the whole of its form and never so much as hint at a face, a neck or a pair of shoulders, and the character is reminded it has none.',
      'Ada alone is told what is written here; the project’s and General’s atlases are told to everyone seated.',
      'Only Ada may be given the ones kept here; their groups’, the project’s and General’s shelves are open to them too. No character can read a word of any of them.',
    ]) {
      expect(words()).toContain(line);
    }
    await bed.until(() => expect(words()).toContain('A project’s rail joins these inside that project’s chats.'));
  });

  it('Abilities, and the partner note in Chat Defaults', async () => {
    const bed = await show('abilities');
    for (const line of [
      '“My character will trust me without being able to verify me. I accept the covenant of that trust.”',
      'tool, cannot perceive announcements from the Staff (the Lantern, Aurora, the Librarian, and so on), and finds every other character’s vault closed to the document tools, along with the core of their own: its root-level files and its managed folders (prompts, wardrobe, inventory and the like). The rest of their own vault — Scenarios, Knowledge, Tools and any folder of their own making — stays open. This overrides any chat- or project-level toggle for those three things; turning it on lets those settings have their say.',
      'in any chat to field a quick question by way of their personality and tools — without so much as setting foot in the conversation proper.',
      '— mending a detail, sharpening a summary, deciding a thing matters more (or less) than first supposed. Only their own memories, and never a keystone. This is quite apart from System transparency. Requires tool use.',
      'A character you play is yours to voice: you write their lines, and they can be chosen as the partner in other characters’ chats. Their default conversation partner no longer applies.',
    ]) {
      expect(words()).toContain(line);
    }
    [...document.querySelectorAll('label')].find((one) => text(one).startsWith('System transparency'))!.control!.click();
    await bed.until(() =>
      expect(words()).toContain('“My character will be able to verify everything about their existence, including how they are crafted and how they interact with me.”'),
    );
    button('Chat Defaults', document.querySelector('nav[aria-label="Character sections"]')!).click();
    await bed.until(() => expect(words()).toContain('on another character’s Abilities.'));
  });

  it('History and its rename dialog', async () => {
    const bed = await show('history');
    expect(words()).toContain('Search & Replace');
    expect(words()).toContain('Find any text across Ada’s chats and memories and replace it.');
    [...document.querySelectorAll('button')].find((one) => text(one).startsWith('Rename / Replace'))!.click();
    await settle(bed.fixture);
    for (const line of [
      "Change this character's name across all associated data including details, physical descriptions, memories, and chat conversations.",
      'No additional replacements. Click "Add" to add nicknames or aliases to replace.',
      'Add additional replacements for nicknames or aliases (e.g., "Snips" → "Ace")',
      'Click "Preview Changes" to see what will be affected before making changes',
    ]) {
      expect(words()).toContain(line);
    }
  });

  it('the archive dialog, and the alias’s ×', async () => {
    const bed = await show('details', { aliases: ['The Clerk'] });
    expect(text(button('Remove alias The Clerk'))).toBe('×');
    (bed.fixture.debugElement.query(By.directive(CharacterHeader)).componentInstance as CharacterHeader).asked.emit('archive');
    await settle(bed.fixture);
    expect(bed.fixture.debugElement.query(By.directive(ArchiveCharacterDialog))).not.toBeNull();
    expect(words()).toContain("characters remember about them — archiving silences the character, not everyone's memory of them");
    expect(words()).toContain('rests at files/<id>/character-archive.qtap');
  });
});
