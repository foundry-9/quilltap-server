import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { ShortcutId } from '@/lib/keyboard/shortcuts';

import { clearBody, mount, pressKey, settle } from '../testing/dom';
import { Shortcut, chordKeys, injectMacKeyboard, shortcut, shortcutKeys, type ShortcutPress } from './shortcut';

const enabled = signal(true);
const declines = signal(false);
const presses: { key: string; match: unknown }[] = [];

/** A view that answers `?` through `shortcut()`. */
@Component({
  selector: 'qt-test-listener',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
})
class Listener {
  constructor() {
    shortcut(
      'shortcuts.show',
      (event, match) => {
        presses.push({ key: event.key, match });
        return declines() ? false : undefined;
      },
      { enabled: () => enabled() },
    );
    // An entry that answers while typing in a field.
    shortcut('search.focus', (event, match) => {
      presses.push({ key: event.key, match });
    });
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Listener],
  template: `
    @if (mounted()) {
      <qt-test-listener />
    }
    <input aria-label="A field" />
    <div contenteditable="true" data-testid="editable"></div>
    <div role="dialog" aria-label="A dialog"><button type="button">In the dialog</button></div>
  `,
})
class FunctionHost {
  readonly mounted = signal(true);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Shortcut],
  template: `
    @if (mounted()) {
      <section [qtShortcut]="id()" [qtShortcutEnabled]="on()" (qtShortcutPressed)="pressed.push($event)"></section>
    }
    <section qtShortcut="workspace.close-tab" (qtShortcutPressed)="defaulted.push($event)"></section>
    <input aria-label="A field" />
  `,
})
class DirectiveHost {
  readonly mounted = signal(true);
  readonly id = signal<ShortcutId>('settings.search');
  readonly on = signal(true);
  readonly pressed: ShortcutPress[] = [];
  readonly defaulted: ShortcutPress[] = [];
}

const field = () => document.querySelector('input') as HTMLInputElement;
const question = (target: EventTarget = document.body) => pressKey('?', target, { shiftKey: true });
/** Primary+K where Primary is Ctrl (jsdom is not a Mac). */
const primaryK = (target: EventTarget = document.body) => pressKey('k', target, { code: 'KeyK', ctrlKey: true });

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  enabled.set(true);
  declines.set(false);
  presses.length = 0;
});

describe('shortcut()', () => {
  let fixture: ComponentFixture<FunctionHost>;

  beforeEach(async () => {
    fixture = mount(FunctionHost).fixture;
    await settle(fixture);
  });

  it('answers its chord anywhere in the document and takes the key', () => {
    const event = question();
    expect(presses).toEqual([{ key: '?', match: true }]);
    expect(event.defaultPrevented).toBe(true);
  });

  it('ignores every other key', () => {
    expect(pressKey('/').defaultPrevented).toBe(false);
    expect(pressKey('a').defaultPrevented).toBe(false);
    expect(pressKey('?', document.body, { shiftKey: true, ctrlKey: true }).defaultPrevented).toBe(false);
    expect(presses).toEqual([]);
  });

  it('leaves the key to the browser when the handler answers false', () => {
    declines.set(true);
    const event = question();
    expect(presses).toHaveLength(1);
    expect(event.defaultPrevented).toBe(false);
  });

  it('asks whether it is enabled at the moment of the key', () => {
    enabled.set(false);
    expect(question().defaultPrevented).toBe(false);
    expect(presses).toEqual([]);

    enabled.set(true);
    question();
    expect(presses).toHaveLength(1);
  });

  it('skips a key typed into a field or editable text', () => {
    expect(question(field()).defaultPrevented).toBe(false);
    expect(question(document.querySelector('[data-testid="editable"]') as HTMLElement).defaultPrevented).toBe(false);
    expect(presses).toEqual([]);
  });

  it('answers in a field when the registry entry says it may', () => {
    const event = primaryK(field());
    expect(presses).toEqual([{ key: 'k', match: true }]);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves a key from inside a dialog to the dialog', () => {
    const inside = document.querySelector('[role="dialog"] button') as HTMLElement;
    expect(question(inside).defaultPrevented).toBe(false);
    expect(primaryK(inside).defaultPrevented).toBe(false);
    expect(presses).toEqual([]);
  });

  it('stops listening when its owner is destroyed', async () => {
    fixture.componentInstance.mounted.set(false);
    await settle(fixture);
    expect(question().defaultPrevented).toBe(false);
    expect(presses).toEqual([]);
  });
});

