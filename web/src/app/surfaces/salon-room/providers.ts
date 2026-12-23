import { inject } from '@angular/core';

import { RoomDrawer } from './room-drawer';
import { RoomSeats } from './room-seats';
import { RoomTurns } from './room-turns';
import { TurnOrder } from './turn-order';
import { VoiceRehearsal } from './voice-rehearsal';

/** The services of a chat's company and its turns. The Salon's view lists them beside the session's own. */
export const SALON_ROOM_PROVIDERS = [RoomDrawer, RoomSeats, RoomTurns, TurnOrder, VoiceRehearsal];

/**
 * Makes the two the session calls on, before anything is drawn: Skip, and the
 * review of a line spoken as a seat taken over. Called once by the view, in an
 * injection context.
 */
export function connectSalonRoom(): void {
  inject(RoomTurns);
  inject(VoiceRehearsal);
}
