# Embedding Profiles Module

This module provides a refactored implementation of the embedding profiles settings tab, split into focused, maintainable components.

## Structure

```
embedding-profiles/
├── types.ts                 # TypeScript interfaces
├── hooks/
│   └── useEmbeddingProfiles.ts  # The tab's list read
├── ProfileList.tsx          # List display component
└── index.tsx               # Main tab component
```

The editor (create and edit) is not here: every profile kind opens in the one
profile editor in `components/profiles/` (`ProfileEditorShell` with
`EmbeddingProfileFields` as its body), through `useProfileEditor()`.

## Components

### types.ts
Defines the TypeScript interfaces used throughout the module:
- `ApiKey` - API key row
- `EmbeddingModel` - Model metadata
- `EmbeddingProfile` - Profile configuration
- `EmbeddingProfileFormData` - The editor's draft

### useEmbeddingProfiles Hook
The tab's data: the shared embedding-profile list query, a refresh, and the
key auto-association trigger.

### Provider badge
Each profile's provider is shown by the shared `ProviderBadge` from `components/providers/ProviderIcon.tsx` (the plugin's icon and display name, read from the provider catalogue). This module has no badge of its own.

### ProfileList Component
Displays all embedding profiles with interactive features:
- Shows profile details in a card layout
- Provides edit and delete actions
- Manages delete confirmation state
- Handles profile deletion with error handling

### EmbeddingProfilesTab Component
The main tab component: the list, its header and its errors. New Profile and
Edit open the shared profile editor.
