import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { injectAtlasList } from '../../atlas/atlas-data';
import { AtlasDialog } from '../../atlas/atlas-dialog';
import { injectInventoryList } from '../../inventory/inventory-data';
import { injectDisguiseList } from '../../disguises/disguises-data';
import { DisguisesDialog } from '../../disguises/disguises-dialog';
import { InventoryDialog } from '../../inventory/inventory-dialog';
import { EmbeddedPhotoGallery } from '../../library/embedded-photo-gallery';
import { AestheticEditorField, type AestheticAutosave } from '../../settings-cards/system/aesthetic-editor-field';
import { injectCharacterWardrobe } from '../../wardrobe/wardrobe-data';
import { WardrobeDialog } from '../../wardrobe/wardrobe-dialog';
import { WardrobeInstructionsSection } from '../../wardrobe/wardrobe-instructions-section';
import { PhysicalDescriptionCard } from '../cards/physical-description-card';
import { CharacterPageContext } from '../page-context';
import { SECTION_CARD } from '../section-card';

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Appearance, *What do they look like, and what do they wear?*: the photos,
 * the physical description, the depiction guidelines, and a card for each of
 * their shelves (wardrobe, inventory, atlas, disguises). The port of
 * `AppearanceSection` (`app/aurora/[id]/sections/AppearanceSection.tsx`).
 */
@Component({
  selector: 'qt-character-appearance-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AestheticEditorField, EmbeddedPhotoGallery, PhysicalDescriptionCard, SECTION_CARD, WardrobeInstructionsSection],
  host: { class: 'block space-y-6' },
  template: `
    @let name = page.name();
    <qt-section-card title="Photos" anchor="photos">
      <qt-embedded-photo-gallery [characterId]="page.characterId()" [entityName]="name" revealAnchor="photos" (avatarChanged)="page.reload()" (refreshed)="page.reload()" />
    </qt-section-card>

    <qt-physical-description-card />

    <qt-section-card title="Depiction guidelines" anchor="depiction-guidelines">
      <qt-aesthetic-editor-field
        label="Depiction Guidelines (the Ariel Clause)"
        description="This character's own rules about how they may or may not be depicted in story backgrounds and ad-hoc images. These are mandatory constraints, passed to the image-prompt generator whenever this character appears — they are never applied to plain avatars."
        [url]="guidelinesUrl()"
        [autosave]="guidelinesAutosave"
        [disabledHint]="guidelinesHint()"
      />
    </qt-section-card>

    <qt-section-card title="Wardrobe" anchor="wardrobe" [description]="wardrobeWords()">
      <ng-template qtCardActions>
        <button type="button" class="qt-button-primary" [disabled]="page.readOnly()" (click)="wardrobe.open({ characterId: page.characterId() })">Open wardrobe</button>
      </ng-template>
      <p class="qt-text-small qt-text-secondary">
        The wardrobe opens in a dialog that travels with you — edit, layer and save outfits from here or from inside a chat. Whether {{ name }} may dress themselves or choose their own opening outfit is set under <em>Abilities</em>.
      </p>
      <qt-wardrobe-instructions-section [container]="wardrobeContainer()" />
    </qt-section-card>

    <qt-section-card title="Inventory" anchor="inventory" [description]="inventoryWords()">
      <ng-template qtCardActions>
        <button type="button" class="qt-button-primary" [disabled]="page.readOnly()" (click)="inventory.open({ characterId: page.characterId() })">Open inventory</button>
      </ng-template>
      @if (carried().length === 0) {
        <p class="qt-text-small qt-text-secondary">Nothing is carried by default — they arrive in a chat empty-handed.</p>
      } @else {
        <p class="qt-text-small">
          Carried by default on arrival: @for (item of carried(); track item.id; let first = $first) {{{ first ? '' : ', ' }}<strong class="qt-text">{{ item.title || item.name }}</strong>}.
        </p>
      }
    </qt-section-card>

    <qt-section-card title="The Atlas" anchor="atlas" [description]="atlasWords()">
      <ng-template qtCardActions>
        <button type="button" class="qt-button-primary" [disabled]="page.readOnly()" (click)="atlas.open({ characterId: page.characterId() })">Open atlas</button>
      </ng-template>
      <p class="qt-text-small qt-text-secondary">
        Things only {{ name }} knows of — a private motorcar, a hidden room. When one is spoken of, {{ name }} alone is told what is written here; the project’s and General’s atlases are told to everyone seated.
      </p>
    </qt-section-card>

    <qt-section-card title="Disguises" anchor="disguises" [description]="disguisesWords()">
      <ng-template qtCardActions>
        <button type="button" class="qt-button-primary" [disabled]="page.readOnly()" (click)="disguisesDialog.open({ characterId: page.characterId() })">Open disguises</button>
      </ng-template>
      <p class="qt-text-small qt-text-secondary">
        False faces for {{ name }} to wear in a chat — a name, a manner and a look that are not their own. Only {{ name }} may be given the ones kept here; their groups’, the project’s and General’s shelves are open to them too. No character can read a word of any of them.
      </p>
    </qt-section-card>
  `,
})
export class AppearanceSection {
  protected readonly page = inject(CharacterPageContext);
  protected readonly wardrobe = inject(WardrobeDialog);
  protected readonly inventory = inject(InventoryDialog);
  protected readonly atlas = inject(AtlasDialog);
  protected readonly disguisesDialog = inject(DisguisesDialog);
  protected readonly guidelinesUrl = computed(() => `/api/v1/characters/${this.page.characterId()}?action=depiction-guidelines`);
  protected readonly guidelinesAutosave: AestheticAutosave = {
    run: (write) => this.page.autosave.run(write, 'The depiction guidelines could not be saved.'),
  };
  protected readonly guidelinesHint = computed(() =>
    this.page.character().characterDocumentMountPointId
      ? undefined
      : 'This character has no document vault yet, so depiction guidelines cannot be stored. Save any of their particulars once to provision the vault, then return here.',
  );

