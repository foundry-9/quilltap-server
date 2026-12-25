import { Component, input, type Type } from '@angular/core';
import { NgComponentOutlet } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DraftDetail } from '@/lib/themes/drafts/types';

import { clearBody, settle } from '../../../testing/dom';
import { signal } from '@angular/core';
import { DraftOperations, DraftSaver } from '../draft-saver';
import { DraftEditing } from '../editing';
import { choose, draftDetail, hasNamed, mountAtelier, named, pick, server, tick, type, words, type Answer, type Asked } from '../testing';
import { DetailsSection, DARK_MODE_EXPLAINED } from './details-section';
import { FilesPanel } from './files-panel';
import { FontsSection } from './fonts-section';
import { IconsSection } from './icons-section';
import { ImagesSection } from './images-section';
import { StylesSection } from './styles-section';

type DraftFile = DraftDetail['files'][number];
const file = (path: string, kind: DraftFile['kind'], over: Partial<DraftFile> = {}): DraftFile => ({ path, kind, size: 2048, users: [], usedBy: [], unused: false, ...over });

const FONTS = draftDetail({
  manifest: {
    name: 'My Theme',
    fonts: [
      { family: 'Brass Serif', src: 'fonts/brass.ttf', weight: '400', style: 'normal', license: 'OFL-1.1' },
      { family: 'Brass Serif', src: 'fonts/brass-bold.woff2', weight: '700', license: 'proprietary' },
    ],
  },
  files: [
    file('fonts/brass.ttf', 'font', {
      font: { family: 'Brass Serif', weight: '400', style: 'normal', variable: false, embedding: 'restricted', licence: null, licenceUrl: null },
    }),
    file('fonts/OFL.txt', 'licence'),
  ],
});

/** One section on its own, with the services the editor provides. */
@Component({
  selector: 'qt-section-host',
  imports: [NgComponentOutlet],
  providers: [DraftEditing, DraftOperations, DraftSaver],
  template: `<ng-container [ngComponentOutlet]="section()" [ngComponentOutletInputs]="inputs()" />`,
})
class SectionHost {
  readonly section = input.required<Type<unknown>>();
  readonly inputs = input.required<Record<string, unknown>>();
}

let answer: Answer;
let asked: Asked[];
beforeEach(() => {
  answer = () => ({ json: { draft: draftDetail({ manifestRevision: 'mrev-2' }), path: 'x' } });
  asked = server((request) => answer(request));
});
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

