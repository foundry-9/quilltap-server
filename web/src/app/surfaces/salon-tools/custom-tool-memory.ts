import { signal } from '@angular/core';

import type { ParameterFormValues } from '@/lib/ui/custom-tools/params-form';

import type { SalonSession } from '../salon/salon-session';

/** What Pascal's table keeps between openings: the tool last chosen, what was set on each, and which are rolled privately. */
export class CustomToolMemory {
  readonly chosen = signal<string | null>(null);
  readonly values = signal<Readonly<Record<string, ParameterFormValues>>>({});
  readonly privately = signal<Readonly<Record<string, boolean>>>({});
  readonly search = signal('');
}

const memories = new WeakMap<SalonSession, CustomToolMemory>();

/** The memory of one open chat. It goes with the chat's tab, as React's does. */
export function customToolMemory(session: SalonSession): CustomToolMemory {
  let memory = memories.get(session);
  if (!memory) memories.set(session, (memory = new CustomToolMemory()));
  return memory;
}
