import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { formatChord } from '@/lib/keyboard/chords';
import {
  OLDER_SHORTCUTS_HEADING,
  OLDER_SHORTCUTS_NOTE,
  SHORTCUTS,
  SHORTCUT_SCOPES,
  type ShortcutDef,
} from '@/lib/keyboard/shortcuts';

import { clearBody, mount, nextFrame, pressKey, settle } from '../testing/dom';
import { ShortcutsDialog, ShortcutsDialogHost } from './shortcuts-dialog';

const ALL: readonly ShortcutDef[] = SHORTCUTS;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ShortcutsDialog],
  template: `<qt-shortcuts-dialog [open]="open()" (closed)="closes.set(closes() + 1)" />`,
})
class Host {
  readonly open = signal(true);
  readonly closes = signal(0);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ShortcutsDialogHost],
  template: `
    <qt-shortcuts-dialog-host />
    <input aria-label="A field" />
  `,
})
class Shell {}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const sections = () => [...(dialog()?.querySelectorAll<HTMLElement>('section') ?? [])];
const sectionNamed = (heading: string) =>
  sections().find((section) => section.querySelector('h3')?.textContent === heading) as HTMLElement;
/** A section's rows, as `[label, keys…]`. */
const rows = (section: HTMLElement) =>
  [...section.querySelectorAll('li')].map((row) => [
    row.querySelector('span')?.textContent ?? '',
    ...[...row.querySelectorAll('kbd')].map((key) => key.textContent ?? ''),
  ]);

async function opened<T>(fixture: ComponentFixture<T>): Promise<void> {
  await settle(fixture);
  await nextFrame();
  await settle(fixture);
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('qt-shortcuts-dialog', () => {
  it('is a named dialog', async () => {
    await opened(mount(Host).fixture);
    const labelledBy = dialog()?.getAttribute('aria-labelledby') ?? '';
    expect(document.getElementById(labelledBy)?.textContent?.trim()).toBe('Keyboard Shortcuts');
    expect(dialog()?.textContent).toContain("The house's secret handshakes");
  });

  it('draws nothing while it is shut', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.open.set(false);
    await opened(fixture);
    expect(dialog()).toBeNull();
  });

  it('has a section for every scope the registry uses, in order, each saying where it applies', async () => {
    await opened(mount(Host).fixture);
    const used = SHORTCUT_SCOPES.filter(({ scope }) => ALL.some((def) => def.scope === scope));
    expect(used.length).toBeGreaterThan(0);
    expect(sections().map((section) => section.querySelector('h3')?.textContent)).toEqual([
      ...used.map((scope) => scope.heading),
      OLDER_SHORTCUTS_HEADING,
    ]);
    for (const { heading, where } of used) {
      expect(sectionNamed(heading).querySelector('p')?.textContent).toBe(where);
    }
  });

  it('names each section by its heading', async () => {
    await opened(mount(Host).fixture);
    for (const section of sections()) {
      const heading = document.getElementById(section.getAttribute('aria-labelledby') ?? '');
      expect(heading).toBe(section.querySelector('h3'));
    }
  });

  it('lists every shortcut of the registry under its scope, with its label and every chord', async () => {
    await opened(mount(Host).fixture);
    for (const { scope, heading } of SHORTCUT_SCOPES) {
      const defs = ALL.filter((def) => def.scope === scope);
      if (defs.length === 0) continue;
      expect(rows(sectionNamed(heading))).toEqual(
        defs.map((def) => [def.label, ...def.chords.map((chord) => formatChord(chord, false))]),
      );
    }
  });

  it('writes the keys for a PC here and for a Mac on a Mac', async () => {
    await opened(mount(Host).fixture);
    const closeTab = () =>
      rows(sectionNamed('Tabs and panes')).find(([label]) => label === 'Close the current tab');
    expect(closeTab()).toEqual(['Close the current tab', 'Ctrl+Alt+W']);

    clearBody();
    vi.stubGlobal('navigator', { platform: 'MacIntel', userAgent: 'spec' });
    await opened(mount(Host).fixture);
    expect(closeTab()).toEqual(['Close the current tab', 'Cmd+Option+W']);
  });

  it('joins a shortcut’s several chords with “or”', async () => {
    await opened(mount(Host).fixture);
    const row = [...sectionNamed('The tab strip').querySelectorAll('li')].find((item) =>
      item.textContent?.includes('Close the focused tab'),
    );
    const [label, keys] = [...(row?.children ?? [])].map((part) => part.textContent?.replace(/\s+/g, ' ').trim());
    expect(label).toBe('Close the focused tab');
    expect(keys).toBe('Delete or Backspace');
  });

  it('lists the older desktop-only chords in their own section, with the note', async () => {
    await opened(mount(Host).fixture);
    const older = ALL.filter((def) => def.desktopOnlyChords && def.desktopOnlyChords.length > 0);
    expect(older.length).toBeGreaterThan(0);
    const section = sectionNamed(OLDER_SHORTCUTS_HEADING);
    expect(section.querySelector('p')?.textContent).toBe(OLDER_SHORTCUTS_NOTE);
    expect(rows(section)).toEqual(
      older.map((def) => [def.label, ...(def.desktopOnlyChords ?? []).map((chord) => formatChord(chord, false))]),
    );
  });

  it('asks to close from its close button and on Escape', async () => {
    const { fixture } = mount(Host);
    await opened(fixture);
    (dialog()?.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click();
    await settle(fixture);
    expect(fixture.componentInstance.closes()).toBe(1);

    pressKey('Escape', document.body);
    await settle(fixture);
    expect(fixture.componentInstance.closes()).toBe(2);
  });
});

describe('qt-shortcuts-dialog-host', () => {
  let fixture: ComponentFixture<Shell>;

  const question = (target: EventTarget = document.body) => pressKey('?', target, { shiftKey: true });

  beforeEach(async () => {
    fixture = mount(Shell).fixture;
    await opened(fixture);
  });

  it('starts shut', () => {
    expect(dialog()).toBeNull();
  });

  it('opens the list on “?”', async () => {
    const event = question();
    await opened(fixture);
    expect(event.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
    expect(dialog()?.textContent).toContain('Show the list of keyboard shortcuts');
  });

  it('does not open while a “?” is typed into a field', async () => {
    question(document.querySelector('input') as HTMLInputElement);
    await opened(fixture);
    expect(dialog()).toBeNull();
  });

  it('closes from the close button and opens again', async () => {
    question();
    await opened(fixture);
    (dialog()?.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click();
    await opened(fixture);
    expect(dialog()).toBeNull();

    question();
    await opened(fixture);
    expect(dialog()).not.toBeNull();
  });

  it('closes on Escape', async () => {
    question();
    await opened(fixture);
    pressKey('Escape', document.body);
    await opened(fixture);
    expect(dialog()).toBeNull();
  });
});