describe('[qtShortcut]', () => {
  let fixture: ComponentFixture<DirectiveHost>;
  let host: DirectiveHost;

  beforeEach(async () => {
    fixture = mount(DirectiveHost).fixture;
    host = fixture.componentInstance;
    await settle(fixture);
  });

  it('emits the event and the match, and always takes the key', () => {
    const event = pressKey('/', document.body);
    expect(host.pressed).toHaveLength(1);
    expect(host.pressed[0]?.event).toBe(event);
    expect(host.pressed[0]?.match).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(host.defaulted).toEqual([]);
  });

  it('is enabled unless told otherwise', () => {
    pressKey('w', document.body, { code: 'KeyW', ctrlKey: true, altKey: true });
    expect(host.defaulted).toHaveLength(1);
  });

  it('stands down while qtShortcutEnabled is false, and answers again after', async () => {
    host.on.set(false);
    await settle(fixture);
    expect(pressKey('/', document.body).defaultPrevented).toBe(false);
    expect(host.pressed).toEqual([]);

    host.on.set(true);
    await settle(fixture);
    pressKey('/', document.body);
    expect(host.pressed).toHaveLength(1);
  });

  it('skips a key typed into a field', () => {
    expect(pressKey('/', field()).defaultPrevented).toBe(false);
    expect(host.pressed).toEqual([]);
  });

  it('carries the digit of a numbered chord', async () => {
    host.id.set('workspace.go-to-tab');
    await settle(fixture);
    pressKey('3', document.body, { code: 'Digit3', ctrlKey: true, altKey: true });
    expect(host.pressed.map((press) => press.match)).toEqual([{ digit: 3 }]);
  });

  it('answers only its current id after the id changes', async () => {
    host.id.set('shortcuts.show');
    await settle(fixture);
    expect(pressKey('/', document.body).defaultPrevented).toBe(false);
    expect(host.pressed).toEqual([]);

    pressKey('?', document.body, { shiftKey: true });
    expect(host.pressed).toHaveLength(1);
  });

  it('answers only while its element exists', async () => {
    host.mounted.set(false);
    await settle(fixture);
    expect(pressKey('/', document.body).defaultPrevented).toBe(false);
    expect(host.pressed).toEqual([]);
  });
});

describe('showing a key to a person', () => {
  const onAMac = () => vi.stubGlobal('navigator', { platform: 'MacIntel', userAgent: 'spec' });
  const onAPc = () => vi.stubGlobal('navigator', { platform: 'Win32', userAgent: 'spec' });

  it('says whether Primary is Command on this computer', () => {
    onAMac();
    expect(injectMacKeyboard()).toBe(true);
    onAPc();
    expect(injectMacKeyboard()).toBe(false);
  });

  it('writes a shortcut’s first chord in this computer’s words', () => {
    onAPc();
    expect(shortcutKeys('workspace.close-tab')).toBe('Ctrl+Alt+W');
    expect(shortcutKeys('search.focus')).toBe('Ctrl+K');
    expect(shortcutKeys('tab-strip.close')).toBe('Delete');
    expect(shortcutKeys('shortcuts.show')).toBe('?');

    onAMac();
    expect(shortcutKeys('workspace.close-tab')).toBe('Cmd+Option+W');
    expect(shortcutKeys('search.focus')).toBe('Cmd+K');
    // A Mac's delete key sends Backspace; the key that sends Delete is forward delete.
    expect(shortcutKeys('tab-strip.close')).toBe('Forward Delete');
  });

  it('writes any chord in this computer’s words', () => {
    onAPc();
    expect(chordKeys('Primary+Alt+KeyW')).toBe('Ctrl+Alt+W');
    expect(chordKeys('Ctrl+Backquote')).toBe('Ctrl+`');
    expect(chordKeys('Backspace')).toBe('Backspace');

    onAMac();
    expect(chordKeys('Primary+Alt+KeyW')).toBe('Cmd+Option+W');
    expect(chordKeys('Ctrl+Backquote')).toBe('Control+`');
    expect(chordKeys('Backspace')).toBe('Delete');
  });
});