  protected readonly wardrobeContainer = computed<WardrobeContainer>(() => ({ scope: 'character', id: this.page.characterId() }));
  /** What they can wear outside any project, merged by the server: each garment counts once, under the tier that wins it. */
  private readonly garments = injectCharacterWardrobe(this.page.characterId);
  private readonly carriedList = injectInventoryList(() => ({ scope: 'character', id: this.page.characterId() }), {
    includeArchived: false,
    shared: true,
  });
  private readonly atlasEntries = injectAtlasList(() => ({ scope: 'character', id: this.page.characterId() }), { includeArchived: false }).entries;
  private readonly disguises = injectDisguiseList(() => ({ scope: 'character', id: this.page.characterId() }), { includeArchived: false })
    .disguises;

  protected readonly wardrobeWords = computed(() => {
    if (!this.garments.fetched()) return 'What they own and what they may borrow.';
    const reach = { character: 0, group: 0, general: 0 };
    for (const { origin } of this.garments.items()) {
      if (origin.scope in reach) reach[origin.scope as keyof typeof reach]++;
    }
    const counts = [
      counted(reach.character, 'item of their own', 'items of their own'),
      ...(reach.group > 0 ? [`${reach.group} from their groups`] : []),
      `${reach.general} on the General rail`,
    ];
    return `Within reach: ${counts.join(' · ')}. A project’s rail joins these inside that project’s chats.`;
  });
  private readonly objects = computed(() => this.carriedList.items().filter((item) => !item.isArchetype));
  protected readonly carried = computed(() => this.objects().filter((item) => item.equippedByDefault));
  protected readonly inventoryWords = computed(() => `${counted(this.objects().length, 'object', 'objects')} within ${this.page.name()}'s reach.`);
  protected readonly atlasWords = computed(() => `${counted(this.atlasEntries().length, 'entry', 'entries')} in ${this.page.name()}'s private atlas.`);
  protected readonly disguisesWords = computed(
    () => `${counted(this.disguises().length, 'disguise', 'disguises')} kept in ${this.page.name()}'s own vault.`,
  );
}
