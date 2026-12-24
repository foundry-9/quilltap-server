import { Directive, computed } from '@angular/core';

import { mergeConciergeSettings } from '@/lib/ui/settings/concierge-settings';

import { ChatSettingsCard } from '../shared/chat-settings-card';

/**
 * What the five Moderation cards share: the Concierge's settings with every
 * default filled in, and one way to save a change to them (`edits.concierge`).
 */
@Directive()
export abstract class ConciergeCard extends ChatSettingsCard {
  protected readonly concierge = computed(() => mergeConciergeSettings(this.row()?.conciergeSettings));
}
