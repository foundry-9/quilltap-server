import { DestroyRef, inject, signal, type Signal } from '@angular/core';

/**
 * The time in milliseconds, told again each second for as long as the caller
 * lives: a "42% complete" standing still beside an advancing recharge would be
 * a worse lie than none. Call it in an injection context.
 */
export function everySecond(): Signal<number> {
  const now = signal(Date.now());
  const timer = setInterval(() => now.set(Date.now()), 1000);
  inject(DestroyRef).onDestroy(() => clearInterval(timer));
  return now.asReadonly();
}
