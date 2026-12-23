import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { MEMORY_CAP_BOUNDS } from '@/lib/memory/settings-defaults';
import { type MemoryMaintenanceSettings } from '@/lib/schemas/settings.types';

import { CONTROLLED } from '../shared/controlled';
import { type MemorySettingsDocument } from './memory-settings-document';

/** A character's memories, counted. */
export interface CharacterCount {
  id: string;
  name: string;
  /** Extracted notes in active service: what the cap is measured against (bug 210). */
  demotable: number;
  /** Hand-written notes and digests, which are never demoted nor counted. */
  protected: number;
}

/**
 * The cap on extracted notes, and a character's own where it has one. The port of
 * `CapSettings` (`components/tools/memory-maintenance-card.tsx`).
 */
@Component({
  selector: 'qt-memory-cap-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED],
  host: { class: 'block' },
  template: `
    <div class="space-y-3">
      <div class="flex flex-wrap items-center gap-3">
        <label class="qt-text-small qt-text-muted" for="perCharacterCap">Per-character cap</label>
        <input
          id="perCharacterCap"
          type="number"
          step="100"
          class="qt-input w-32"
          [min]="bounds.min"
          [max]="bounds.max"
          [disabled]="maintenance().saving()"
          [qtValue]="cap() ?? settings().perCharacterCap"
          (qtValueChange)="cap.set($event)"
          (qtCommit)="commitCap()"
        />
        <span class="qt-text-small qt-text-muted">extracted notes per character</span>
      </div>

      @if (characters().length > 0) {
        <div>
          <button
            type="button"
            class="qt-text-small qt-text-muted underline-offset-2 hover:underline"
            (click)="open.set(!open())"
          >
            {{ open() ? '▾' : '▸' }} Per-character overrides ({{ overrideCount() }} active)
          </button>

          @if (open()) {
            <div class="mt-3 space-y-2">
              <p class="qt-text-small qt-text-muted">
                Set a different cap for individual characters. Leave blank to fall back to the global cap ({{
                  settings().perCharacterCap.toLocaleString()
                }}).
              </p>
              <div class="space-y-1">
                @for (character of characters(); track character.id) {
                  @let override = settings().perCharacterCapOverrides[character.id];
                  <div class="flex items-center gap-3">
                    <div class="flex-1 qt-body">
                      <span>{{ character.name }}</span>
                      <span
                        class="qt-text-small"
                        [class]="
                          character.demotable > (override ?? settings().perCharacterCap) ? 'qt-text-destructive' : 'qt-text-muted'
                        "
                        >&ngsp;({{ character.demotable.toLocaleString() }} counted{{ exemptOf(character) }})</span
                      >
                    </div>
                    <input
                      type="number"
                      step="100"
                      class="qt-input w-28"
                      [attr.aria-label]="'Cap override for ' + character.name"
                      [placeholder]="settings().perCharacterCap"
                      [min]="bounds.min"
                      [max]="bounds.max"
                      [disabled]="maintenance().saving()"
                      [qtValue]="overrides()[character.id] ?? override ?? ''"
                      (qtValueChange)="typeOverride(character.id, $event)"
                      (qtCommit)="commitOverride(character.id)"
                    />
                  </div>
                }
              </div>
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class MemoryCapSettings {
  readonly maintenance = input.required<MemorySettingsDocument<MemoryMaintenanceSettings>>();
  readonly characters = input.required<readonly CharacterCount[]>();

  protected readonly bounds = MEMORY_CAP_BOUNDS;
  protected readonly settings = computed(() => this.maintenance().config());
  protected readonly overrideCount = computed(() => Object.keys(this.settings().perCharacterCapOverrides).length);
  protected readonly open = signal(false);
  /** The cap under way, apart from the one in force, which the blur compares it with. */
  protected readonly cap = signal<string | null>(null);
  /** Each character's override under way. A refused one stays as typed. */
  protected readonly overrides = signal<Readonly<Record<string, string>>>({});

  protected exemptOf(character: CharacterCount): string {
    return character.protected > 0 ? ` · ${character.protected.toLocaleString()} exempt` : '';
  }

  protected commitCap(): void {
    const typed = this.cap()?.trim();
    if (typed === undefined) return;
    this.cap.set(null);
    const perCharacterCap = Math.floor(Number(typed));
    if (typed === '' || !this.isInBounds(perCharacterCap)) {
      this.maintenance().error.set(`The per-character cap must be ${this.range()}`);
    } else if (perCharacterCap !== this.settings().perCharacterCap) {
      void this.maintenance().save({ perCharacterCap });
    }
  }

  protected typeOverride(id: string, value: string): void {
    this.overrides.update((overrides) => ({ ...overrides, [id]: value }));
  }

  protected commitOverride(id: string): void {
    const stored = this.settings().perCharacterCapOverrides;
    const typed = (this.overrides()[id] ?? String(stored[id] ?? '')).trim();
    const next = { ...stored };
    if (typed === '') {
      // A blank takes the override away.
      if (!(id in next)) return;
      delete next[id];
    } else {
      const cap = Math.floor(Number(typed));
      if (!this.isInBounds(cap)) {
        this.maintenance().error.set(`Override for character ${id.slice(0, 8)} must be ${this.range()}`);
        return;
      }
      if (next[id] === cap) return;
      next[id] = cap;
    }
    this.overrides.update(({ [id]: _committed, ...rest }) => rest);
    void this.maintenance().save({ perCharacterCapOverrides: next });
  }

  private isInBounds(cap: number): boolean {
    return Number.isFinite(cap) && cap >= MEMORY_CAP_BOUNDS.min && cap <= MEMORY_CAP_BOUNDS.max;
  }

  private range(): string {
    return `between ${MEMORY_CAP_BOUNDS.min.toLocaleString()} and ${MEMORY_CAP_BOUNDS.max.toLocaleString()}`;
  }
}
