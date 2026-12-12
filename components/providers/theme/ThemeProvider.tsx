'use client';

/**
 * Theme Provider Component
 *
 * React context provider for the Quilltap theming system.
 * Manages theme selection and color mode preferences, and injects the active
 * theme's CSS (compiled server-side; the default theme injects none).
 *
 * Features:
 * - Theme selection (default or a bundle theme)
 * - Color mode (light/dark/system)
 * - System preference detection
 * - Persistent preferences via API
 * - A one-time notice when the preferred theme can no longer be worn
 * - A preview slot (`setPreview`): a theme shown in place of the worn one,
 *   through the same `<style>` element and `<html>` attributes, leaving the
 *   worn theme and the stored preference alone
 *
 * @module providers/theme/ThemeProvider
 */

import {
  createContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import { useSession } from '@/components/providers/session-provider';
import { ThemeStyleInjector } from '@/components/providers/theme-style-injector';
import type { ThemeContextValue, ThemeProviderProps, ThemeSummary } from './types';
import type { ColorMode, SubsystemOverride } from '@/lib/themes/types';
import type { ThemePreview } from '@/lib/themes/editor-model';
import type { ThemeDomFeatures } from '@/lib/themes/feature-attributes';
import type { RefusedTheme } from '@/lib/themes/refused';
import { showErrorToast } from '@/lib/toast';
import {
  resolveColorMode,
  applyThemeToDom,
  setupSystemPreferenceListener,
  getSystemDarkModePreference,
  fetchThemeTokens,
  fetchAvailableThemes,
  fetchThemePreference,
  saveThemePreference,
} from './theme-utils';
import { getErrorMessage } from '@/lib/error-utils';

/** The notice shown when the preferred theme is not registered. */
function fallbackNotice(themeId: string, refused: RefusedTheme | undefined): string {
  if (refused) return `${refused.message} Quilltap has returned to its Default attire for the present.`;
  return `The theme “${themeId}” could not be found in the wardrobe, so Quilltap has returned to its Default attire for the present.`;
}

const FALLBACK_NOTICE_KEY = 'quilltap.themeFallbackNoticed';

/**
 * Say once (per browser, per theme id) that the preferred theme could not be
 * worn: returns the notice to show, or null when it has been shown before.
 * Storage may be unavailable; then the notice simply shows each load.
 *
 * The provider only holds the notice; `ThemeFallbackNotice`, mounted inside
 * the workspace, shows it, because its "Open settings" action must open the
 * Settings tab in place, and this provider sits above the workspace.
 */
function fallbackNoticeOnce(themeId: string, refused: RefusedTheme | undefined): string | null {
  let seen: string[] = [];
  try {
    seen = JSON.parse(window.localStorage.getItem(FALLBACK_NOTICE_KEY) || '[]');
    if (!Array.isArray(seen)) seen = [];
  } catch {
    seen = [];
  }
  if (seen.includes(themeId)) return null;
  try {
    window.localStorage.setItem(FALLBACK_NOTICE_KEY, JSON.stringify([...seen, themeId]));
  } catch {
    // Storage unavailable: the notice shows again next time.
  }
  return fallbackNotice(themeId, refused);
}

/**
 * Theme context - exported for useTheme hook
 */
export const ThemeContext = createContext<ThemeContextValue | null>(null);

/**
 * ThemeProvider Component
 *
 * Manages all theme state and provides it to the app via context.
 * Handles loading preferences from API, system preference detection,
 * and applying theme styles to the DOM.
 *
 * @param props - ThemeProviderProps
 * @returns JSX.Element
 */
export function ThemeProvider({
  children,
  initialPreference,
}: ThemeProviderProps) {
  const { status } = useSession();

  // ============================================================================
  // STATE
  // ============================================================================

  const [activeThemeId, setActiveThemeId] = useState<string | null>(
    initialPreference?.activeThemeId ?? null
  );
  const [colorMode, setColorModeState] = useState<ColorMode>(
    initialPreference?.colorMode ?? 'system'
  );
  const [resolvedColorMode, setResolvedColorMode] = useState<'light' | 'dark'>('light');
  const [availableThemes, setAvailableThemes] = useState<ThemeSummary[]>([]);
  const [defaultTheme, setDefaultTheme] = useState<ThemeSummary | null>(null);
  const [refusedThemes, setRefusedThemes] = useState<RefusedTheme[]>([]);
  // The fallback notice waiting for ThemeFallbackNotice to show it.
  const [pendingFallbackNotice, setPendingFallbackNotice] = useState<string | null>(null);
  const clearFallbackNotice = useCallback(() => setPendingFallbackNotice(null), []);
  // The active theme: compiled CSS, the app-owned features it switches on, its choices.
  const [compiledCss, setCompiledCss] = useState<string | null>(null);
  const [themeFeatures, setThemeFeatures] = useState<ThemeDomFeatures>({});
  const [themeChoices, setThemeChoices] = useState<Record<string, string>>({});
  const [subsystems, setSubsystems] = useState<Record<string, SubsystemOverride> | null>(null);
  // A theme shown in place of the worn one (the theme editor). The worn
  // theme's state above is kept, so clearing the preview needs no fetch.
  const [previewState, setPreviewState] = useState<ThemePreview | null>(null);
  const shownThemeId = previewState ? previewState.themeId : activeThemeId;
  const shownCss = previewState ? previewState.css || null : compiledCss;
  const shownFeatures = previewState ? previewState.features : themeFeatures;
  const shownChoices = previewState ? previewState.choices : themeChoices;
  const shownSubsystems = previewState ? previewState.subsystems : subsystems;
  // Bumped whenever the injected CSS changes and on every preview change, so
  // renderers that bake theme colours into their output (diagrams) can key
  // their caches on it.
  const [themeRevision, setThemeRevision] = useState(0);
  const lastCssRef = useRef<string | null>(null);
  // Latest requested theme id (#276): a slow load for an earlier choice must not land
  const latestThemeRequestRef = useRef(0);
  // Preference saves run one after another so they cannot land out of order
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const lastPreviewRef = useRef<ThemePreview | null>(null);
  useEffect(() => {
    if (lastCssRef.current === shownCss && lastPreviewRef.current === previewState) return;
    lastCssRef.current = shownCss;
    lastPreviewRef.current = previewState;
    setThemeRevision((n) => n + 1);
  }, [shownCss, previewState]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ============================================================================
  // SYSTEM PREFERENCE DETECTION
  // ============================================================================

  useEffect(() => {
    // Only run in browser
    if (typeof window === 'undefined') return;

    const updateResolvedMode = (systemPrefersDark: boolean) => {
      const resolved = resolveColorMode(colorMode, systemPrefersDark);
      setResolvedColorMode(resolved);
    };

    // Set initial value
    const systemPrefersDark = getSystemDarkModePreference();
    updateResolvedMode(systemPrefersDark);

    // Listen for system preference changes
    const cleanup = setupSystemPreferenceListener((prefersDark) => {
      updateResolvedMode(prefersDark);
    });

    return cleanup;
  }, [colorMode]);

  // ============================================================================
  // APPLY THEME TO DOM
  // ============================================================================

  useEffect(() => {
    applyThemeToDom(resolvedColorMode, shownThemeId, shownFeatures, shownChoices);
  }, [resolvedColorMode, shownThemeId, shownFeatures, shownChoices]);

  // ============================================================================
  // LOAD INITIAL DATA
  // ============================================================================

  const clearTheme = useCallback(() => {
    setCompiledCss(null);
    setThemeFeatures({});
    setThemeChoices({});
    setSubsystems(null);
  }, []);

  /** Load a theme's CSS; false when the theme is not registered. */
  const loadThemeTokens = useCallback(async (themeId: string, requestId?: number): Promise<boolean> => {
    const result = await fetchThemeTokens(themeId);
    // A newer choice has been made since; leave its styles alone.
    if (requestId !== undefined && requestId !== latestThemeRequestRef.current) return true;
    if (!result) {
      clearTheme();
      return false;
    }
    setCompiledCss(result.css || null);
    setThemeFeatures(result.features);
    setThemeChoices(result.choices);
    setSubsystems(result.subsystems);
    return true;
  }, [clearTheme]);

  const loadAvailableThemes = useCallback(async () => {
    const { themes, defaultTheme: defaultEntry, refused } = await fetchAvailableThemes();
    setAvailableThemes(themes);
    setDefaultTheme(defaultEntry);
    setRefusedThemes(refused);
    return refused;
  }, []);

  const loadPreference = useCallback(async (refused: RefusedTheme[]) => {
    // Don't load if not authenticated
    if (status !== 'authenticated') {
      setIsLoading(false);
      return;
    }

    try {
      const preference = await fetchThemePreference();
      if (preference) {
        setActiveThemeId(preference.activeThemeId);
        setColorModeState(preference.colorMode);

        // If a theme is selected, load it; if it cannot be worn (refused or
        // gone), the default stands in and the operator is told once.
        if (preference.activeThemeId && preference.activeThemeId !== 'default') {
          const worn = await loadThemeTokens(preference.activeThemeId);
          if (!worn) {
            setActiveThemeId(null);
            const notice = fallbackNoticeOnce(preference.activeThemeId, refused.find(r => r.id === preference.activeThemeId));
            if (notice) setPendingFallbackNotice(notice);
          }
        }
      }
    } catch (err) {
      const message = getErrorMessage(err);
      setError(message);
    }
  }, [status, loadThemeTokens]);

  // Load on mount and auth state change
  useEffect(() => {
    const initialize = async () => {
      setIsLoading(true);
      setError(null);

      // Load themes list (doesn't require auth)
      const refused = await loadAvailableThemes();

      // Load user preference (requires auth)
      if (status !== 'loading') {
        await loadPreference(refused);
      }

      setIsLoading(false);
    };

    initialize();
  }, [status, loadAvailableThemes, loadPreference]);

  // ============================================================================
  // ACTIONS
  // ============================================================================

  const enqueueSave = useCallback(
    (preference: Parameters<typeof saveThemePreference>[0]): Promise<void> => {
      const run = saveChainRef.current
        .catch(() => undefined)
        .then(() => saveThemePreference(preference))
        .catch(() => {
          showErrorToast('The gentleman at the ledger declined to note your preference; it will not outlast this visit.');
        });
      saveChainRef.current = run;
      return run;
    },
    []
  );

  const setTheme = useCallback(
    async (themeId: string | null) => {
      // Update local state immediately for responsiveness
      const requestId = ++latestThemeRequestRef.current;
      setActiveThemeId(themeId);

      // Load the new theme's CSS
      if (themeId) {
        await loadThemeTokens(themeId, requestId);
      } else {
        clearTheme();
      }

      // Persist to server
      if (status === 'authenticated') {
        await enqueueSave({ activeThemeId: themeId });
      }
    },
    [status, loadThemeTokens, clearTheme, enqueueSave]
  );

  const setColorMode = useCallback(
    async (mode: ColorMode) => {
      // Update local state immediately
      setColorModeState(mode);

      // Persist to server
      if (status === 'authenticated') {
        await enqueueSave({ colorMode: mode });
      }
    },
    [status, enqueueSave]
  );

  const refreshThemes = useCallback(async () => {
    await loadAvailableThemes();
  }, [loadAvailableThemes]);

  const setPreview = useCallback((value: ThemePreview | null) => {
    setPreviewState(value);
  }, []);
  const preview = useMemo(() => (previewState ? { themeId: previewState.themeId } : null), [previewState]);

  // ============================================================================
  // CONTEXT VALUE
  // ============================================================================

  const value = useMemo<ThemeContextValue>(
    () => ({
      activeThemeId,
      colorMode,
      resolvedColorMode,
      availableThemes,
      defaultTheme,
      refusedThemes,
      themeRevision,
      isLoading,
      error,
      subsystems: shownSubsystems,
      setTheme,
      setColorMode,
      refreshThemes,
      preview,
      setPreview,
      fallbackNotice: pendingFallbackNotice,
      clearFallbackNotice,
    }),
    [
      activeThemeId,
      colorMode,
      resolvedColorMode,
      availableThemes,
      defaultTheme,
      refusedThemes,
      themeRevision,
      isLoading,
      error,
      shownSubsystems,
      setTheme,
      setColorMode,
      refreshThemes,
      preview,
      setPreview,
      pendingFallbackNotice,
      clearFallbackNotice,
    ]
  );

  return (
    <ThemeContext.Provider value={value}>
      <ThemeStyleInjector
        mode={resolvedColorMode}
        themeId={shownThemeId}
        compiledCss={shownCss}
      />
      {children}
    </ThemeContext.Provider>
  );
}
