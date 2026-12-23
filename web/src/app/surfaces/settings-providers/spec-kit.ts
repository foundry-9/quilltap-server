/** What this folder's specs share: a catalogue of invented providers and the gestures a form takes. Imported by `*.spec.ts` files only. */

import { TestBed } from '@angular/core/testing';

import type { RecordedRequest } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { field } from '../settings/spec-harness';

const needs = (requiresApiKey: boolean, baseUrlDefault?: string, acceptsApiKey?: boolean) => ({
  requiresApiKey,
  ...(acceptsApiKey === undefined ? {} : { acceptsApiKey }),
  requiresBaseUrl: !!baseUrlDefault,
  baseUrlDefault,
});
const IMAGES = ['image/jpeg', 'image/png'];

/** One provider of every sort the forms tell apart, as `GET /api/v1/providers` lists them. */
export const PROVIDERS = [
  {
    name: 'ANTHROPIC', displayName: 'Anthropic', kinds: ['chat'], configRequirements: needs(true),
    capabilities: { chat: true, toolUse: true },
    attachmentSupport: { supportsAttachments: true, supportedMimeTypes: [...IMAGES, 'application/pdf', 'text/plain'] },
  },
  {
    name: 'OPENAI', displayName: 'OpenAI', kinds: ['chat'], configRequirements: needs(true),
    capabilities: { chat: true, toolUse: true },
    attachmentSupport: { supportsAttachments: true, supportedMimeTypes: IMAGES },
  },
  { name: 'OLLAMA', displayName: 'Ollama', kinds: ['chat'], configRequirements: needs(false, 'http://localhost:11434'), capabilities: { chat: true, toolUse: true } },
  {
    name: 'OPENAI_COMPATIBLE', displayName: 'OpenAI-Compatible', kinds: ['chat'], configRequirements: needs(false, 'http://localhost:8080/v1', true),
    capabilities: { chat: true, toolUse: false },
  },
  { name: 'ACME_PAINT', displayName: 'Acme Paint', abbreviation: 'ACM', kinds: ['image'], imageModels: [{ id: 'acme-1' }], configRequirements: needs(true) },
  { name: 'EASEL', displayName: 'Easel', abbreviation: 'EAS', kinds: ['image'], imageModels: [{ id: 'easel-1' }], configRequirements: needs(false) },
  { name: 'EASEL_LOCAL', displayName: 'Easel Local', kinds: ['image'], imageModels: [{ id: 'easel-9' }], configRequirements: needs(false, 'http://localhost:7860') },
  { name: 'VECTORY', displayName: 'Vectory', kinds: ['embedding'], configRequirements: needs(true) },
  { name: 'BUILTIN', displayName: 'Built-in', kinds: ['embedding'], configRequirements: needs(false) },
];

export const KEYS = [
  { id: 'key-anthropic', label: 'Anthropic key', provider: 'ANTHROPIC', isActive: true, keyPreview: '••••fake' },
  { id: 'key-anthropic-2', label: 'Second Anthropic key', provider: 'ANTHROPIC', isActive: true, keyPreview: '••••fake' },
  { id: 'key-openai', label: 'OpenAI key', provider: 'OPENAI', isActive: true, keyPreview: '••••fake' },
  { id: 'key-openai-2', label: 'Second OpenAI key', provider: 'OPENAI', isActive: true, keyPreview: '••••fake' },
  { id: 'key-hosted', label: 'Hosted key', provider: 'OPENAI_COMPATIBLE', isActive: true, keyPreview: '••••fake' },
  { id: 'key-acme', label: 'Acme key', provider: 'ACME_PAINT', isActive: true, keyPreview: '••••fake' },
  { id: 'key-vectory', label: 'Vectory key', provider: 'VECTORY', isActive: true, keyPreview: '••••fake' },
];

/** What an open editor asks for beyond the lists. */
export const EDITOR_ROUTES = {
  'GET /api/v1/providers': { providers: PROVIDERS },
  'GET /api/v1/api-keys': { apiKeys: KEYS, count: KEYS.length },
  'POST /api/v1/models': { models: [], modelsWithInfo: [], source: 'builtin' },
  'POST /api/v1/models?action=probe': { ok: true, message: 'All is well' },
  'POST /api/v1/connection-profiles': { id: 'profile-1' },
  'POST /api/v1/image-profiles': { id: 'image-1' },
  'POST /api/v1/embedding-profiles': { id: 'embedding-1' },
};

/** The bodies sent to `address` (`"POST /api/v1/x"`), in order. */
export function sent(requests: RecordedRequest[], address: string): Record<string, unknown>[] {
  return requests.filter((one) => `${one.method} ${one.url}` === address).map((one) => one.body as Record<string, unknown>);
}

/** Choose `value` in the select a label names. */
export function choose(label: string, value: string): void {
  const select = field<HTMLSelectElement>(label);
  select.value = value;
  if (select.value !== value) throw new Error(`${label} offers no ${value}`);
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

/** The select or box a label names now, or null. */
export function maybeField<E extends HTMLElement>(label: string): E | null {
  try {
    return field<E>(label);
  } catch {
    return null;
  }
}

/** The dialog that is open, or null. */
export const dialog = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="dialog"]');

/** The page's words, spaces folded. */
export const words = (root: Element | null = document.querySelector('body')): string => (root?.textContent ?? '').replace(/\s+/g, ' ');

/** The toasts said so far. */
export const toasts = (): { type: string; message: string }[] =>
  TestBed.inject(ToastService).toasts().map(({ type, message }) => ({ type: String(type), message: String(message) }));
