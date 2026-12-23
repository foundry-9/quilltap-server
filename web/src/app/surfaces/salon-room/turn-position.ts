import type { TurnOrderStatus } from '@/lib/chat/turn-manager/client';

const POSITION_CLASS: Partial<Record<TurnOrderStatus, string>> = {
  generating: 'qt-participant-position-generating',
  next: 'qt-participant-position-next',
  queued: 'qt-participant-position-queued',
  eligible: 'qt-participant-position-eligible',
  'user-turn': 'qt-participant-position-user-turn',
  spoken: 'qt-participant-position-spoken',
};

/** The colour of a seat's number in the turn order. */
export function positionClass(status: TurnOrderStatus | undefined): string {
  return (status && POSITION_CLASS[status]) ?? '';
}
