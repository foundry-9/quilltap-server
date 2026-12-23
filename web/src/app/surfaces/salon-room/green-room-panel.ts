import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, inject, input, viewChild } from '@angular/core';

import type { GreenRoomState } from '@/lib/ui/salon/green-room';

import { SalonSession } from '../salon/salon-session';
import { OutfitSlotsPreview } from '../wardrobe/outfit-slots-preview';

let nextId = 0;

const LOG_COLOR = { info: 'qt-text-secondary', warn: 'qt-text-warning', error: 'qt-text-danger' } as const;

/**
 * The Green Room: a chat's opening, or a character's arrival, told as it
 * happens. The port of `GreenRoomPanel`.
 *
 * It is pinned above the transcript while it runs, and folds to a line when the
 * curtain is up. Closed, it is docked: a card at the head of its part of the
 * conversation, which keeps the record of who wears and carries what. It is
 * never kept, and no model reads it.
 */
@Component({
  selector: 'qt-green-room-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutfitSlotsPreview],
  host: { class: 'contents' },
  template: `
    <section class="qt-card qt-green-room" [class.qt-green-room-docked]="room().docked" [attr.aria-label]="room().title">
      <div class="qt-green-room-header">
        @if (room().running) {
          <div class="qt-green-room-headline" role="status" aria-live="polite">
            @if (room().docked && hasRecord()) {
              <button
                type="button"
                class="qt-green-room-toggle"
                [attr.aria-expanded]="open()"
                [attr.aria-controls]="bodyId"
                [attr.aria-label]="open() ? 'Hide the Green Room record' : 'Show the Green Room record'"
                (click)="session.toggleGreenRoom(room().id)"
              >
                <span aria-hidden="true">{{ open() ? '▾' : '▸' }}</span>
              </button>
            }
            <span class="qt-green-room-pulse" aria-hidden="true"></span>
            <span class="qt-green-room-title">{{ room().title }}</span>
            <span class="qt-green-room-status">{{ room().status || 'Setting the stage…' }}</span>
          </div>
        } @else {
          <button
            type="button"
            class="qt-green-room-disclosure"
            [attr.aria-expanded]="open()"
            [attr.aria-controls]="bodyId"
            [disabled]="!hasRecord()"
            (click)="session.toggleGreenRoom(room().id)"
          >
            <span aria-hidden="true">{{ hasRecord() ? (open() ? '▾' : '▸') : '•' }}</span>
            <span class="qt-green-room-title">{{ room().title }}</span>
            <span>— the curtain is up.</span>
          </button>
        }
        @if (!room().docked) {
          <button
            type="button"
            class="qt-green-room-close"
            aria-label="Close the Green Room; its record stays in the conversation"
            title="Close — the record stays in the conversation"
            (click)="session.dockGreenRoom(room().id)"
          >
            <span aria-hidden="true">×</span>
          </button>
        }
      </div>

      @if (open() && hasRecord()) {
        <div [id]="bodyId" class="qt-green-room-body">
          @for (panel of room().wardrobe; track panel.characterId) {
            <div class="qt-green-room-character">
              <div class="qt-green-room-character-line">
                @if (!panel.slots) {
                  <span class="qt-green-room-spinner" aria-hidden="true"></span>
                }
                <span class="qt-green-room-character-name">{{ panel.characterName }}</span>
                <span class="qt-green-room-character-note">{{ panel.slots ? 'is wearing' : 'consulting the wardrobe…' }}</span>
              </div>
              @if (panel.slots; as slots) {
                <qt-outfit-slots-preview [slots]="slots" />
              }
            </div>
          }

          @if (room().packed.length > 0) {
            <ul class="qt-green-room-packed">
              @for (one of room().packed; track one.characterId) {
                <li>
                  <span class="qt-green-room-character-name">{{ one.characterName }}</span>
                  {{ one.items.length > 0 ? 'carries ' + one.items.join(', ') : 'carries nothing at all' }}
                </li>
              }
            </ul>
          }

          @if (room().logs.length > 0) {
            <div class="qt-green-room-activity">
              <div class="qt-green-room-activity-label">Activity</div>
              <div #log class="qt-green-room-log">
                <ul class="qt-green-room-log-list">
                  @for (entry of room().logs; track $index) {
                    <li [class]="logColor[entry.level]">
                      <span class="qt-green-room-log-time">{{ timeOf(entry.ts) }}</span>
                      {{ entry.message }}
                    </li>
                  }
                </ul>
              </div>
            </div>
          }
        </div>
      }
    </section>
  `,
})
export class GreenRoomPanel {
  readonly room = input.required<GreenRoomState>();

  protected readonly session = inject(SalonSession);
  protected readonly bodyId = `qt-green-room-${++nextId}`;
  protected readonly logColor = LOG_COLOR;
  private readonly log = viewChild<ElementRef<HTMLElement>>('log');

  protected readonly hasRecord = computed(() => {
    const { wardrobe, packed, logs } = this.room();
    return wardrobe.length > 0 || packed.length > 0 || logs.length > 0;
  });
  /** A pinned room at work shows it; a docked one only when asked. */
  protected readonly open = computed(() => this.room().expanded || (this.room().running && !this.room().docked));

  constructor() {
    // The newest entry is in view.
    afterRenderEffect(() => {
      const box = this.log()?.nativeElement;
      if (box && this.room().logs.length > 0) box.scrollTop = box.scrollHeight;
    });
  }

  protected timeOf(timestamp: GreenRoomState['logs'][number]['ts']): string {
    return new Date(timestamp).toLocaleTimeString();
  }
}
