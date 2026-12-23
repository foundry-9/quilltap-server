/**
 * The chat's housekeeping the drawer offers and lane L7 ports
 * (`useSummaryActions`, `useMemoryActions`): each asks first, does it, and
 * says how it went. No provider until that lane adds one to the Salon's view;
 * the drawer then says the thing is not ported.
 */
export abstract class RoomHousekeeping {
  /** Discard the running summary and rebuild it from the start. */
  abstract rebuildSummary(): void;
  /** Delete the memories taken from this chat. */
  abstract deleteMemories(): void;
}
