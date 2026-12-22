import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, viewChild } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';
import axe from 'axe-core';

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji';

import emojiIndex from '../../../../../public/emoji/emoji-index.v2.json';

import { DataFeedback } from '../../data/feedback';
import { clearBody, nextFrame, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { ToastRegion } from '../toast-region';
import { ToastService } from '../toast.service';
import { PrimitivesGallery, type GalleryOverlay } from './primitives-gallery';

/** The gallery as the app shell mounts it: beside the one toast region. */
@Component({
  selector: 'qt-test-gallery-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PrimitivesGallery, ToastRegion],
  template: `<qt-primitives-gallery /><qt-toast-region />`,
})
class GalleryHost {
  readonly gallery = viewChild.required(PrimitivesGallery);
}

/**
 * Rules axe cannot run in jsdom, each by name with its reason. Nothing is
 * here to hide a finding: `web/scripts/axe-gallery.mjs` runs every rule in a
 * real browser.
 */
const NOT_IN_JSDOM: Record<string, { enabled: false }> = {
  // Contrast is computed from painted colours and laid-out boxes; jsdom does
  // no layout and no cascade of the app's sheets (and has no canvas).
  'color-contrast': { enabled: false },
};

/**
 * Violations that are real and left in place, each with the pass it shows in
 * and its reason. A pass fails on any violation that is not here, and on any
 * row here that it no longer finds, so a fix fails until its row goes.
 */
const KNOWN: readonly { pass: string; rule: string; target: RegExp; reason: string }[] = [
  {
    pass: 'typeahead menu open',
    rule: 'label-content-name-mismatch',
    target: /^#qt-emoji-field-\d+-emoji-listbox-option-\d+$/,
    reason:
      'WCAG 2.5.3: a typeahead option is named by `aria-label` with its label alone, while it also shows its detail (the ' +
      'shortcode), so the visible text is longer than the name. This is React\'s DOM contract ' +
      '(`components/chat/lexical/typeahead/MenuPortal.tsx`, `aria-label={row.label}`), which the port keeps; the fix is ' +
      'to drop the `aria-label` in both UIs together.',
  },
  {
    pass: 'typeahead menu open',
    rule: 'region',
    target: /^\.qt-emoji-field-anchor$/,
    reason:
      'Best practice, not WCAG: the menu is drawn in an anchor on the window so that no scrolling ancestor clips it, ' +
      'which puts it outside the page\'s landmarks. The field owns it through `aria-controls`. React places it the same way.',
  },
];

/** Every primitive's mark in the DOM: found at rest unless an overlay or a step is named. */
const AT_REST = [
  'qt-primitives-gallery',
  'qt-page-title h1',
  'qt-brand-name',
  'qt-section-jump select',
  'qt-icon',
  'qt-glyph [data-glyph="emoji"]',
  'qt-glyph [data-glyph="mask"]',
  'qt-glyph [data-glyph="fallback"]',
  'qt-spinner svg',
  'qt-emoji-field input[role="combobox"]',
  'qt-glyph-editor [data-testid="glyph-editor"]',
  'qt-avatar .qt-avatar-image',
  'qt-avatar button',
  'qt-avatar-stack',
  'qt-empty-state',
  'qt-empty-state-panel',
  'qt-error-alert',
  'qt-loading-state',
  'qt-form-actions button',
  'qt-destructive-actions .qt-button-destructive',
  'qt-segmented-radio-group[role="radiogroup"] [role="radio"]',
  'qt-model-selector select',
  'qt-model-selector input[role="combobox"]',
  'option[qtProfileOption]',
  'input#gallery-range[type="range"]',
  'qt-section-header h3',
  'qt-list-pager nav',
  'qt-wizard-step-indicator nav',
  'qt-help-topic-button button',
  'qt-missing-api-key-badge',
  'qt-provider-icon',
  'qt-provider-badge [data-provider-badge]',
  'qt-provider-model-badge',
  'qt-route-trail-badge ul',
  'qt-progress-bar .qt-progress',
  'qt-tooltip.qt-tooltip-anchor',
  '[qtActivateOnKey][role="button"]',
  'qt-collapsible-card .qt-collapsible-card',
  'qt-settings-card',
  'qt-modal',
  'qt-wizard-modal',
  'qt-memory-cascade-dialog',
  'qt-floating-dialog',
  'qt-slide-over-panel',
  'qt-delete-confirm-popover',
  'qt-toast-region [data-toast-container]',
] as const;

describe('the primitives gallery', () => {
  let queryClient: QueryClient;
  let fixture: ComponentFixture<GalleryHost>;
  let gallery: PrimitivesGallery;

  beforeEach(async () => {
    // No server: the instance reports ready, the provider list is empty, and
    // every other address (the chat settings among them) answers 404, so each
    // primitive that reads server state shows its own fallback. The emoji
    // index is a static file of the app's own, so it is served.
    EMOJI_PROFILE.loader.resetForTests();
    window.localStorage.clear();
    const { fetchImpl } = routedFetch({
      'GET /api/v1/system/unlock': { state: 'resolved' },
      'GET /api/v1/providers': { providers: [] },
      [`GET ${EMOJI_PROFILE.indexUrl}`]: emojiIndex,
    });
    vi.stubGlobal('fetch', fetchImpl);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient, [provideZonelessChangeDetection(), { provide: DataFeedback, useExisting: ToastService }]);
    fixture = TestBed.createComponent(GalleryHost);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    await settle(fixture);
    gallery = fixture.componentInstance.gallery();
  });

  afterEach(() => {
    queryClient.clear();
    clearBody();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Let an opened overlay draw, take focus (a frame later) and settle. */
  async function drawn(): Promise<void> {
    await settle(fixture);
    await nextFrame();
    await settle(fixture);
  }

  /**
   * Run axe over the whole document and hold it to {@link KNOWN}. One line per
   * pass goes to the console; the runner shows a passing spec's lines with
   * `ng test --watch=false --reporters verbose`.
   */
  async function audit(label: string): Promise<void> {
    const results = await axe.run(document.body, { rules: NOT_IN_JSDOM });
    const found = results.violations.flatMap((violation) =>
      violation.nodes.map((node) => ({ rule: violation.id, target: node.target.join(' '), html: node.html, help: violation.help })),
    );
    const known = KNOWN.filter((row) => row.pass === label);
    const isKnown = (violation: { rule: string; target: string }) =>
      known.some((row) => row.rule === violation.rule && row.target.test(violation.target));
    console.info(
      `axe: ${label} — ${found.filter((violation) => !isKnown(violation)).length} violations` +
        (known.length > 0 ? ` (and ${found.filter(isKnown).length} known, see KNOWN)` : '') +
        `, ${results.passes.length} passes`,
    );
    for (const violation of found) {
      console.info(`  ${isKnown(violation) ? 'known' : 'NEW'} ${violation.rule}: ${violation.target} (${violation.help}) ${violation.html}`);
    }
    expect(found.filter((violation) => !isKnown(violation)).map(({ rule, target }) => ({ rule, target }))).toEqual([]);
    const stale = known.filter((row) => !found.some((violation) => row.rule === violation.rule && row.target.test(violation.target)));
    expect(stale.map(({ rule, target }) => ({ rule, target: String(target) }))).toEqual([]);
  }

  const present = (selector: string) => document.querySelector(selector) !== null;
  const testId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

  it('mounts every primitive at rest', () => {
    const missing = AT_REST.filter((selector) => !present(selector));
    expect(missing).toEqual([]);
    // One page heading, and a section heading for each group.
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelectorAll('main > div > section > h2, main > section > h2').length).toBe(14);
  });

  it('passes axe at rest', async () => {
    await audit('at rest');
  }, 60_000);

  const OVERLAYS: readonly { name: GalleryOverlay; label: string; mark: string }[] = [
    { name: 'modal', label: 'modal', mark: '[data-testid="gallery-modal"]' },
    { name: 'wizard', label: 'wizard modal', mark: '[data-qt-modal] .qt-dialog-footer' },
    { name: 'memory-cascade', label: 'memory cascade dialog', mark: '[role="alertdialog"] input[name="cascadeAction"]' },
    { name: 'floating', label: 'floating dialog', mark: '.qt-floating-dialog[role="dialog"]' },
    { name: 'slide-over', label: 'slide-over panel', mark: '.qt-slide-over-panel[data-open="true"]' },
    { name: 'popover', label: 'delete-confirm popover', mark: '.qt-popover[role="alertdialog"]' },
    { name: 'card-delete', label: 'settings card delete confirmation', mark: 'qt-settings-card .qt-popover[role="alertdialog"]' },
  ];

  for (const overlay of OVERLAYS) {
    it(`passes axe with the ${overlay.label} open`, async () => {
      expect(present(overlay.mark)).toBe(false);
      gallery.show(overlay.name);
      await drawn();
      expect(present(overlay.mark)).toBe(true);

      await audit(`${overlay.label} open`);

      gallery.hide(overlay.name);
      await drawn();
      expect(present(overlay.mark)).toBe(false);
    }, 60_000);
  }

  it('opens each overlay from its button', async () => {
    for (const name of ['modal', 'wizard', 'memory-cascade', 'floating', 'slide-over', 'popover'] as const) {
      testId(`gallery-open-${name}`).click();
      await drawn();
      expect(gallery.isShowing(name)).toBe(true);
      gallery.hide(name);
      await drawn();
    }
  });

  const ASKS: readonly { label: string; button: string; mark: string; dismiss: string }[] = [
    { label: 'an alert', button: 'gallery-open-alert', mark: '.qt-dialog[role="alertdialog"]', dismiss: 'Close' },
    { label: 'a confirmation', button: 'gallery-open-confirm', mark: '.qt-dialog[role="alertdialog"]', dismiss: 'Cancel' },
    {
      label: 'a destructive confirmation',
      button: 'gallery-open-confirm-danger',
      mark: '.qt-dialog[role="alertdialog"] .qt-button-destructive',
      dismiss: 'Cancel',
    },
    { label: 'a prompt', button: 'gallery-open-prompt', mark: '.qt-dialog[role="dialog"] input', dismiss: 'Cancel' },
  ];

  for (const ask of ASKS) {
    it(`passes axe with ${ask.label} open`, async () => {
      testId(ask.button).click();
      await drawn();
      expect(present(ask.mark)).toBe(true);

      await audit(`${ask.label} open`);

      // The dialog service marks the element it mounts the dialog on; the shell draws the dialog on the window.
      expect(present('[data-qt-imperative-dialog]')).toBe(true);
      const dialog = document.querySelector<HTMLElement>('.qt-dialog')!;
      [...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === ask.dismiss)!.click();
      await drawn();
      expect(present('[data-qt-imperative-dialog]')).toBe(false);
      expect(gallery.last()).not.toBe('nothing yet');
    }, 60_000);
  }

  it('passes axe with one toast of each kind showing', async () => {
    for (const kind of ['success', 'info', 'warning', 'error'] as const) testId(`gallery-toast-${kind}`).click();
    await drawn();
    expect(document.querySelectorAll('[data-toast-id]')).toHaveLength(4);
    expect(present('.qt-toast-action')).toBe(true);

    await audit('four toasts showing');
  }, 60_000);

  it('passes axe with the typeahead menu open under the emoji field', async () => {
    const field = document.querySelector<HTMLInputElement>('qt-emoji-field input')!;
    field.focus();
    field.value = '';
    // One character at a time with the caret after it, as a person types.
    for (const char of ':lan') {
      field.value += char;
      field.setSelectionRange(field.value.length, field.value.length);
      field.dispatchEvent(new InputEvent('input', { bubbles: true, data: char }));
      await settle(fixture);
    }
    await EMOJI_PROFILE.loader.load();
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(present('.qt-typeahead-menu[role="listbox"]')).toBe(true);
    });
    expect(present('.qt-typeahead-menu[role="listbox"]')).toBe(true);

    await audit('typeahead menu open');
  }, 60_000);

  it('passes axe with a dialog in the pane, which is placed in the pane’s host', async () => {
    expect(present('qt-pane-dialog-host')).toBe(false);
    testId('gallery-open-pane').click();
    await drawn();
    expect(present('qt-pane-dialog-host')).toBe(true);
    testId('gallery-open-pane-modal').click();
    await drawn();
    expect(present('qt-pane-dialog-host [data-qt-modal]')).toBe(true);

    await audit('pane dialog open');

    // Removing the pane takes its dialog and the layer with it: the next dialog is on the window again.
    gallery.hide('pane');
    await drawn();
    expect(present('qt-pane-dialog-host')).toBe(false);
    expect(gallery.isShowing('pane-modal')).toBe(false);
    gallery.show('modal');
    await drawn();
    expect(document.querySelector('[data-testid="gallery-modal"]')!.closest('qt-pane-dialog-host')).toBeNull();
  }, 60_000);

  it('a help button asks the gallery’s own help door, which says so in a toast', async () => {
    document.querySelector<HTMLElement>('qt-help-topic-button button[aria-label="Help: API Keys"]')!.click();
    await drawn();
    expect(document.querySelector('[data-toast-id]')!.textContent).toContain('api-keys-settings');
  });
});