async function section(component: Type<unknown>, detail: DraftDetail, extra: Record<string, unknown> = {}) {
  @Component({
    selector: 'qt-prepared-host',
    imports: [SectionHost],
    template: `<qt-section-host [section]="component" [inputs]="inputs()" />`,
  })
  class Prepared {
    readonly component = component;
    readonly inputs = signal<Record<string, unknown>>({ detail, ...extra });
  }
  // The services are read before the section is, as the editor's constructor reads them.
  TestBed.overrideComponent(SectionHost, {
    set: {
      providers: [
        DraftOperations,
        {
          provide: DraftSaver,
          useFactory: () => {
            const saver = new DraftSaver();
            saver.see(detail);
            return saver;
          },
        },
        {
          provide: DraftEditing,
          useFactory: () => {
            const editing = new DraftEditing();
            editing.follow(() => detail.tokens!, signal('light'));
            return editing;
          },
        },
      ],
    },
  });
  const view = await mountAtelier(Prepared);
  const settled = async () => {
    for (let i = 0; i < 4; i++) {
      await settle(view.fixture);
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  return { ...view, settled, button: (name: string) => named<HTMLButtonElement>('button', name) };
}

const lastAction = () => {
  const last = asked.at(-1)!;
  return { action: new URL(last.url, 'http://localhost').searchParams.get('action'), body: last.body };
};

describe('an operation on the draft', () => {
  it('says what still uses a file it would not remove', async () => {
    answer = () => ({ status: 409, json: { error: 'still used', details: { usedBy: ['the page background'] } } });
    const view = await section(FilesPanel, draftDetail({ files: [file('old.png', 'image', { unused: true })] }));
    view.button('Remove old.png').click();
    await view.settled();
    view.button('Remove file').click();
    await view.settled();
    expect(view.toast.error).toHaveBeenCalledWith('still used — used by the page background');
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  });

  it('reads the draft again on a stale revision, and says who may have changed it', async () => {
    answer = ({ method }) => (method === 'POST' ? { status: 409, json: { error: 'stale' } } : { json: { draft: draftDetail({ revision: 'new' }) } });
    const view = await section(FilesPanel, draftDetail({ files: [file('old.png', 'image', { unused: true })] }));
    view.button('Remove old.png').click();
    await view.settled();
    view.button('Remove file').click();
    await view.settled();
    expect(asked.map((request) => request.method)).toEqual(['POST', 'GET']);
    expect(view.toast.warning).toHaveBeenCalledWith(expect.stringMatching(/changed elsewhere/));
  });
});

describe('fonts', () => {
  it('lists a family’s faces with licence, the WOFF2 mark and the embedding flag', async () => {
    const view = await section(FontsSection, FONTS, { previewing: false });
    const family = named('section', 'Font family Brass Serif');
    expect([...family.querySelectorAll('li')].map(words)).toEqual([
      expect.stringMatching(/^Weight 400, normal · OFL-1\.1.*The font’s own tables forbid embedding.*Becomes WOFF2 at install/),
      expect.stringMatching(/^Weight 700, normal · proprietary.*the file is missing/),
    ]);
    expect(words(view.element)).toContain('A font marked proprietary travels with this theme only on your say-so.');
    expect(words(view.element)).toContain('several at once for a family’s weights.');
    expect(words(view.element)).toContain('No font-family token names this family yet');
    expect(words(view.element)).toContain('The samples are drawn in the draft’s fonts while the preview is on.');
  });

  it('reads each file, marks the guesses, asks the licence once, and adds the batch', async () => {
    answer = ({ url, body }) => {
      if (!url.endsWith('read-font')) return { json: { draft: FONTS, path: 'fonts/LICENCE.txt' } };
      return (body['file'] as File).name === 'a.ttf'
        ? { json: { font: { read: true, info: { family: 'Tide', weight: '400', style: 'normal', embedding: 'installable', licence: 'SIL Open Font License' } } } }
        : { json: { font: { read: false, reason: 'odd tables', guess: { family: 'Tide Bold', weight: '700', style: 'normal' } } } };
    };
    const view = await section(FontsSection, FONTS, { previewing: true });
    pick(view.element.querySelector('input[type="file"]')!, [new File(['a'], 'a.ttf'), new File(['b'], 'b.ttf')]);
    await view.settled();
    const dialog = named('[role="dialog"]', 'Add fonts');
    expect(words(dialog)).toContain('could not be read (odd tables); the family, weight and style below are guessed');
    expect(named<HTMLSelectElement>('select', 'Licence, for every font above').value).toBe('OFL-1.1');
    pick([...dialog.querySelectorAll<HTMLInputElement>('input[type="file"]')][0], [new File(['l'], 'LICENCE.txt')]);
    await view.settled();
    view.button('Add 2 fonts').click();
    await view.settled();
    const sent = asked.filter((request) => !request.url.endsWith('read-font')).map((request) => [request.url.split('=')[1], request.body['family'], request.body['licenseFile']]);
    expect(sent).toEqual([
      ['add-licence-file', undefined, undefined],
      ['add-font', 'Tide', 'fonts/LICENCE.txt'],
      ['add-font', 'Tide Bold', 'fonts/LICENCE.txt'],
    ]);
    expect(hasNamed('[role="dialog"]', 'Add fonts')).toBe(false);
  });

  it('keeps the uploaded licence file for a retry after a font fails (#318), and shows the refusal', async () => {
    let refuse = true;
    answer = ({ url, body }) => {
      if (url.endsWith('read-font')) return { json: { font: { read: true, info: { family: (body['file'] as File).name, weight: '400', style: 'normal', embedding: 'installable', licence: 'MIT License' } } } };
      if (url.endsWith('add-font') && refuse) return { status: 422, json: { error: 'Not a font' } };
      return { json: { draft: FONTS, path: 'fonts/L.txt' } };
    };
    const view = await section(FontsSection, FONTS, { previewing: true });
    pick(view.element.querySelector('input[type="file"]')!, [new File(['a'], 'one.ttf'), new File(['b'], 'two.ttf')]);
    await view.settled();
    pick(named('[role="dialog"]', 'Add fonts').querySelector('input[type="file"]')!, [new File(['l'], 'L.txt')]);
    await view.settled();
    view.button('Add 2 fonts').click();
    await view.settled();
    expect(words(named('li', 'one.ttf'))).toContain('Not a font');
    refuse = false;
    view.button('Add the font').click();
    await view.settled();
    expect(asked.filter((request) => request.url.endsWith('add-licence-file'))).toHaveLength(1);
    expect(asked.at(-1)!.body).toMatchObject({ family: 'two.ttf', licenseFile: 'fonts/L.txt' });
  });

  it('edits a face, and removes one after an alertdialog', async () => {
    const view = await section(FontsSection, FONTS, { previewing: true });
    view.button('Edit Brass Serif 700 normal').click();
    await view.settled();
    type(named('input', 'Weight'), '800');
    choose(named('select', 'Licence file'), 'fonts/OFL.txt');
    await view.settled();
    view.button('Save').click();
    await view.settled();
    expect(lastAction()).toEqual({
      action: 'update-font',
      body: { manifestRevision: 'mrev-1', index: 1, fields: { family: 'Brass Serif', weight: '800', style: 'normal', license: 'proprietary', licenseFile: 'fonts/OFL.txt' } },
    });
    view.button('Remove Brass Serif 400 normal').click();
    await view.settled();
    expect(words(document.querySelector('[role="alertdialog"]'))).toContain('Brass Serif 400 normal leaves the theme’s font list.');
    view.button('Remove font').click();
    await view.settled();
    expect(lastAction()).toEqual({ action: 'remove-font', body: { manifestRevision: 'mrev-2', index: 0 } });
  });

  it('takes a licence by name, or typed in full', async () => {
    const view = await section(FontsSection, FONTS, { previewing: true });
    view.button('Edit Brass Serif 400 normal').click();
    await view.settled();
    choose(named('select', 'Licence'), '__other__');
    await view.settled();
    type(named('input', 'SPDX identifier'), 'Zlib');
    await view.settled();
    expect(named<HTMLSelectElement>('select', 'Licence').value).toBe('__other__');
    view.button('Save').click();
    await view.settled();
    expect(lastAction().body['fields']).toMatchObject({ license: 'Zlib' });
  });
});

describe('images', () => {
  const IMAGES = draftDetail({
    manifest: { name: 'My Theme', previewImage: './art/card.png' },
    images: [{ path: 'art/card.png', type: 'image/png', url: '/card.png' }],
    files: [
      file('art/card.png', 'image', { users: [{ kind: 'preview-image' }] as DraftFile['users'], usedBy: ['the preview image'] }),
      file('art/spare.png', 'image', { unused: true }),
      file('icons/close.svg', 'image'),
    ],
  });

  it('shows the pictures with their size, uses and marks, and not the icons', async () => {
    await section(ImagesSection, IMAGES);
    const rows = [...named('ul', 'Images in this draft').querySelectorAll('li')].map(words);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/^art\/card\.png2\.0 KB\s*Preview image/);
    expect(rows[1]).toMatch(/^No previewart\/spare\.png2\.0 KB\s*Unused/);
    expect(named<HTMLButtonElement>('button', 'Remove art/card.png').disabled).toBe(true);
  });

  it('adds each file, chooses the preview image and removes one', async () => {
    const view = await section(ImagesSection, IMAGES);
    pick(view.element.querySelector('input[type="file"]')!, [new File(['1'], '1.png'), new File(['2'], '2.png')]);
    await view.settled();
    expect(asked.map((request) => (request.body['file'] as File).name)).toEqual(['1.png', '2.png']);
    view.button('Use art/spare.png as the preview image').click();
    await view.settled();
    expect(lastAction().body['fields']).toEqual({ previewImage: 'art/spare.png' });
    view.button('Remove art/spare.png').click();
    await view.settled();
    view.button('Remove picture').click();
    await view.settled();
    expect(lastAction()).toMatchObject({ action: 'remove-file', body: { path: 'art/spare.png' } });
  });
});

describe('icons', () => {
  const ICONS = draftDetail({
    manifest: { name: 'My Theme', icons: { close: 'icons/close.webp' } },
    images: [{ path: 'icons/close.webp', type: 'image/webp', url: '/close.webp' }],
  });

  it('marks the redrawn ones, paints each from its file, and searches by name', async () => {
    const view = await section(IconsSection, ICONS);
    expect(words(view.element)).toMatch(/1 of \d+ redrawn by this theme/);
    const redrawn = named('button', 'close, redrawn by this theme').querySelector<HTMLElement>('qt-icon-file-glyph')!;
    expect(redrawn.style.backgroundImage).toContain('/close.webp');
    expect(redrawn.classList).not.toContain('qt-glyph-mask');
    // A tinted one is the app's masked glyph, which keeps its fill in forced colours (#985).
    const tinted = named('button', 'pencil').querySelector<HTMLElement>('qt-icon-file-glyph')!;
    expect(tinted.classList).toContain('qt-glyph-mask');
    expect(tinted.style.getPropertyValue('--qt-glyph-mask')).toBe('url("/images/icons/pencil.svg")');
    expect(tinted.style.backgroundColor).toBe('');
    type(named('input', 'Search the icons by name'), 'no-such-icon');
    await view.settled();
    expect(words(view.element)).toContain('No icon goes by that name.');
  });

  it('uploads a replacement, shows a refusal in the dialog, and removes an override', async () => {
    const view = await section(IconsSection, ICONS);
    view.button('close, redrawn by this theme').click();
    await view.settled();
    const dialog = named('[role="dialog"]', 'The close icon');
    expect(words(dialog)).toContain('Redrawn by this theme from icons/close.webp');
    expect(words(dialog)).toContain('An SVG is drawn in the colour of the text around it, as Quilltap’s own icons are, so draw it in one colour on a clear ground.');
    answer = () => ({ status: 422, json: { error: 'That is not an icon' } });
    pick(dialog.querySelector('input[type="file"]')!, [new File(['x'], 'x.svg')]);
    await view.settled();
    expect(words(dialog.querySelector('[role="alert"]'))).toBe('That is not an icon');
    answer = () => ({ json: { draft: ICONS } });
    view.button('Remove the override').click();
    await view.settled();
    expect(words(document.querySelector('[role="alertdialog"]'))).toContain('The close icon goes back to Quilltap’s own, and its file leaves the draft unless something else uses it.');
    view.button('Remove override').click();
    await view.settled();
    expect(lastAction()).toMatchObject({ action: 'clear-icon', body: { name: 'close' } });
  });
});

describe('the subsystems and the details', () => {
  const DETAILS = draftDetail({
    manifest: { name: 'My Theme', author: 'Ottoline Marsh', tags: ['dark'], subsystems: { aurora: { name: 'The Gallery' } } },
    images: [{ path: 'art/hall.png', type: 'image/png', url: '/hall.png' }],
    files: [file('art/hall.png', 'image')],
  });

  it('saves only what changed of the author, licence, tags and dark mode', async () => {
    const view = await section(DetailsSection, DETAILS);
    expect(view.button('Save the details').disabled).toBe(true);
    expect(words(view.element)).toContain(DARK_MODE_EXPLAINED);
    expect(hasNamed('section', 'The theme’s details')).toBe(true);
    for (const label of ['Author’s web address (optional)', 'The theme’s licence']) expect(hasNamed('input', label)).toBe(true);
    type(named('input', 'Author’s email (optional)'), 'ottoline@example.com');
    type(named('input', 'Tags'), 'dark, brass, Dark');
    tick(named('input', 'This theme has a dark mode'), false);
    await view.settled();
    view.button('Save the details').click();
    await view.settled();
    expect(lastAction()).toEqual({
      action: 'set-manifest',
      body: { manifestRevision: 'mrev-1', fields: { author: { name: 'Ottoline Marsh', email: 'ottoline@example.com' }, tags: ['dark', 'brass'], supportsDarkMode: false } },
    });
  });

  it('holds a tag that is too long, and warns that an author stays', async () => {
    const view = await section(DetailsSection, DETAILS);
    type(named('input', 'Tags'), 'x'.repeat(41));
    type(named('input', 'Author'), '');
    await view.settled();
    expect(named('input', 'Tags').getAttribute('aria-invalid')).toBe('true');
    expect(view.button('Save the details').disabled).toBe(true);
    expect(words(view.element)).toContain('A theme keeps its author once named');
  });

  it('renames a subsystem and gives it a picture, and shows a refusal in place', async () => {
    const view = await section(DetailsSection, DETAILS);
    const aurora = [...view.element.querySelectorAll('details')].find((d) => words(d).startsWith('The Gallery'))!;
    expect(words(aurora.querySelector('summary'))).toMatch(/^The Gallery \(Quilltap calls it .+\)1 changed$/);
    aurora.open = true;
    aurora.dispatchEvent(new Event('toggle'));
    await view.settled();
    expect(words(aurora)).toContain('An empty name or description keeps Quilltap’s own, shown greyed in the box.');
    expect(named<HTMLSelectElement>('select', 'Thumbnail on the Foundry', aurora).options[0].textContent).toBe('Quilltap’s own');
    type(named('input', 'Name', aurora), 'The Portrait Hall');
    choose(named('select', 'Thumbnail on the Foundry', aurora), 'art/hall.png');
    await view.settled();
    expect([...aurora.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toContain('/hall.png');
    answer = () => ({ status: 422, json: { error: 'Refused' } });
    const save = [...aurora.querySelectorAll('button')].find((button) => words(button).startsWith('Save'))!;
    save.click();
    await view.settled();
    expect(lastAction().body).toMatchObject({ subsystem: 'aurora', fields: { name: 'The Portrait Hall', thumbnail: 'art/hall.png' } });
    expect(words(aurora.querySelector('[role="alert"]'))).toBe('Refused');
  });
});

describe('the files', () => {
  it('lists every file with its use, marks the unused, and states the totals', async () => {
    const view = await section(
      FilesPanel,
      draftDetail({
        files: [file('theme.json', 'manifest'), file('big.png', 'image', { size: 6_000_000, usedBy: ['the page', 'the card'] }), file('old.png', 'image', { unused: true })],
        totals: { files: 3, bytes: 6_004_096, limits: { files: 200, bytes: 26214400, fileBytes: 5242880 } },
      }),
    );
    expect(words(view.element)).toContain('3 of 200 files (2%)');
    expect(words(view.element)).toContain('big.png is past the one-file limit, and the install will refuse it.');
    const rows = [...view.element.querySelectorAll('tbody tr')].map((row) => [...row.children].map(words));
    expect(rows[1].slice(0, 2)).toEqual(['big.png', 'Image']);
    expect(rows[1][3]).toBe('the page; the card');
    expect(rows[2][3]).toBe('Unused');
    expect(view.element.querySelector('a')!.getAttribute('href')).toBe('/scriptorium/mp-general');
  });
});

describe('the stylesheet', () => {
  const STYLED = draftDetail({
    styles: { path: 'styles.css', text: '.qt-card { color: red }', revision: 's1' },
    tokens: { primitives: { ink: { type: 'color', value: '#112233' } }, tokens: {}, choices: {} },
    images: [{ path: "art/o'clock.png", type: 'image/png', url: null }],
    issues: [
      { severity: 'error', message: 'No such file', file: 'styles.css', line: 1 },
      { severity: 'warning', message: 'An odd rule', file: 'styles.css' },
      { severity: 'error', message: 'Elsewhere', file: 'tokens.json' },
    ],
  });
  const PROPS = { value: STYLED.styles!.text, status: 'saved' };

  it('explains custom CSS and begins a stylesheet', async () => {
    const view = await section(StylesSection, draftDetail(), { value: '', status: 'saved' });
    expect(words(view.element)).toContain('Tokens dress most of a theme.');
    expect(words(view.element)).toContain('Keyframe names are made unique, so an animation never collides with the house’s own.');
    expect(words(view.element)).toContain('A url() must name one of this draft’s images.');
    view.button('Begin a stylesheet').click();
    await view.settled();
    expect(lastAction()).toEqual({ action: 'set-styles-file', body: { manifestRevision: 'mrev-1' } });
  });

  it('lists the stylesheet’s own problems, and says the preview is held and where the save stands', async () => {
    const view = await section(StylesSection, STYLED, { ...PROPS, status: 'conflict' });
    expect([...named('ul', 'Problems in the stylesheet').children].map(words)).toEqual(['Line 1 Error: No such file', 'Warning: An odd rule']);
    expect(words(view.element)).toContain('The preview goes on wearing the last stylesheet that compiled until this is mended.');
    expect(words(view.element)).toContain('Changed elsewhere — the newer version is before you');
  });

  it('offers hooks, tokens and images, each search starting clear', async () => {
    const view = await section(StylesSection, STYLED, PROPS);
    type(named('input', 'Search the hooks'), 'qt-tooltip');
    await view.settled();
    expect(hasNamed('button', 'Insert .qt-tooltip')).toBe(true);
    view.button('Tokens').click();
    await view.settled();
    expect(named<HTMLInputElement>('input', 'Search the tokens and primitives').value).toBe('');
    expect(words(named('ul', 'Tokens and primitives').firstElementChild)).toContain('Primitive ink');
    expect(words(view.element)).toMatch(/\d+ more; narrow the search to see them\./);
    view.button('Images').click();
    await view.settled();
    expect(hasNamed('button', "Insert url('art/o\\'clock.png')")).toBe(true);
  });

  it('says when nothing on the page wears a hook', async () => {
    const view = await section(StylesSection, STYLED, PROPS);
    type(named('input', 'Search the hooks'), 'qt-tooltip');
    await view.settled();
    [...view.element.querySelectorAll('button')].find((button) => words(button) === 'Inspect this')!.click();
    await view.settled();
    expect(words(view.element.querySelector('qt-hook-entry [role="status"]'))).toBe('Nothing on the page wears it just now. Show it in the gallery');
  });

  it('removes the stylesheet after an alertdialog, keeping the file when asked', async () => {
    const view = await section(StylesSection, STYLED, PROPS);
    view.button('Remove the stylesheet').click();
    await view.settled();
    tick(named('input', 'Throw away styles.css as well'), false);
    await view.settled();
    expect(words(document.querySelector('[role="alertdialog"]'))).toContain('The file stays in the draft');
    view.button('Remove stylesheet').click();
    await view.settled();
    expect(lastAction()).toEqual({ action: 'clear-styles-file', body: { manifestRevision: 'mrev-1', deleteFile: false } });
  });
});
