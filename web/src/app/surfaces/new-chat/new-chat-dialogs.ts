import { NgComponentOutlet } from '@angular/common';
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  EnvironmentInjector,
  Injectable,
  computed,
  createComponent,
  inject,
  input,
  signal,
  type ComponentRef,
  type Type,
} from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { DialogOrigin } from '@/lib/ui/dialog-routing';

import { DialogOriginScope, injectCaptureDialogOrigin, windowContainer } from '../../ui/dialog-layer';
import { ToastService } from '../../ui/toast.service';
import type { NewChatDoor } from '../../workspace/doors';
import { injectWorkspaceTabId } from '../../workspace/workspace-tab';
import { NewChatRequest, toFormOptions, type NewChatDialogOptions } from './new-chat-request';

/**
 * Opens the New Chat dialog over the workspace: the port of `NewChatProvider`
 * (`components/providers/new-chat-provider.tsx`), and the shell's
 * `NewChatDoor` (provided in `app.config.ts`). `open` is the only way the
 * dialog appears: a `/salon/new` link, the rail, the address and the views
 * that start a chat all come here. Closing it unmounts it, so the operator
 * stays wherever they opened it.
 *
 * The dialog covers the workspace pane that asked for it (#645). Called from
 * inside a tab, through {@link injectNewChatDialog}, it follows that tab;
 * called from outside one it takes the pane of the element holding focus, else
 * the focused pane, read at the moment it opens.
 *
 * Asked again while it is open, it keeps its form and takes the new request's
 * project and pane, as React's does.
 *
 * The dialog itself is its own chunk, fetched the first time it is asked for.
 */
@Injectable({ providedIn: 'root' })
export class NewChatDialogs extends NewChatRequest implements NewChatDoor {
  private readonly appRef = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);
  private readonly toasts = inject(ToastService);
  private readonly captureOrigin = injectCaptureDialogOrigin();

  private readonly asked = signal<{ options: NewChatDialogOptions; origin: DialogOrigin | null } | null>(null);
  private mounted: { ref: ComponentRef<NewChatDialogHost>; element: HTMLElement } | null = null;

  readonly options = computed(() => toFormOptions(this.asked()?.options ?? {}));
  readonly characterName = computed(() => this.asked()?.options.characterName ?? '');
  /** Where the dialog was asked from. */
  readonly origin = computed(() => this.asked()?.origin ?? null);

  open(options: NewChatDialogOptions = {}): void {
    this.openFrom(options, null);
  }

  /** Open for the workspace tab that asked (null: read where focus is). */
  openFrom(options: NewChatDialogOptions, tabId: string | null): void {
    this.asked.set({ options, origin: this.captureOrigin(tabId) });
    if (this.mounted) return;
    import('./new-chat-modal').then(
      ({ NewChatModal }) => this.mount(NewChatModal),
      (error: unknown) => {
        this.asked.set(null);
        console.error('[NewChatDialogs] The dialog failed to load', { error: getErrorMessage(error) });
        this.toasts.error(getErrorMessage(error));
      },
    );
  }

  close(): void {
    const mounted = this.mounted;
    this.mounted = null;
    if (mounted) {
      this.appRef.detachView(mounted.ref.hostView);
      mounted.ref.destroy();
      mounted.element.remove();
    }
    this.asked.set(null);
  }

  private mount(dialog: Type<unknown>): void {
    if (this.mounted || !this.asked()) return;
    const element = document.createElement('div');
    windowContainer()?.appendChild(element);
    const ref = createComponent(NewChatDialogHost, { environmentInjector: this.environment, hostElement: element });
    ref.setInput('dialog', dialog);
    this.mounted = { ref, element };
    this.appRef.attachView(ref.hostView);
    ref.changeDetectorRef.detectChanges();
  }
}

/** Holds the open dialog, and says which pane it belongs to. */
@Component({
  selector: 'qt-new-chat-dialog-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DialogOriginScope, NgComponentOutlet],
  providers: [{ provide: NewChatRequest, useExisting: NewChatDialogs }],
  template: `
    <div class="contents" [qtDialogOrigin]="origin()">
      <ng-container [ngComponentOutlet]="dialog()" />
    </div>
  `,
})
class NewChatDialogHost {
  readonly dialog = input<Type<unknown> | null>(null);
  protected readonly origin = inject(NewChatDialogs).origin;
}

/**
 * The dialog's opener for a view inside a workspace tab: the dialog follows
 * that tab. The port of `useNewChatModalOptional`. Call it in an injection
 * context.
 */
export function injectNewChatDialog(): (options?: NewChatDialogOptions) => void {
  const dialogs = inject(NewChatDialogs);
  const tabId = injectWorkspaceTabId();
  return (options = {}) => dialogs.openFrom(options, tabId);
}
