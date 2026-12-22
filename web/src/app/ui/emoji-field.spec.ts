import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji';
import { GLYPH_EMOJI_MAX } from '@/lib/schemas/glyph.types';

import datasetPayload from '../../../../public/emoji/emoji-index.v2.json';
import { clearBody, mount, nextFrame, pressKey, pressMouse, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse } from '../testing/query-harness';
import { EmojiField } from './emoji-field';
import { Modal } from './modal';

/**
 * Runs against the real committed emoji dataset, served through a fetch stub
 * as the browser would fetch it. The `:name` match rules are pinned in
 * `lib/char-insert/__tests__`; this suite is about the wiring: the menu, the
 * closing colon, the keys that must not leak, the commit and its cap.
 */

/** The dataset's own characters, found by lookup so no invisible code point is transcribed. */
const charOf = (alias: string) =>
  (datasetPayload.emoji as { c: string; s: string[] }[]).find((entry) => entry.s.includes(alias))!.c;
const SMILE = charOf('smile');
const THUMBSUP = charOf('thumbsup');

function stubFetch({ datasetFails = false } = {}) {
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes('emoji-index.v2.json')) {
      return datasetFails ? jsonResponse({ error: 'nope' }, 500) : jsonResponse(datasetPayload);
    }
    // A chat-settings read, should anything ask: the composer's emoji is off.
    return jsonResponse({ composerEmoji: false });
  });
  vi.stubGlobal('fetch', fetchImpl);
  return fetchImpl;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmojiField],
  template: `
    <form (keydown)="formKeys.push($event.key)">
      <qt-emoji-field
        ariaLabel="Emoji"
        [value]="value()"
        [inputId]="inputId()"
        [placeholder]="placeholder()"
        [disabled]="disabled()"
        [ariaDescribedBy]="describedBy()"
        (committed)="commit($event)"
      />
      <button type="button" data-testid="elsewhere">elsewhere</button>
    </form>
  `,
})
class Host {
  readonly value = signal('');
  readonly inputId = signal<string | undefined>(undefined);
  readonly placeholder = signal<string | undefined>(undefined);
  readonly disabled = signal(false);
  readonly describedBy = signal<string | undefined>(undefined);
  readonly commits: (string | null)[] = [];
  /** The keys that got past the field to the form (Enter there submits it). */
  readonly formKeys: string[] = [];

  commit(next: string | null): void {
    this.commits.push(next);
    this.value.set(next ?? '');
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmojiField, Modal],
  template: `
    <qt-modal title="Glyph" [dirty]="false" (closed)="closes.set(closes() + 1)">
      <qt-emoji-field ariaLabel="Emoji" value="" />
    </qt-modal>
  `,
})
class InModal {
  readonly closes = signal(0);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmojiField],
  template: `
    @if (shown()) {
      <qt-emoji-field ariaLabel="Emoji" value="" inputClass="qt-input qt-input-sm" />
    }
  `,
})
class Removable {
  readonly shown = signal(true);
}

const field = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const listbox = () => document.querySelector<HTMLElement>('[role="listbox"]');
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

/** Type into the field one character at a time, as a person does. */
async function type(fixture: ComponentFixture<unknown>, text: string): Promise<void> {
  const input = field();
  input.focus();
  for (const char of text) {
    const at = input.selectionStart ?? input.value.length;
    input.value = `${input.value.slice(0, at)}${char}${input.value.slice(at)}`;
    input.setSelectionRange(at + char.length, at + char.length);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: char }));
    await settle(fixture);
  }
}

/** The menu, once the index has loaded and it has opened. */
async function menu(fixture: ComponentFixture<unknown>): Promise<HTMLElement> {
  await vi.waitFor(async () => {
    await settle(fixture);
    expect(listbox()).not.toBeNull();
  });
  return listbox()!;
}

/** Let a lazy load land, whichever way it goes. */
async function loadSettled(fixture: ComponentFixture<unknown>): Promise<void> {
  await EMOJI_PROFILE.loader.load();
  await settle(fixture);
}

async function clickElsewhere(fixture: ComponentFixture<unknown>): Promise<void> {
  document.querySelector<HTMLElement>('[data-testid="elsewhere"]')!.focus();
  await settle(fixture);
}

