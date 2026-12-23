import { ApplicationRef, EnvironmentInjector, Injectable, createComponent, inject, type ComponentRef, type Type } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';

import { windowContainer } from '../../ui/dialog-layer';
import { HelpTopics } from '../../ui/help-topic-button';
import { ToastService } from '../../ui/toast.service';
import type { HelpChatDoor } from '../../workspace/doors';
import { HelpState } from './help-state';

/**
 * Opens Help, from anywhere in the app: the port of `HelpChatProvider`'s two
 * openers (`components/providers/help-chat-provider.tsx`). It is both of the
 * app's doors to Help, provided in `app.config.ts`: `HelpChatDoor` for the
 * rail, and `HelpTopics` for every help button. {@link openHelpTopic} is the
 * one way to open Help at a page.
 *
 * The dialog's code is fetched the first time Help is asked for.
 */
@Injectable({ providedIn: 'root' })
export class HelpChat extends HelpTopics implements HelpChatDoor {
  private readonly appRef = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);
  private readonly toasts = inject(ToastService);
  private readonly state = inject(HelpState);

  readonly isEligible = this.state.isEligible;
  readonly eligibilityLoading = this.state.eligibilityLoading;

  private mounted: ComponentRef<unknown> | null = null;
  private loading = false;

  openHelpChat(): void {
    this.state.openHelpChat();
    this.draw();
  }

  openHelpTopic(slug: string): void {
    this.state.openHelpTopic(slug);
    this.draw();
  }

  reportWorkspacePageUrl(href: string | null): void {
    this.state.reportWorkspacePageUrl(href);
  }

  private draw(): void {
    if (this.mounted || this.loading) return;
    this.loading = true;
    import('./help-dialog')
      .then(
        ({ HelpDialog }) => this.mount(HelpDialog),
        (error: unknown) => {
          this.state.close();
          console.error('[HelpChat] The dialog failed to load', { error: getErrorMessage(error) });
          this.toasts.error(getErrorMessage(error));
        },
      )
      .finally(() => {
        this.loading = false;
      });
  }

  /** Drawn once and kept, so a reply still arriving when Help closes is not cut off. */
  private mount(dialog: Type<unknown>): void {
    const element = document.createElement('div');
    windowContainer()?.appendChild(element);
    this.mounted = createComponent(dialog, { environmentInjector: this.environment, hostElement: element });
    this.appRef.attachView(this.mounted.hostView);
    this.mounted.onDestroy(() => {
      this.mounted = null;
      element.remove();
    });
  }
}
