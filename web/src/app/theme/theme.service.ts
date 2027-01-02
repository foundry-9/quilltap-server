import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, effect, inject, signal, untracked, type Signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { ThemePreview } from '@/lib/themes/editor-model';
import type { ThemeDomFeatures } from '@/lib/themes/feature-attributes';
import type { RefusedTheme } from '@/lib/themes/refused';
import type { ColorMode, SubsystemOverride } from '@/lib/themes/types';
import { THEME_PREFERENCE_SAVE_FAILED, fallbackNoticeOnce } from '@/lib/ui/theme/fallback-notice';
import {
  applyThemeToDom,
  fetchAvailableThemes,
  fetchThemePreference,
  fetchThemeTokens,
  getSystemDarkModePreference,
  resolveColorMode,
  saveThemePreference,
  setupSystemPreferenceListener,
} from '@/lib/ui/theme/theme-client';
import type { ThemeSummary } from '@/lib/ui/theme/types';

import { RealtimeService } from '../data/realtime.service';
import { SessionService } from '../startup/session.service';
import { ToastService } from '../ui/toast.service';

/** The id of the one `<style>` element that carries the shown theme's compiled CSS. */
export const THEME_STYLE_ELEMENT_ID = 'quilltap-theme-variables';

/** What a preference save may carry. */
type ThemePreferencePatch = Parameters<typeof saveThemePreference>[0];