describe('qt-emoji-field', () => {
  beforeEach(() => {
    EMOJI_PROFILE.loader.resetForTests();
    window.localStorage.clear();
    stubFetch();
  });

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function start() {
    const mounted = mount(Host);
    return { ...mounted, host: mounted.fixture.componentInstance };
  }

  it('is a combobox that owns no list until the menu opens', async () => {
    const { fixture, host } = start();
    await settle(fixture);
    const input = field();
    expect(input.type).toBe('text');
    expect(input.className).toBe('qt-input');
    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.getAttribute('aria-label')).toBe('Emoji');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
    expect(input.placeholder).toBe('😀');
    for (const absent of ['id', 'aria-controls', 'aria-activedescendant', 'aria-describedby', 'aria-invalid']) {
      expect(input.hasAttribute(absent)).toBe(false);
    }
    // The index is not fetched until a trigger is typed.
    expect(fetch).not.toHaveBeenCalled();

    host.inputId.set('tag-emoji');
    host.placeholder.set('🏷️');
    host.describedBy.set('tag-emoji-hint');
    host.disabled.set(true);
    await settle(fixture);
    expect(input.id).toBe('tag-emoji');
    expect(input.placeholder).toBe('🏷️');
    expect(input.getAttribute('aria-describedby')).toBe('tag-emoji-hint');
    expect(input.disabled).toBe(true);
  });

  it(':smi opens the menu; Enter picks the highlighted row', async () => {
    const { fixture, host } = start();
    await type(fixture, ':smi');
    const list = await menu(fixture);
    expect(options().length).toBeGreaterThan(0);
    expect(options().length).toBeLessThanOrEqual(10);
    expect(field().getAttribute('aria-expanded')).toBe('true');
    expect(field().getAttribute('aria-controls')).toBe(list.id);
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[0]!.id);
    expect(options()[0]!.id).toBe(`${list.id}-option-0`);
    // The menu is in a fixed box over the input, on the window.
    const anchor = list.parentElement!;
    expect(anchor.className).toBe('qt-emoji-field-anchor');
    expect(anchor.parentElement).toBe(document.body);

    const chosen = options()[0]!.querySelector('.qt-typeahead-option-glyph')!.textContent!;
    const enter = pressKey('Enter', field());
    await settle(fixture);
    expect(enter.defaultPrevented).toBe(true);
    expect(field().value).toBe(chosen);
    expect(listbox()).toBeNull();
    expect(document.querySelector('.qt-emoji-field-anchor')).toBeNull();
    expect(field().getAttribute('aria-expanded')).toBe('false');
    // The caret sits after the emoji.
    expect(field().selectionStart).toBe(chosen.length);
    // Picking is not committing: the value is saved on blur.
    expect(host.commits).toEqual([]);
    await clickElsewhere(fixture);
    expect(host.commits).toEqual([chosen]);
  });

  it('the arrows move the highlight and wrap', async () => {
    const { fixture } = start();
    await type(fixture, ':smi');
    await menu(fixture);
    const count = options().length;
    const active = () => options().findIndex((option) => option.classList.contains('qt-typeahead-option-active'));
    expect(active()).toBe(0);

    expect(pressKey('ArrowDown', field()).defaultPrevented).toBe(true);
    await settle(fixture);
    expect(active()).toBe(1);
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[1]!.id);

    pressKey('ArrowUp', field());
    pressKey('ArrowUp', field());
    await settle(fixture);
    expect(active()).toBe(count - 1);

    pressKey('ArrowDown', field());
    await settle(fixture);
    expect(active()).toBe(0);
  });

  it('Tab picks too, and the pick is remembered in the shared recents', async () => {
    const { fixture } = start();
    await type(fixture, ':thumbsu');
    await menu(fixture);
    const tab = pressKey('Tab', field());
    await settle(fixture);
    expect(tab.defaultPrevented).toBe(true);
    expect(field().value).toBe(THUMBSUP);
    expect(window.localStorage.getItem(EMOJI_PROFILE.recentsStorageKey)).toContain(THUMBSUP);
  });

  it('Escape closes the menu and keeps the text', async () => {
    const { fixture } = start();
    await type(fixture, ':smi');
    await menu(fixture);
    pressKey('Escape', field());
    await settle(fixture);
    expect(listbox()).toBeNull();
    expect(field().value).toBe(':smi');
  });

  it('a pointer pick replaces the trigger', async () => {
    const { fixture } = start();
    await type(fixture, ':smile');
    await menu(fixture);
    const row = options().find((option) => option.textContent?.includes(':smile:'))!;
    const press = pressMouse(row);
    await settle(fixture);
    expect(field().value).toBe(SMILE);
    // The press neither moves focus off the input nor reaches a dialog's outside-click listener.
    expect(press.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(field());
  });

  it('a press in the menu that misses every row picks nothing and goes no further', async () => {
    const { fixture } = start();
    const heard = vi.fn();
    document.addEventListener('mousedown', heard);
    await type(fixture, ':zzzzzz');
    const list = await menu(fixture);
    expect(list.querySelector('.qt-typeahead-empty')!.textContent).toBe(EMOJI_PROFILE.ui.emptyLabel);

    pressMouse(list);
    await settle(fixture);
    expect(field().value).toBe(':zzzzzz');
    expect(heard).not.toHaveBeenCalled();

    // With no rows, Enter just closes the menu.
    pressKey('Enter', field());
    await settle(fixture);
    expect(listbox()).toBeNull();
    expect(field().value).toBe(':zzzzzz');
    document.removeEventListener('mousedown', heard);
  });

  it(':smile: converts at once with no menu interaction', async () => {
    const { fixture } = start();
    await type(fixture, ':smile:');
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(field().value).toBe(SMILE);
    });
  });

  it.each([':a', '10:30', 'http://', ':)'])('%s opens nothing', async (text) => {
    const { fixture } = start();
    await type(fixture, text);
    // Give a lazy load every chance to land before asserting nothing opened.
    await loadSettled(fixture);
    expect(listbox()).toBeNull();
    expect(field().value).toBe(text);
  });

  it('nothing fires during IME composition; the composed text is read when it ends', async () => {
    const { fixture } = start();
    await EMOJI_PROFILE.loader.load();
    const input = field();
    input.focus();
    input.value = ':smi';
    input.setSelectionRange(4, 4);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    await settle(fixture);
    await loadSettled(fixture);
    expect(listbox()).toBeNull();

    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await menu(fixture);

    // A key that belongs to the composition is not the menu's.
    const enter = pressKey('Enter', input, { isComposing: true });
    await settle(fixture);
    expect(enter.defaultPrevented).toBe(false);
    expect(listbox()).not.toBeNull();
  });

  it('Enter with the menu open does not submit the form; with it closed, it commits', async () => {
    const { fixture, host } = start();
    await type(fixture, ':smi');
    await menu(fixture);

    const picking = pressKey('Enter', field());
    await settle(fixture);
    // Swallowed: the form never hears it, and the browser does not submit.
    expect(picking.defaultPrevented).toBe(true);
    expect(host.formKeys).toEqual([]);
    expect(host.commits).toEqual([]);

    const committing = pressKey('Enter', field());
    await settle(fixture);
    expect(host.commits).toHaveLength(1);
    // Left alone: the form hears it and may submit.
    expect(committing.defaultPrevented).toBe(false);
    expect(host.formKeys).toEqual(['Enter']);
  });

  it('Escape with the menu open does not close a surrounding modal', async () => {
    const { fixture } = mount(InModal);
    await settle(fixture);
    await nextFrame();
    await type(fixture, ':smi');
    await menu(fixture);

    pressKey('Escape', field());
    await settle(fixture);
    expect(listbox()).toBeNull();
    expect(fixture.componentInstance.closes()).toBe(0);

    pressKey('Escape', field());
    await settle(fixture);
    expect(fixture.componentInstance.closes()).toBe(1);
  });

  it(':thumbsup: can be typed in full though it is longer than the cap', async () => {
    const { fixture } = start();
    await type(fixture, ':thumbsup:');
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(field().value).toBe(THUMBSUP);
    });
  });

  it('a committed value over the cap is refused with an inline message', async () => {
    const { fixture, host } = start();
    host.describedBy.set('tag-emoji-hint');
    await type(fixture, 'x'.repeat(GLYPH_EMOJI_MAX + 1));
    await clickElsewhere(fixture);
    expect(host.commits).toEqual([]);
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain(String(GLYPH_EMOJI_MAX));
    expect(alert.textContent!.trim()).toBe('An emoji may be at most 16 characters.');
    expect(alert.className).toBe('qt-text-xs qt-text-destructive mt-1');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().getAttribute('aria-describedby')).toBe(`tag-emoji-hint ${alert.id}`);

    // The next edit takes the complaint away.
    field().focus();
    field().value = 'x';
    field().dispatchEvent(new InputEvent('input', { bubbles: true }));
    await settle(fixture);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(field().hasAttribute('aria-invalid')).toBe(false);
    expect(field().getAttribute('aria-describedby')).toBe('tag-emoji-hint');
  });

  it('an open exact shortcode is converted on commit; an unknown one is kept', async () => {
    const { fixture, host } = start();
    await type(fixture, ':smile');
    await menu(fixture);
    await clickElsewhere(fixture);
    expect(host.commits.at(-1)).toBe(SMILE);
    expect(field().value).toBe(SMILE);
    expect(listbox()).toBeNull();

    field().value = '';
    await type(fixture, ':nosuchthing');
    await clickElsewhere(fixture);
    expect(host.commits.at(-1)).toBe(':nosuchthing');
  });

  it('commits null for an emptied field, and nothing when nothing changed', async () => {
    const { fixture, host } = start();
    host.value.set('🏮');
    await settle(fixture);
    expect(field().value).toBe('🏮');

    field().focus();
    await clickElsewhere(fixture);
    expect(host.commits).toEqual([]);

    field().focus();
    field().value = '  ';
    field().dispatchEvent(new InputEvent('input', { bubbles: true }));
    await clickElsewhere(fixture);
    expect(host.commits).toEqual([null]);
    // The trimmed value is what the field shows.
    expect(field().value).toBe('');
  });

  it('a flag and a joined family emoji survive a round trip', async () => {
    const { fixture, host } = start();
    const flag = '\u{1F1EF}\u{1F1F5}';
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
    for (const glyph of [flag, family]) {
      field().focus();
      field().value = glyph;
      field().dispatchEvent(new InputEvent('input', { bubbles: true }));
      await clickElsewhere(fixture);
      expect(host.commits.at(-1)).toBe(glyph);
      expect(field().value).toBe(glyph);
    }
  });

  it('takes a new stored value while nothing is being typed, and keeps what is', async () => {
    const { fixture, host } = start();
    host.value.set('🏮');
    await settle(fixture);
    expect(field().value).toBe('🏮');

    field().focus();
    field().value = '🗝️';
    field().dispatchEvent(new InputEvent('input', { bubbles: true }));
    host.value.set('🕯️');
    await settle(fixture);
    expect(field().value).toBe('🗝️');
  });

  it('composerEmoji: false does not turn the field menu off', async () => {
    // The setting governs the composer. The field reads no setting at all,
    // whatever the cache holds.
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(['chat-settings'], { composerEmoji: false });
    configureQueryTestBed(queryClient);
    const { fixture } = start();
    await type(fixture, ':smi');
    expect(await menu(fixture)).not.toBeNull();
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual([EMOJI_PROFILE.indexUrl]);
    queryClient.clear();
  });

  it('an index that will not load leaves a working text input', async () => {
    stubFetch({ datasetFails: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fixture, host } = start();
    await type(fixture, ':smile: ok');
    await loadSettled(fixture);
    expect(listbox()).toBeNull();
    expect(field().value).toBe(':smile: ok');
    await clickElsewhere(fixture);
    expect(host.commits).toEqual([':smile: ok']);
    expect(warn).toHaveBeenCalled();
  });

  it('takes its anchor and menu off the window when it is destroyed with the menu open', async () => {
    const { fixture } = mount(Removable);
    await type(fixture, ':smi');
    await menu(fixture);
    expect(field().className).toBe('qt-input qt-input-sm');
    expect(document.querySelector('.qt-emoji-field-anchor')).not.toBeNull();

    fixture.componentInstance.shown.set(false);
    await settle(fixture);
    expect(document.querySelector('.qt-emoji-field-anchor')).toBeNull();
    expect(listbox()).toBeNull();
  });
});
