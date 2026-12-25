/** What this folder's specs share: invented providers, a seeded wizard, and the gestures a form takes. Imported by `*.spec.ts` files only. */

import type { Provider, Type } from '@angular/core';
import { expect, vi } from 'vitest';

import type { ProviderInfo } from '@/lib/ui/first-run/types';
import type { WizardState } from '@/lib/ui/first-run/wizard-state';

import { byText, mount, settle } from '../../testing/dom';
import {
  configureQueryTestBed,
  createTestQueryClient,
  routedFetch,
  type RouteAnswer,
} from '../../testing/query-harness';
import { ProviderWizardState } from './provider-wizard-state';

type Can = Partial<ProviderInfo['capabilities']>;

const provider = (
  id: string,
  displayName: string,
  can: Can,
  needs: Partial<ProviderInfo['configRequirements']> = {},
): ProviderInfo & { type: string; name: string } => ({
  id,
  name: id,
  type: 'llm',
  displayName,
  description: `${displayName} at your service`,
  abbreviation: id.slice(0, 3),
  capabilities: { chat: false, embeddings: false, imageGeneration: false, webSearch: false, ...can },
  configRequirements: { requiresApiKey: true, requiresBaseUrl: false, ...needs },
});

/** Chats, files and searches; takes a key. */
export const WIDGETWORKS = provider(
  'WIDGETWORKS',
  'Widgetworks',
  { chat: true, embeddings: true, webSearch: true },
  { apiKeyLabel: 'Widgetworks key' },
);
/** Chats; takes an address and no key. */
export const GADGETRY = provider(
  'GADGETRY',
  'Gadgetry Local',
  { chat: true },
  { requiresApiKey: false, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:11434', baseUrlPlaceholder: 'http://host:port' },
);
/** Paints and does nothing else. */
export const PICTORIAL = provider('PICTORIAL', 'Pictorial', { imageGeneration: true });

export const PROVIDERS = [WIDGETWORKS, GADGETRY, PICTORIAL];

/** An instance with nothing set up. */
export const EMPTY_CONFIG: Record<string, RouteAnswer> = {
  'GET /api/v1/providers': { providers: PROVIDERS },
  'GET /api/v1/api-keys': { apiKeys: [] },
  'GET /api/v1/connection-profiles': { profiles: [] },
  'GET /api/v1/embedding-profiles': { profiles: [] },
  'GET /api/v1/image-profiles': { profiles: [] },
  'GET /api/v1/settings/chat': {},
  'PUT /api/v1/settings/chat': {},
};

/** Mount `component` over `routes`, with the wizard's state seeded for a step drawn alone. */
export function mountWizard<T>(
  component: Type<T>,
  {
    routes = {},
    state,
    providers = [],
  }: {
    routes?: Record<string, RouteAnswer>;
    state?: Partial<WizardState>;
    providers?: Provider[];
  } = {},
) {
  const { fetchImpl, requests } = routedFetch(routes);
  vi.stubGlobal('fetch', fetchImpl);
  const wizard = new ProviderWizardState();
  wizard.dispatch({ type: 'LOAD_EXISTING_CONFIG', state: { availableProviders: PROVIDERS, ...state } });
  const client = createTestQueryClient();
  configureQueryTestBed(client, [
    ...providers,
    ...(state ? [{ provide: ProviderWizardState, useValue: wizard }] : []),
  ]);
  const mounted = mount(component);
  const { fixture, element } = mounted;
  return {
    ...mounted,
    client,
    requests,
    wizard,
    /** The bodies sent to `"POST /api/v1/x"`, in order. */
    sent: (address: string) => requests.filter((r) => `${r.method} ${r.url}` === address).map((r) => r.body),
    /** Render until `check` stops throwing. */
    until: (check: () => void) =>
      vi.waitFor(() => {
        fixture.detectChanges();
        check();
      }),
    /** Render until the page says `text`. */
    says: (text: string) =>
      vi.waitFor(() => {
        fixture.detectChanges();
        expect(words(element)).toContain(text);
      }),
    /** Press the button whose name begins with `name`. */
    press: async (name: string) => {
      button(element, name).click();
      await settle(fixture);
    },
    /** Type `value` in the box a label names. */
    type: async (label: string, value: string) => {
      const box = field<HTMLInputElement>(element, label);
      box.value = value;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await settle(fixture);
    },
    /** Choose `value` in the select a label names. */
    choose: async (label: string, value: string) => {
      const select = field<HTMLSelectElement>(element, label);
      select.value = value;
      if (select.value !== value) throw new Error(`${label} offers no ${value}`);
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await settle(fixture);
    },
  };
}

/** The page's words, spaces folded. */
export const words = (root: Element): string => (root.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The button whose words begin with `name`. */
export function button(root: Element, name: string): HTMLButtonElement {
  const found = maybeButton(root, name);
  if (!found) throw new Error(`No button “${name}”`);
  return found;
}

export function maybeButton(root: Element, name: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((one) => {
    const bare = one.cloneNode(true) as Element;
    bare.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
    return words(bare).startsWith(name);
  });
}

/** The box or select a label (or an aria-label) names. */
export function field<E extends HTMLElement>(root: Element, label: string): E {
  const named = root.querySelector<E>(`[aria-label="${label}"]`);
  if (named) return named;
  const id = byText(label, root).getAttribute('for');
  const found = id ? root.querySelector<E>(`#${id}`) : null;
  if (!found) throw new Error(`“${label}” names no field`);
  return found;
}
