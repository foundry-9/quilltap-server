import { ApplicationRef, EnvironmentInjector, Injectable, Injector, afterNextRender, createComponent, effect, inject, type Type } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';

import { windowContainer } from '../../ui/dialog-layer';
import { ToastService } from '../../ui/toast.service';
import type { BrahmaConsoleDoor } from '../../workspace/doors';
import { BrahmaConsoleLauncher } from './brahma-console-launcher';
import { ConsoleEngines } from './console-engines';
import { FloatingConsoleState } from './floating-console-state';

/**
 * The floating Console and its button, on the window: what `AppLayout` mounts
 * beside the workspace (`components/layout/app-layout.tsx`). It is the shell's
 * `BrahmaConsoleDoor` (`app.config.ts`), made when the shell first asks for
 * the door, so the button comes with the workspace and never stands on the
 * unlock or set-up pages. The dialog's code is fetched the first time it opens.
 */
@Injectable({ providedIn: 'root' })
export class FloatingConsole implements BrahmaConsoleDoor {
  private readonly appRef = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);
  private readonly toasts = inject(ToastService);
  private readonly state = inject(FloatingConsoleState);

  readonly isEligible = inject(ConsoleEngines).isEligible;

  private dialog: 'none' | 'loading' | 'drawn' = 'none';

  constructor() {
    afterNextRender(() => this.draw(BrahmaConsoleLauncher), { injector: inject(Injector) });
    effect(() => {
      if (this.state.isOpen() && this.dialog === 'none') void this.fetchDialog();
    });
  }

  private async fetchDialog(): Promise<void> {
    this.dialog = 'loading';
    try {
      this.draw((await import('./floating-console-dialog')).FloatingConsoleDialog);
      this.dialog = 'drawn';
    } catch (error) {
      this.dialog = 'none';
      this.state.isOpen.set(false);
      console.error('[BrahmaConsole] The floating Console failed to load', { error: getErrorMessage(error) });
      this.toasts.error(getErrorMessage(error));
    }
  }

  /** On the window's body for the life of the page: nothing takes either away. */
  private draw(component: Type<unknown>): void {
    const element = document.createElement('div');
    windowContainer()?.appendChild(element);
    this.appRef.attachView(createComponent(component, { environmentInjector: this.environment, hostElement: element }).hostView);
  }
}
