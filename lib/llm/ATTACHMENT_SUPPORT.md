# LLM Attachment Support

Which file attachments a chat request may carry to a provider is the provider plugin's own declaration: `attachmentSupport` on its text part (`supportsAttachments`, `supportedMimeTypes`, `description`, `notes`). The host keeps no copy of it.

## Where to read it

- **Server code** asks the provider catalogue (`lib/plugins/provider-catalogue.ts`):
  - `providerAttachmentSupport(provider)` — the declaration, or `null` when no installed plugin with a text part answers to the name.
  - `providerAttachmentMimeTypes(provider)` — the declared MIME types when the plugin supports attachments at all, else `[]`.
  - `imageTransportingProviderNames()` — the display names of the chat providers whose plugins can send images.
- **Client code** reads the same declaration from the `GET /api/v1/providers` payload (`attachmentSupport` on each entry, through `useProvidersQuery` with a `select`).
- Whether a plugin can put image bytes on the wire at all is `providerCanTransportImages` (`lib/llm/image-transport.ts`); a provider no plugin declares for is assumed able to. `profileCanReceiveAttachment` there is the one predicate behind "send the bytes, or describe them?".

## Shared helpers (`lib/llm/attachment-support.ts`)

Pure and client-safe:

- `attachmentMimeTypes(declaration)` — a declaration's MIME types (`[]` when it supports none).
- `categorizeMimeTypes(mimeTypes)` — `{ images, documents, text, all }`.
- `describeMimeTypes(mimeTypes)` — "Images (JPEG, PNG), PDF documents, Text files (TXT)", or "No file attachments supported".
- `profileMimeTypes(supportsImageUpload, providerMimeTypes)` and `describeProfileAttachmentSupport(...)` — a connection profile's types: images from its own **Supports image attachments** flag, everything else from the provider's declaration.
- `MIME_TYPE_CATEGORIES` and `getFileExtensionForMimeType(mimeType)`.

## Connection profile utilities (`lib/llm/connection-profile-utils.ts`, server)

- `profileSupportsMimeType(profile, mimeType)` — images from the profile flag, other types from the provider's declaration.
- `getProfileAttachmentSupportDescription(profile)`, `enrichConnectionProfileWithAttachmentSupport(profile)`, `enrichConnectionProfiles(profiles)`.
- `filterProfilesWithAttachmentSupport`, `filterProfilesBySupportedMimeType`, `getBestProfileForFile`, `groupProfilesByAttachmentSupport`.

## Notes

- A profile's image support is its own flag, not the provider's: the operator ticks it for a vision model.
- Text and PDF files a provider does not take are handled by the attachment fallback (`lib/chat/file-attachment-fallback.ts`), which turns them into text.
