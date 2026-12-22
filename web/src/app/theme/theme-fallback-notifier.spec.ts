import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { THEME_FALLBACK_ACTION_LABEL, THEME_FALLBACK_NOTICE_MS } from '@/lib/ui/theme/fallback-notice';

import { PageNavigator } from '../startup/page-navigator';
import { clearBody } from '../testing/dom';
import { ToastService } from '../ui/toast.service';
import { THEME_SETTINGS_OPENER, ThemeFallbackNotifier } from './theme-fallback-notifier';
import { ThemeService } from './theme.service';

const NOTICE =
  'The theme “moth-eaten” could not be found in the wardrobe, so Quilltap has returned to its Default attire for the present.';

describe('ThemeFallbackNotifier', () => {
  const fallbackNotice = signal<string | null>(null);
  const clearFallbackNotice = vi.fn(() => fallbackNotice.set(null));
  const go = vi.fn();

  function start(providers: unknown[] = []) {
    TestBed.configureTestingModule({
      providers: [
        { provide: ThemeService, useValue: { fallbackNotice, clearFallbackNotice } },
        { provide: PageNavigator, useValue: { path: '/', pathAndSearch: '/', go, reload: vi.fn() } },
        ...(providers as []),
      ],
    });
    TestBed.inject(ThemeFallbackNotifier);
    TestBed.tick();
    return TestBed.inject(ToastService);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    fallbackNotice.set(null);
    clearFallbackNotice.mockClear();
    go.mockClear();
  });

  afterEach(() => {
    clearBody();
    vi.useRealTimers();
  });

  it('shows nothing while there is no notice', () => {
    const toasts = start();

    expect(toasts.toasts()).toEqual([]);
    expect(clearFallbackNotice).not.toHaveBeenCalled();
  });

  it('shows the notice as a warning with the Open settings action, once, and marks it shown', () => {
    const toasts = start();

    fallbackNotice.set(NOTICE);
    TestBed.tick();

    expect(toasts.toasts()).toHaveLength(1);
    const toast = toasts.toasts()[0];
    expect(toast?.type).toBe('warning');
    expect(toast?.message).toBe(NOTICE);
    expect(toast?.action?.label).toBe(THEME_FALLBACK_ACTION_LABEL);
    expect(toast?.action?.label).toBe('Open settings');
    expect(clearFallbackNotice).toHaveBeenCalledTimes(1);
    expect(fallbackNotice()).toBeNull();

    TestBed.tick();
    expect(toasts.toasts()).toHaveLength(1);
  });

  it('stays ten seconds: longer than a plain warning', () => {
    const toasts = start();
    fallbackNotice.set(NOTICE);
    TestBed.tick();

    vi.advanceTimersByTime(THEME_FALLBACK_NOTICE_MS - 1);
    expect(toasts.toasts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(toasts.toasts()).toHaveLength(0);
  });

  it('opens the Appearance card as a page by default', () => {
    const toasts = start();
    fallbackNotice.set(NOTICE);
    TestBed.tick();

    toasts.toasts()[0]?.action?.onClick();

    expect(go).toHaveBeenCalledWith('/settings?section=appearance');
  });

  it('opens it through the door the workspace provides, when one is provided', () => {
    const open = vi.fn();
    const toasts = start([{ provide: THEME_SETTINGS_OPENER, useValue: open }]);
    fallbackNotice.set(NOTICE);
    TestBed.tick();

    toasts.toasts()[0]?.action?.onClick();

    expect(open).toHaveBeenCalledWith('/settings?section=appearance');
    expect(go).not.toHaveBeenCalled();
  });
});
