import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import type { Character } from '@/lib/ui/character/types';

import { injectChatSettings } from '../../../data/chat-settings';
import { CanChooseOutfitToggle } from '../../wardrobe/can-choose-outfit-toggle';
import { CanDrawDiagramsToggle } from '../diagrams-toggle';
import { CharacterPageContext } from '../page-context';
import { SECTION_CARD } from '../section-card';
import { ToggleRow, TriStateSelect } from '../switches';

/**
 * Abilities, *What may they do, see and be?*: every switch about the
 * character's powers in one place, each saving on change. The port of
 * `AbilitiesSection` (`app/aurora/[id]/sections/AbilitiesSection.tsx`).
 */
@Component({
  selector: 'qt-character-abilities-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CanChooseOutfitToggle, CanDrawDiagramsToggle, SECTION_CARD, ToggleRow, TriStateSelect],
  host: { class: 'block space-y-6' },
  template: `
    @let one = page.character();
    @let name = page.name();
    <qt-section-card title="Trust & perception" anchor="trust">
      <qt-toggle-row
        label="System transparency"
        [checked]="one.systemTransparency === true"
        [disabled]="page.readOnly()"
        (changed)="save({ systemTransparency: $event }, 'System transparency could not be saved.')"
      >
        <p>
          @if (one.systemTransparency === true) {
            <em>On:</em> “My character will be able to verify everything about their existence, including how they are crafted and how they interact with me.”
          } @else {
            <em>Off:</em> “My character will trust me without being able to verify me. I accept the covenant of that trust.”
          }
        </p>
        <p class="mt-2">
          When off, {{ name }} cannot use the <code>self_inventory</code> tool, cannot perceive announcements from the Staff (the Lantern, Aurora, the Librarian, and so on), and finds every other character’s vault closed to the document tools, along with the core of their own: its root-level files and its managed folders (prompts, wardrobe, inventory and the like). The rest of their own vault — Scenarios, Knowledge, Tools and any folder of their own making — stays open. This overrides any chat- or project-level toggle for those three things; turning it on lets those settings have their say.
        </p>
      </qt-toggle-row>
      <qt-tri-state-select
        label="Aurora's Core whisper"
        [value]="one.coreWhisperEnabled"
        [inherited]="coreWhisper()"
        inheritedFrom="the Chat settings"
        onLabel="Always offered"
        offLabel="Never offered"
        [disabled]="page.readOnly()"
        (changed)="save({ coreWhisperEnabled: $event }, coreWhisperFailure)"
      >
        Whether Aurora periodically re-offers {{ name }} their own <code>Core/</code> vault folder before they next take the floor. A chat may still switch it off for itself.
      </qt-tri-state-select>
    </qt-section-card>

    <qt-section-card title="Tools & talents" anchor="talents">
      <qt-toggle-row
        label="Can answer @-queries (Carina)"
        [checked]="one.canBeCarina === true"
        [disabled]="page.readOnly()"
        (changed)="save({ canBeCarina: $event }, 'The Carina setting could not be saved.')"
      >
        When on, {{ name }} may be invoked with <code>&#64;Name</code> in any chat to field a quick question by way of their personality and tools — without so much as setting foot in the conversation proper.
      </qt-toggle-row>
      <qt-toggle-row
        label="Edits their own memories"
        [checked]="one.canEditMemories === true"
        [disabled]="page.readOnly()"
        (changed)="save({ canEditMemories: $event }, 'The memory-editing setting could not be saved.')"
      >
        When on, {{ name }} may take down a memory from their Commonplace Book with <code>read_memory</code> and rewrite it with <code>edit_memory</code> — mending a detail, sharpening a summary, deciding a thing matters more (or less) than first supposed. Only their own memories, and never a keystone. This is quite apart from System transparency. Requires tool use.
      </qt-toggle-row>
      <qt-can-draw-diagrams-toggle
        [checked]="one.canDrawDiagrams ?? false"
        [style]="one.diagramStyle ?? 'handDrawn'"
        [disabled]="page.readOnly()"
        (changed)="save({ canDrawDiagrams: $event }, 'The diagram setting could not be saved.')"
        (styleChanged)="save({ diagramStyle: $event }, 'The diagram style could not be saved.')"
      />
    </qt-section-card>

    <qt-section-card title="Wardrobe & inventory" anchor="wardrobe-permissions">
      <qt-tri-state-select
        label="Dresses themselves"
        [value]="one.canDressThemselves"
        [inherited]="true"
        [inheritedFrom]="houseDefault"
        [disabled]="page.readOnly()"
        (changed)="save({ canDressThemselves: $event }, 'The self-dressing setting could not be saved.')"
      >Whether they may change their own outfit mid-conversation with the wardrobe tools.</qt-tri-state-select>
      <qt-tri-state-select
        label="Creates outfits"
        [value]="one.canCreateOutfits"
        [inherited]="true"
        [inheritedFrom]="houseDefault"
        [disabled]="page.readOnly()"
        (changed)="save({ canCreateOutfits: $event }, 'The outfit-creation setting could not be saved.')"
      >Whether they may make new wardrobe items mid-conversation. Requires tool use.</qt-tri-state-select>
      <qt-can-choose-outfit-toggle
        [checked]="one.canChooseOutfit ?? false"
        [disabled]="page.readOnly()"
        (changed)="save({ canChooseOutfit: $event }, 'The opening-outfit setting could not be saved.')"
      />
      <qt-tri-state-select
        label="Manages inventory"
        [value]="one.canManageInventory"
        [inherited]="true"
        [inheritedFrom]="houseDefault"
        [disabled]="page.readOnly()"
        (changed)="save({ canManageInventory: $event }, 'The inventory setting could not be saved.')"
      >Whether they may see, pick up, equip, set down, make and give away the objects they carry, with the inventory tools. Requires tool use.</qt-tri-state-select>
    </qt-section-card>

    <qt-section-card title="Control" anchor="control">
      <qt-toggle-row
        label="You play this character"
        [checked]="one.controlledBy === 'user'"
        [disabled]="page.readOnly()"
        (changed)="save({ controlledBy: $event ? 'user' : 'llm' }, 'The control setting could not be saved.')"
      >
        A character you play is yours to voice: you write their lines, and they can be chosen as the partner in other characters’ chats. Their default conversation partner no longer applies.
      </qt-toggle-row>
      <qt-toggle-row
        label="Non-player character"
        [checked]="one.npc === true"
        [disabled]="page.readOnly()"
        (changed)="save({ npc: $event }, 'The NPC setting could not be saved.')"
      >An NPC is a supporting player: listed after the principals in Aurora and left off the home page's character shelf. Nothing about how they chat changes.</qt-toggle-row>
    </qt-section-card>
  `,
})
export class AbilitiesSection {
  protected readonly page = inject(CharacterPageContext);
  /** The built-in default for the wardrobe and inventory permissions. */
  protected readonly houseDefault = 'the house default';
  protected readonly coreWhisperFailure = "Aurora's Core whisper setting could not be saved.";

  private readonly coreWhisperRead = injectChatSettings((settings) => settings.coreWhisper?.enabled ?? true);
  protected readonly coreWhisper = computed(() => this.coreWhisperRead.data() ?? null);

  protected save(patch: Partial<Character>, failure: string): void {
    void this.page.autosave.saveNow(patch, failure);
  }
}