/**
 * The app's theme: which one is worn, the colour mode, the list of themes, and
 * the one place the shown theme reaches the DOM.
 *
 * Themes load from the server (spec 2 §5.3): the list from `/api/v1/themes`, a
 * theme's compiled CSS from `/api/v1/themes/[themeId]?action=tokens`, the
 * preference from `/api/v1/user/profile?action=theme-preference`. Every
 * request, and the rules for the `<html>` attributes, is
 * `lib/ui/theme/theme-client.ts`.
 *
 * - The default theme injects no CSS; the app's own stylesheet is the default.
 * - A slow load for an earlier choice never lands over a later one (#276).
 * - Preference saves run one after another, so they cannot land out of order;
 *   a failed one is a toast and the choice stays for this visit.
 * - A preferred theme that cannot be worn (refused or gone) leaves the default
 *   standing and sets `fallbackNotice` once per browser, per theme;
 *   `ThemeFallbackNotifier` shows it.
 * - `setPreview` shows a theme in place of the worn one through the same
 *   `<style>` element and `<html>` attributes, leaving the worn theme and the
 *   stored preference alone.
 *
 * The preference is read once the session answers, and again when something
 * other than this service may have written it (`refreshPreference`). A read
 * never replaces a choice made since it began, nor one whose save is not done.
 *
 * None of this is in the query cache, so the service listens for the realtime
 * topics itself: `themes` reads the list again (a theme installed or uninstalled
 * in another window), `settings` the preference (a theme chosen there).
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);

  private readonly activeThemeIdState = signal<string | null>(null);
  private readonly colorModeState = signal<ColorMode>('system');
  private readonly systemPrefersDark = signal(getSystemDarkModePreference());
  private readonly availableThemesState = signal<ThemeSummary[]>([]);
  private readonly defaultThemeState = signal<ThemeSummary | null>(null);
  private readonly refusedThemesState = signal<RefusedTheme[]>([]);
  private readonly pendingFallbackNotice = signal<string | null>(null);
  // The worn theme: compiled CSS, the app-owned features it switches on, its choices.
  private readonly compiledCss = signal<string | null>(null);
  private readonly themeFeatures = signal<ThemeDomFeatures>({});
  private readonly themeChoices = signal<Record<string, string>>({});
  private readonly wornSubsystems = signal<Record<string, SubsystemOverride> | null>(null);
  // A theme shown in place of the worn one. The worn theme's state above is
  // kept, so clearing the preview needs no fetch.
  private readonly previewState = signal<ThemePreview | null>(null);
  private readonly themeRevisionState = signal(0);
  private readonly isLoadingState = signal(true);
  private readonly errorState = signal<string | null>(null);

  private readonly shownThemeId = computed(() => {
    const preview = this.previewState();
    return preview ? preview.themeId : this.activeThemeIdState();
  });
  private readonly shownCss = computed(() => {
    const preview = this.previewState();
    return preview ? preview.css || null : this.compiledCss();
  });
  private readonly shownFeatures = computed<ThemeDomFeatures>(() => {
    const preview = this.previewState();
    return preview ? preview.features : this.themeFeatures();
  });
  private readonly shownChoices = computed(() => {
    const preview = this.previewState();
    return preview ? preview.choices : this.themeChoices();
  });

  /** Latest requested theme id (#276): a slow load for an earlier choice must not land. */
  private latestThemeRequest = 0;
  /** Count the themes and the colour modes chosen here, so a preference read can tell that one was chosen after it began. */
  private themesChosen = 0;
  private colorModeChoices = 0;
  /**
   * Preference reads, numbered as they set out, and the newest that was
   * answered: an older answer is dropped after it. One that failed drops nothing.
   */
  private preferenceReads = 0;
  private answeredPreferenceRead = 0;
  /** The same for the readings of the list of themes. */
  private listReads = 0;
  private answeredListRead = 0;
  /** Choices still loading their CSS or being saved; a preference read waits for them. */
  private readonly unsettledChoices = new Set<Promise<void>>();
  /** Preference saves run one after another so they cannot land out of order. */
  private saveChain: Promise<unknown> = Promise.resolve();
  private lastCss: string | null = null;
  private lastPreview: ThemePreview | null = null;

  /** Currently worn theme id (null = the default theme). */
  readonly activeThemeId: Signal<string | null> = this.activeThemeIdState.asReadonly();
  /** The colour mode preference. */
  readonly colorMode: Signal<ColorMode> = this.colorModeState.asReadonly();
  /** The colour mode after the system preference is applied. */
  readonly resolvedColorMode: Signal<'light' | 'dark'> = computed(() =>
    resolveColorMode(this.colorModeState(), this.systemPrefersDark()),
  );
  /** The themes that can be worn, without the default. */
  readonly availableThemes: Signal<ThemeSummary[]> = this.availableThemesState.asReadonly();
  /** The default theme's own entry (null until loaded). */
  readonly defaultTheme: Signal<ThemeSummary | null> = this.defaultThemeState.asReadonly();
  /** Themes found but not worn: made for an earlier Quilltap. */
  readonly refusedThemes: Signal<RefusedTheme[]> = this.refusedThemesState.asReadonly();
  /** Changes whenever the injected theme CSS changes and on every preview change (a cache key for theme-coloured renders). */
  readonly themeRevision: Signal<number> = this.themeRevisionState.asReadonly();
  /** Whether theme data is still loading. */
  readonly isLoading: Signal<boolean> = this.isLoadingState.asReadonly();
  /** Any error from loading the preference. */
  readonly error: Signal<string | null> = this.errorState.asReadonly();
  /** Subsystem display overrides of the shown theme (null = none). */
  readonly subsystems: Signal<Record<string, SubsystemOverride> | null> = computed(() => {
    const preview = this.previewState();
    return preview ? preview.subsystems : this.wornSubsystems();
  });
  /** The theme being previewed in place of the worn one, or null. */
  readonly preview: Signal<{ themeId: string } | null> = computed(() => {
    const preview = this.previewState();
    return preview ? { themeId: preview.themeId } : null;
  });
  /** The notice that the preferred theme could not be worn, waiting to be shown, or null. */
  readonly fallbackNotice: Signal<string | null> = this.pendingFallbackNotice.asReadonly();

  constructor() {
    const stopListening = setupSystemPreferenceListener((prefersDark) => this.systemPrefersDark.set(prefersDark));
    inject(DestroyRef).onDestroy(stopListening);

    // The `<html>` class and attributes.
    effect(() => {
      applyThemeToDom(this.resolvedColorMode(), this.shownThemeId(), this.shownFeatures(), this.shownChoices());
    });

    // The compiled CSS: one `<style>` element with a stable id; none for the default theme.
    effect(() => {
      this.injectStyle(this.resolvedColorMode(), this.shownThemeId(), this.shownCss());
    });

    effect(() => {
      const css = this.shownCss();
      const preview = this.previewState();
      if (this.lastCss === css && this.lastPreview === preview) return;
      this.lastCss = css;
      this.lastPreview = preview;
      untracked(() => this.themeRevisionState.update((n) => n + 1));
    });

    const realtime = inject(RealtimeService);
    realtime.onTopic('themes', () => void this.refreshThemes());
    realtime.onTopic('settings', () => void this.refreshPreference());

    // Load at start and whenever the session's status changes.
    effect(() => {
      const status = this.session.status();
      untracked(() => void this.initialize(status));
    });
  }

  /** Wear `themeId` (null for the default) and keep the choice. */
  setTheme(themeId: string | null): Promise<void> {
    return this.trackChoice(this.chooseTheme(themeId));
  }

  /** Set the colour mode preference and keep it. */
  setColorMode(mode: ColorMode): Promise<void> {
    return this.trackChoice(this.chooseColorMode(mode));
  }

  /** Read the list of themes again. A read that fails leaves the list that is shown. */
  async refreshThemes(): Promise<void> {
    await this.loadAvailableThemes();
  }

  /**
   * Read the stored preference again and wear it, for when something else (an
   * import) may have written it. A read that fails leaves what is shown; this
   * never rejects.
   */
  async refreshPreference(): Promise<void> {
    // Until the session answers there is nothing to refresh: `initialize` reads it then.
    if (this.session.status() !== 'authenticated') return;
    try {
      await this.readPreference();
    } catch (err) {
      console.warn('Failed to read the theme preference again', { context: 'theme-service', error: getErrorMessage(err) });
    }
  }

  /** Show `value` in place of the worn theme, or (null) restore the worn theme without a fetch. */
  setPreview(value: ThemePreview | null): void {
    this.previewState.set(value);
  }

  /** Marks the fallback notice as shown. */
  clearFallbackNotice(): void {
    this.pendingFallbackNotice.set(null);
  }

  private trackChoice(choice: Promise<void>): Promise<void> {
    const settled = choice.finally(() => this.unsettledChoices.delete(settled));
    this.unsettledChoices.add(settled);
    return settled;
  }

  private async chooseTheme(themeId: string | null): Promise<void> {
    // Update local state immediately for responsiveness
    this.themesChosen++;
    const requestId = ++this.latestThemeRequest;
    this.activeThemeIdState.set(themeId);

    if (themeId) {
      await this.loadThemeTokens(themeId, requestId);
    } else {
      this.clearTheme();
    }

    if (this.session.status() === 'authenticated') {
      await this.enqueueSave({ activeThemeId: themeId });
    }
  }

  private async chooseColorMode(mode: ColorMode): Promise<void> {
    this.colorModeChoices++;
    this.colorModeState.set(mode);

    if (this.session.status() === 'authenticated') {
      await this.enqueueSave({ colorMode: mode });
    }
  }

  private injectStyle(mode: 'light' | 'dark', themeId: string | null, css: string | null): void {
    const existing = this.document.getElementById(THEME_STYLE_ELEMENT_ID);
    if (!css) {
      existing?.remove();
      return;
    }
    const style = existing ?? this.document.createElement('style');
    style.id = THEME_STYLE_ELEMENT_ID;
    style.setAttribute('data-theme-id', themeId ?? 'default');
    style.setAttribute('data-color-mode', mode);
    // The CSS holds both colour modes: a mode change must not make the browser parse it (and its fonts) again.
    if (style.textContent !== css) style.textContent = css;
    if (!existing) this.document.head.appendChild(style);
  }

  private clearTheme(): void {
    this.compiledCss.set(null);
    this.themeFeatures.set({});
    this.themeChoices.set({});
    this.wornSubsystems.set(null);
  }

  /** Load a theme's CSS; false when the theme is not registered. */
  private async loadThemeTokens(themeId: string, requestId: number): Promise<boolean> {
    const result = await fetchThemeTokens(themeId);
    // A newer choice has been made since; leave its styles alone.
    if (requestId !== this.latestThemeRequest) return true;
    if (!result) {
      this.clearTheme();
      return false;
    }
    this.compiledCss.set(result.css || null);
    this.themeFeatures.set(result.features);
    this.themeChoices.set(result.choices);
    this.wornSubsystems.set(result.subsystems);
    return true;
  }

  private async loadAvailableThemes(): Promise<void> {
    const read = ++this.listReads;
    const list = await fetchAvailableThemes();
    if (!list || read < this.answeredListRead) return;
    this.answeredListRead = read;
    const { themes, defaultTheme, refused } = list;
    this.availableThemesState.set(themes);
    this.defaultThemeState.set(defaultTheme);
    this.refusedThemesState.set(refused);
  }

  private async loadPreference(status: string): Promise<void> {
    // Don't load if not authenticated
    if (status !== 'authenticated') {
      this.isLoadingState.set(false);
      return;
    }

    try {
      await this.readPreference();
    } catch (err) {
      this.errorState.set(getErrorMessage(err));
    }
  }

  /** Read the stored preference and wear it. Throws when the read is refused. */
  private async readPreference(): Promise<void> {
    const read = ++this.preferenceReads;
    // A choice already made must reach the server first, or the read answers with the one before it.
    while (this.unsettledChoices.size > 0) await Promise.allSettled(this.unsettledChoices);

    const themesChosen = this.themesChosen;
    const colorModeChoices = this.colorModeChoices;
    const preference = await fetchThemePreference();
    if (!preference || read < this.answeredPreferenceRead) return;
    this.answeredPreferenceRead = read;

    // A choice made while the read was under way is the newer one. The two are
    // separate: choosing a theme does not turn away a stored colour mode.
    if (colorModeChoices === this.colorModeChoices) this.colorModeState.set(preference.colorMode);
    if (themesChosen === this.themesChosen) await this.wearStoredTheme(preference.activeThemeId);
  }

  /** Wear the theme the preference names; if it cannot be worn (refused or gone), the default stands in and the operator is told once. */
  private async wearStoredTheme(themeId: string | null): Promise<void> {
    // Worn already: its CSS is here, and a load that failed would take it off.
    if (themeId === this.activeThemeIdState() && this.compiledCss() !== null) return;

    const requestId = ++this.latestThemeRequest;
    this.activeThemeIdState.set(themeId);
    if (!themeId || themeId === 'default') {
      this.clearTheme();
      return;
    }
    if (await this.loadThemeTokens(themeId, requestId)) return;
    this.activeThemeIdState.set(null);
    const notice = fallbackNoticeOnce(themeId, this.refusedThemesState().find((entry) => entry.id === themeId));
    if (notice) this.pendingFallbackNotice.set(notice);
  }

  private async initialize(status: string): Promise<void> {
    this.isLoadingState.set(true);
    this.errorState.set(null);

    // The list of themes does not wait for the session.
    await this.loadAvailableThemes();

    // The preference does.
    if (status !== 'loading') {
      await this.loadPreference(status);
    }

    this.isLoadingState.set(false);
  }

  private enqueueSave(preference: ThemePreferencePatch): Promise<void> {
    const run = this.saveChain
      .catch(() => undefined)
      .then(() => saveThemePreference(preference))
      .catch(() => {
        this.toast.error(THEME_PREFERENCE_SAVE_FAILED);
      });
    this.saveChain = run;
    return run;
  }
}
