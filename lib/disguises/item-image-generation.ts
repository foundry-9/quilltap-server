/**
 * Generate a portrait of a disguise — the generation half of the Disguises'
 * binding of the item-store kernel's pictures (`lib/disguises/item-images.ts`,
 * over `createItemImages`): synchronously, in the calling API route, through
 * the Concierge's image failover chokepoint. The subject is the disguise's
 * physical description (head-and-shoulders prompt first); log rows are
 * `DISGUISE_IMAGE`.
 *
 * @module lib/disguises/item-image-generation
 */

export {
  DisguiseImageGenerationError,
  NoDisguiseImageProfileError,
  buildDisguisePortraitPrompt,
  disguisePortraitSubject,
  generateDisguiseImage,
  type DisguiseImageGenerationResult,
} from '@/lib/disguises/item-images';
