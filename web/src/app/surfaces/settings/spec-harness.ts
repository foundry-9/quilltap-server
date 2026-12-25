/** What the Settings specs share: a themed, sessioned test bed over a routed `fetch`. Imported by `*.spec.ts` files only. */

import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, signal, viewChild, type EnvironmentProviders, type Provider, type Type } from '@angular/core';
import { provideRouter } from '@angular/router';
import type { QueryClient } from '@tanstack/angular-query';
import { vi } from 'vitest';

import type { RefusedTheme } from '@/lib/themes/refused';
import type { ColorMode } from '@/lib/themes/types';
import type { ThemeSummary } from '@/lib/ui/theme/types';

import { mount, settle } from '../../testing/dom';
import {
  configureQueryTestBed,
  createTestQueryClient,
  routedFetch,
  type RecordedRequest,
  type RouteAnswer,
} from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { ThemeService } from '../../theme/theme.service';

/** A healthy, empty instance: what every request the page makes of its own accord answers. */
export const QUIET_ROUTES: Record<string, RouteAnswer> = {
  'GET /api/v1/settings/chat': { conciergeSettings: { enabled: true } },
  'GET /api/v1/connection-profiles': { profiles: [] },
  'GET /api/v1/image-profiles': { profiles: [] },
  'GET /api/v1/embedding-profiles': { profiles: [] },
  'GET /api/v1/api-keys': { apiKeys: [], count: 0 },
  'GET /api/v1/providers': { providers: [] },
  'GET /api/v1/memories?action=backfill-embeddings': { progress: { remaining: 0, inFlight: 0 } },
  'GET /api/v1/system/tools?action=tasks-queue': { stats: { failed: 0 } },
  'GET /api/v1/plugins': { plugins: [], errors: [] },
  'GET /api/v1/system/unlock': { state: 'resolved' },
  'GET /api/v1/tags': { tags: [] },
};

/** The theme service's face, steered by the spec. */
export function fakeTheme() {
  const theme = {
    activeThemeId: signal<string | null>(null),
    colorMode: signal<ColorMode>('system'),
    resolvedColorMode: signal<'light' | 'dark'>('light'),
    availableThemes: signal<ThemeSummary[]>([]),
    defaultTheme: signal<ThemeSummary | null>(null),
    refusedThemes: signal<RefusedTheme[]>([]),
    isLoading: signal(false),
    error: signal<string | null>(null),
    subsystems: signal<Record<string, { name?: string }> | null>(null),
    setTheme: vi.fn(async (id: string | null) => theme.activeThemeId.set(id)),
    setColorMode: vi.fn(async (mode: ColorMode) => theme.colorMode.set(mode)),
    refreshThemes: vi.fn(async () => undefined),
  };
  return theme;
}

/** Stands where the page would, so a component with required inputs has them from its first render. */
@Component({
  selector: 'qt-settings-spec-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgComponentOutlet],
  template: `@if (component(); as shown) {<ng-container [ngComponentOutlet]="shown" [ngComponentOutletInputs]="inputs()" />}`,
})
class SpecHost {
  readonly component = signal<Type<unknown> | null>(null);
  readonly inputs = signal<Record<string, unknown>>({});
  readonly outlet = viewChild(NgComponentOutlet);
}

export interface SettingsBed<T> {
  /** The component under test. */
  instance: T;
  element: HTMLElement;
  requests: RecordedRequest[];
  theme: ReturnType<typeof fakeTheme>;
  client: QueryClient;
  /** Render until `check` stops throwing. */
  until: (check: () => void) => Promise<void>;
}

/** Mount `component` in the document over `routes` (added to {@link QUIET_ROUTES}). */
export async function mountSettings<T>(
  component: Type<T>,
  {
    routes = {},
    providers = [],
    inputs = {},
    theme = fakeTheme(),
  }: {
    routes?: Record<string, RouteAnswer>;
    providers?: (Provider | EnvironmentProviders)[];
    inputs?: Record<string, unknown>;
    theme?: ReturnType<typeof fakeTheme>;
  } = {},
): Promise<SettingsBed<T>> {
  const { fetchImpl, requests } = routedFetch({ ...QUIET_ROUTES, ...routes });
  vi.stubGlobal('fetch', fetchImpl);
  Element.prototype.scrollIntoView ??= () => undefined;
  const client = createTestQueryClient();
  configureQueryTestBed(client, [
    provideRouter([]),
    fakeSession().provider,
    { provide: ThemeService, useValue: theme },
    ...providers,
  ]);
  const { fixture, element } = mount(SpecHost);
  fixture.componentInstance.inputs.set(inputs);
  fixture.componentInstance.component.set(component);
  await settle(fixture);
  return {
    instance: fixture.componentInstance.outlet()!.componentInstance as T,
    element,
    requests,
    theme,
    client,
    until: (check) =>
      vi.waitFor(async () => {
        await settle(fixture);
        check();
      }),
  };
}

/** The button under `root` whose accessible name (its label, else its words) is `name`. */
export function button(name: string | RegExp, root: ParentNode = document): HTMLButtonElement {
  const nameOf = (one: Element) => (one.getAttribute('aria-label') ?? one.textContent ?? '').replace(/\s+/g, ' ').trim();
  const found = [...root.querySelectorAll('button')].find((one) =>
    typeof name === 'string' ? nameOf(one) === name : name.test(nameOf(one)),
  );
  if (!found) throw new Error(`No button named ${String(name)}`);
  return found;
}

/** Whether such a button is there. */
export function hasButton(name: string | RegExp, root: ParentNode = document): boolean {
  try {
    return Boolean(button(name, root));
  } catch {
    return false;
  }
}

/** The field a visible label names. */
export function field<E extends HTMLElement>(label: string, root: ParentNode = document): E {
  const found = [...root.querySelectorAll('label')].find((one) => one.textContent?.trim() === label);
  const control = found?.control;
  if (!control) throw new Error(`No field labelled ${label}`);
  return control as E;
}

/** Type `value` into a field. */
export function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
