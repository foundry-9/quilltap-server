import { ChangeDetectionStrategy, Component, computed, inject, output } from '@angular/core';

import { seatFaceLabel } from '@/lib/ui/salon/seat-face-label';

import { Avatar, IMAGES_HIDDEN, getAvatarSrc } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { DisguisePortrait } from '../disguises/disguise-preview';
import { RoomControls } from '../salon/room-controls';
import { SalonSession } from '../salon/salon-session';
import { positionClass } from './turn-position';
import { TurnOrder } from './turn-order';

/**
 * The drawer folded: the cast's faces in the order they are likely to speak,
 * and the button that pauses the room and sets it going again. The port of
 * `CollapsedStrip`.
 */
@Component({
  selector: 'qt-seat-strip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, DisguisePortrait, Icon],
  host: { class: 'contents' },
  template: `
    <div class="qt-chat-sidebar-collapsed">
      <button type="button" class="qt-chat-sidebar-toggle" title="Expand chat sidebar" aria-label="Expand chat sidebar" (click)="expanded.emit()">
        <qt-icon name="chevron-left" class="w-5 h-5" />
      </button>
      <button
        type="button"
        class="qt-chat-sidebar-collapsed-pause"
        [class.qt-chat-sidebar-collapsed-pause-paused]="session.isPaused()"
        [title]="session.isPaused() ? 'Resume auto-responses' : 'Pause auto-responses'"
        [attr.aria-label]="session.isPaused() ? 'Resume auto-responses' : 'Pause auto-responses'"
        (click)="controls.togglePause()"
      >
        <qt-icon [name]="session.isPaused() ? 'play' : 'pause'" class="w-5 h-5" />
      </button>
      <div class="qt-chat-sidebar-collapsed-avatars">
        @for (face of faces(); track face.id) {
          <button type="button" [class]="face.frame" [title]="face.tip" [attr.aria-label]="face.label" (click)="expanded.emit()">
            <div class="relative">
              @if (face.disguise && !face.disguise.portraitUrl) {
                <qt-disguise-portrait [url]="null" [size]="40" [name]="face.name" />
              } @else {
                <qt-avatar [name]="face.name" [src]="face.disguise?.portraitUrl ?? face.character" size="sm" />
              }
              @if (face.disguise) {
                <span class="qt-disguise-mask-dot" aria-hidden="true"><qt-icon name="mask" class="w-2 h-2" /></span>
              }
              @if (face.status === 'silent') {
                <div class="qt-participant-status-overlay qt-participant-status-overlay-silent"><qt-icon name="ban" class="w-2.5 h-2.5" /></div>
              }
              @if (face.status === 'absent') {
                <div class="qt-participant-status-overlay qt-participant-status-overlay-absent"><qt-icon name="log-out" class="w-2.5 h-2.5" /></div>
              }
            </div>
            <!-- Apart, so that the initial and the number are read as two words. -->
            &ngsp;
            @if (face.position) {
              <span class="qt-chat-sidebar-collapsed-position-badge" [class]="face.badge">{{ face.position }}</span>
            }
          </button>
        }
      </div>
    </div>
  `,
})
export class SeatStrip {
  readonly expanded = output<void>();

  protected readonly session = inject(SalonSession);
  protected readonly controls = inject(RoomControls);
  private readonly order = inject(TurnOrder);
  private readonly imagesHidden = inject(IMAGES_HIDDEN);

  protected readonly faces = computed(() => {
    const speaking = this.session.streams.responding();
    const operatorsTurn = this.session.turnSelection()?.nextSpeakerId === null && !speaking;
    return this.order.seats().map((seat) => {
      const disguise = this.session.disguises().disguiseAt(seat.id);
      const name = disguise?.name ?? (seat.character?.name || 'Unknown');
      const turn = this.order.byParticipant().get(seat.id);
      const current = this.order.currentId() === seat.id;
      const theirTurn = current || (operatorsTurn && seat.id === this.session.userParticipantId());
      const status = seat.status || 'active';
      const standing = status === 'active' ? '' : ` [${status}]`;
      const position = turn?.position ?? null;
      // A disguise with no portrait shows the mask, and an avatar with no picture the initial.
      const pictured = disguise ? !disguise.portraitUrl || !this.imagesHidden() : !this.imagesHidden() && !!getAvatarSrc(seat.character);

      const frame = ['qt-chat-sidebar-collapsed-avatar'];
      if (turn?.status === 'inactive') frame.push('qt-chat-sidebar-collapsed-avatar-inactive');
      else if (theirTurn) frame.push('qt-chat-sidebar-collapsed-avatar-active');
      if (current && speaking) frame.push('qt-chat-sidebar-collapsed-avatar-streaming');
      return {
        id: seat.id,
        name,
        disguise,
        character: seat.character,
        status,
        position,
        badge: positionClass(turn?.status),
        frame: frame.join(' '),
        tip: `${name}${standing}${theirTurn ? ' (current turn)' : ''}${position ? ` (#${position})` : ''}`,
        label: seatFaceLabel({ name, standing, position, pictured }),
      };
    });
  });
}
