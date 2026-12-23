import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal } from '@angular/core';

import { Icon, type IconName } from './icon';

/** A connection profile, as the picker shows it. */
export interface ConsoleModelChoice {
  id: string;
  name: string;
  provider: string;
  modelName: string;
}

/**
 * A small dropdown for a console's connection profile (its model), in the
 * console's header, so the operator can switch engines without leaving the
 * conversation. The port of `ModelPicker`
 * (`components/brahma-console/ModelPicker.tsx`).
 */
@Component({
  selector: 'qt-console-model-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block relative' },
  template: `
    <button
      type="button"
      class="flex items-center gap-1 px-2 py-1 rounded text-xs qt-hover-accent qt-text-secondary transition-colors max-w-[180px]"
      aria-haspopup="listbox"
      [disabled]="disabled() || profiles().length === 0"
      [attr.title]="title()"
      [attr.aria-expanded]="open()"
      (click)="open.set(!open())"
    >
      <qt-icon [name]="icon()" class="w-3.5 h-3.5 flex-shrink-0" />
      <span class="truncate">{{ label() }}</span>
      <qt-icon name="chevron-down" class="w-3 h-3 flex-shrink-0" />
    </button>
    @if (open() && profiles().length > 0) {
      <div class="absolute right-0 mt-1 z-50 min-w-[220px] max-h-[280px] overflow-y-auto rounded qt-bg-popover qt-border-default border qt-shadow-lg py-1" role="listbox">
        @for (profile of profiles(); track profile.id) {
          <button
            type="button"
            role="option"
            class="flex items-start gap-2 w-full px-3 py-1.5 text-left text-xs qt-hover-accent transition-colors"
            [attr.aria-selected]="profile.id === activeId()"
            (click)="choose(profile.id)"
          >
            <qt-icon name="check" class="w-3.5 h-3.5 mt-0.5 flex-shrink-0" [class.opacity-0]="profile.id !== activeId()" />
            <span class="flex flex-col min-w-0">
              <span class="truncate font-medium">{{ profile.name }}</span>
              <span class="truncate qt-text-secondary">{{ profile.provider }} · {{ profile.modelName }}</span>
            </span>
          </button>
        }
      </div>
    }
  `,
})
export class ConsoleModelPicker {
  readonly profiles = input.required<readonly ConsoleModelChoice[]>();
  readonly activeId = input.required<string | null>();
  readonly disabled = input(false);
  /** The mark beside the model's name (default: the Brahma Console's). */
  readonly icon = input<IconName>('brahma-console');

  /** A model was chosen; the value is its profile's id. */
  readonly selected = output<string>();

  protected readonly open = signal(false);
  private readonly active = computed(() => this.profiles().find((profile) => profile.id === this.activeId()) ?? null);
  protected readonly label = computed(() => this.active()?.name ?? 'Choose a model');
  protected readonly title = computed(() => {
    const active = this.active();
    return active ? `${active.name} (${active.provider} · ${active.modelName})` : this.label();
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // Not `clickOutside`: that leaves a press inside the floating Console alone, and this menu also opens there.
    effect((onCleanup) => {
      if (!this.open()) return;
      const pressed = (event: MouseEvent) => {
        if (!host.contains(event.target as Node)) this.open.set(false);
      };
      const escaped = (event: KeyboardEvent) => {
        if (event.key === 'Escape') this.open.set(false);
      };
      document.addEventListener('mousedown', pressed);
      document.addEventListener('keydown', escaped);
      onCleanup(() => {
        document.removeEventListener('mousedown', pressed);
        document.removeEventListener('keydown', escaped);
      });
    });
  }

  protected choose(id: string): void {
    this.selected.emit(id);
    this.open.set(false);
  }
}
