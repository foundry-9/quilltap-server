/**
 * AI Wizard Types
 *
 * The state and component props of the character AI wizard. Its fields, its
 * request and what it generates live in `lib/ui/character/ai-wizard.ts`,
 * shared with the Angular app; this file re-exports them for React.
 */

import type { ConnectionProfile } from '@/lib/schemas/types'
import type {
  DescriptionSourceType,
  GeneratableField,
  GeneratedCharacterData,
  GenerationProgress,
  WizardCharacterData,
  WizardStep,
} from '@/lib/ui/character/ai-wizard'

export * from '@/lib/ui/character/ai-wizard'

export interface AIWizardState {
  isOpen: boolean
  currentStep: WizardStep

  // Step 1: Profile Selection
  primaryProfileId: string
  profiles: ConnectionProfile[]
  loadingProfiles: boolean

  // Step 2: Description Source
  descriptionSource: DescriptionSourceType
  uploadedImageId: string | null
  uploadedImageUrl: string | null
  selectedGalleryImageId: string | null
  selectedGalleryImageUrl: string | null
  uploadedDocumentId: string | null
  uploadedDocumentName: string | null
  visionProfileId: string | null
  needsVisionProfile: boolean

  // Step 3: Field Selection + Background
  backgroundText: string
  selectedFields: Set<GeneratableField>
  availableFields: GeneratableField[]

  // Step 4: Generation
  generating: boolean
  generationProgress: GenerationProgress
  generatedData: GeneratedCharacterData | null

  // General
  error: string | null
}

// ============================================================================
// COMPONENT PROPS
// ============================================================================

export interface AIWizardModalProps {
  isOpen: boolean
  onClose: () => void
  characterId?: string
  characterName: string
  currentData: WizardCharacterData
  onApply: (data: GeneratedCharacterData) => void
}

export interface ProfileSelectionStepProps {
  profiles: ConnectionProfile[]
  loading: boolean
  selectedProfileId: string
  onSelectProfile: (profileId: string) => void
  error: string | null
}

export interface DescriptionSourceStepProps {
  source: DescriptionSourceType
  onSourceChange: (source: DescriptionSourceType) => void
  uploadedImageId: string | null
  uploadedImageUrl: string | null
  onImageUpload: (imageId: string, imageUrl: string) => void
  selectedGalleryImageId: string | null
  selectedGalleryImageUrl: string | null
  onGallerySelect: (imageId: string, imageUrl: string) => void
  uploadedDocumentId: string | null
  uploadedDocumentName: string | null
  onDocumentUpload: (documentId: string, documentName: string) => void
  needsVisionProfile: boolean
  visionProfileId: string | null
  visionProfiles: ConnectionProfile[]
  onVisionProfileSelect: (profileId: string) => void
  characterId?: string
}

export interface FieldSelectionStepProps {
  backgroundText: string
  onBackgroundChange: (text: string) => void
  availableFields: GeneratableField[]
  selectedFields: Set<GeneratableField>
  onFieldToggle: (field: GeneratableField) => void
  currentData: Record<string, unknown>
  canGeneratePhysicalDescription: boolean
}

export interface GenerationStepProps {
  generating: boolean
  progress: GenerationProgress
  generatedData: GeneratedCharacterData | null
  onRetry: (field: GeneratableField) => void
  onApply: () => void
  onClose: () => void
}
