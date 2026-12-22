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

import { SessionService } from '../startup/session.service';
import { ToastService } from '../ui/toast.service';

/** The id of the one `<style>` element that carries the shown theme's compiled CSS. */
export const THEME_STYLE_ELEMENT_ID = 'quilltap-theme-variables';

/** What a preference save may carry. */
type ThemePreferencePatch = Parameters<typeof saveThemePreference>[0];

/**
 * The app's theme: which one is worn, the colour mode, the list of themes,
 * and the one place the shown theme reaches the DOM. The port of
 * `ThemeProvider` (`components/providers/theme/ThemeProvider.tsx`), with
 * `ThemeStyleInjector` (`components/providers/theme-style-injector.tsx`) and
 * `useTheme` folded in: a component reads the signals and calls the methods
 * React's `ThemeContextValue` names.
 *
 * Themes load from the server (spec 2 §5.3): the list from `/api/v1/themes`,
 * a theme's compiled CSS from `/api/v1/themes/[themeId]?action=tokens`, the
 * preference from `/api/v1/user/profile?action=theme-preference`. Every
 * request, and the rules for the `<html>` attributes, is
 * `lib/ui/theme/theme-client.ts`, shared with React.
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
 * The preference is read once the session answers, as in React.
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

    // Load at start and whenever the session's status changes.
    effect(() => {
      const status = this.session.status();
      untracked(() => void this.initialize(status));
    });
  }

  /** Wear `themeId` (null for the default) and keep the choice. */
  async setTheme(themeId: string | null): Promise<void> {
    // Update local state immediately for responsiveness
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

  /** Set the colour mode preference and keep it. */
  async setColorMode(mode: ColorMode): Promise<void> {
    this.colorModeState.set(mode);

    if (this.session.status() === 'authenticated') {
      await this.enqueueSave({ colorMode: mode });
    }
  }

  /** Read the list of themes again. */
  async refreshThemes(): Promise<void> {
    await this.loadAvailableThemes();
  }

  /** Show `value` in place of the worn theme, or (null) restore the worn theme without a fetch. */
  setPreview(value: ThemePreview | null): void {
    this.previewState.set(value);
  }

  /** Marks the fallback notice as shown. */
  clearFallbackNotice(): void {
    this.pendingFallbackNotice.set(null);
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
    style.textContent = css;
    if (!existing) this.document.head.appendChild(style);
  }

  private clearTheme(): void {
    this.compiledCss.set(null);
    this.themeFeatures.set({});
    this.themeChoices.set({});
    this.wornSubsystems.set(null);
  }

  /** Load a theme's CSS; false when the theme is not registered. */
  private async loadThemeTokens(themeId: string, requestId?: number): Promise<boolean> {
    const result = await fetchThemeTokens(themeId);
    // A newer choice has been made since; leave its styles alone.
    if (requestId !== undefined && requestId !== this.latestThemeRequest) return true;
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

  private async loadAvailableThemes(): Promise<RefusedTheme[]> {
    const { themes, defaultTheme, refused } = await fetchAvailableThemes();
    this.availableThemesState.set(themes);
    this.defaultThemeState.set(defaultTheme);
    this.refusedThemesState.set(refused);
    return refused;
  }

  private async loadPreference(status: string, refused: RefusedTheme[]): Promise<void> {
    // Don't load if not authenticated
    if (status !== 'authenticated') {
      this.isLoadingState.set(false);
      return;
    }

    try {
      const preference = await fetchThemePreference();
      if (preference) {
        this.activeThemeIdState.set(preference.activeThemeId);
        this.colorModeState.set(preference.colorMode);

        // If a theme is selected, load it; if it cannot be worn (refused or
        // gone), the default stands in and the operator is told once.
        const wanted = preference.activeThemeId;
        if (wanted && wanted !== 'default') {
          const worn = await this.loadThemeTokens(wanted);
          if (!worn) {
            this.activeThemeIdState.set(null);
            const notice = fallbackNoticeOnce(wanted, refused.find((entry) => entry.id === wanted));
            if (notice) this.pendingFallbackNotice.set(notice);
          }
        }
      }
    } catch (err) {
      this.errorState.set(getErrorMessage(err));
    }
  }

  private async initialize(status: string): Promise<void> {
    this.isLoadingState.set(true);
    this.errorState.set(null);

    // The list of themes does not wait for the session.
    const refused = await this.loadAvailableThemes();

    // The preference does.
    if (status !== 'loading') {
      await this.loadPreference(status, refused);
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
