# qtap-plugin-nanogpt

NanoGPT provider plugin for Quilltap.

[NanoGPT](https://nano-gpt.com/) is a pay-as-you-go gateway that fronts
hundreds of upstream models behind one OpenAI-compatible API and one API key.
This plugin wires all three of its surfaces into Quilltap:

- **Chat** — `POST /api/v1/chat/completions` with streaming, tool calling,
  JSON response formats, reasoning display for routed thinking models, image
  attachments for vision-capable routed models, and prompt caching (implicit
  on OpenAI/Gemini routes; explicit opt-in via the profile's Prompt Caching
  options for Anthropic-routed models, sent as NanoGPT's body-level
  `promptCaching` helper). Cache reads are normalized into `cacheUsage` and
  excluded from billed prompt/total tokens.
  Since 1.2.26: NanoGPT's own web search (the body-level `web_search` object,
  sent when the profile has native web search on, with an optional engine and
  depth), the `repetition_penalty` / `top_k` / `min_p` / `seed` sampling
  controls, and the `max` reasoning effort.
- **Image generation** — the OpenAI-compatible images route
  (`POST /api/v1/images/generations`), base64 responses, with live model
  discovery via `GET /api/v1/image-models`. A `quality` tier is sent for
  the models whose catalog entry lists one.
- **Embeddings** — `POST /api/v1/embeddings`, with live model discovery via
  `GET /api/v1/embedding-models`.


## Image attachments

Since 1.1.0 the plugin serialises user-message image attachments as OpenAI
`image_url` content parts (JPEG, PNG, GIF, WebP), so a vision-capable routed
model — `deepseek/deepseek-v4-flash-vision-exp`, `zai-org/glm-4.6v`,
`z-ai/glm-4.5v` — actually receives the picture. Before 1.1.0 it inherited the
OpenAI-compatible base class's "not yet implemented" handling and dropped every
attachment on the floor (bug 91).

The plugin keeps **no list of which routed models have vision**, deliberately:
NanoGPT fronts hundreds of upstreams and such a list would be stale within the
week. The host has already decided by the time a request is built — attachments
only reach a profile whose `supportsImageUpload` flag is set, and when it isn't,
Quilltap's describe-fallback has replaced the bytes with text. An attachment
arriving at this plugin means the operator has asserted the model reads images;
the plugin's job is to send it and report honestly in `attachmentResults`.

## Configuration

Create an API key at <https://nano-gpt.com/api> and add it in Quilltap under
**Settings → API Keys** with the provider set to **NanoGPT**. The same key is
used by connection profiles (chat), image profiles, and embedding profiles.

## Model catalogs

Since 1.2.19 the plugin also offers a live, detailed text-model catalog
(`getModelCatalog`, from `GET /api/v1/models?detailed=true`): context length,
max output tokens and the vision / tool-calling / reasoning flags, each left
unknown when NanoGPT does not state it. Connection-profile Auto-Configure uses it.
Since 1.2.26 each entry also carries NanoGPT's input and output price per
million tokens, and the host prices NanoGPT calls from it.

## Moderation

Since 1.2.27 the plugin is also a moderation provider for the Concierge's
pre-screening, through `POST /api/v1/moderations` with NanoGPT's default
moderation model. NanoGPT bills these calls, so the host uses a free
moderation provider (OpenAI's) when one has a key and reaches NanoGPT's only
when none does.

## API host and key validation

Since 1.2.26 every request goes to the direct API host,
`https://api.nano-gpt.com/api/v1`. The website host serves the same routes
but turns away request bodies over about 4.5 MB; the direct host takes 32 MiB.

NanoGPT's model listings answer 200 for any key, so a key is validated against
`GET /api/v1/usage`, which answers 401 for a key NanoGPT does not recognise.


NanoGPT's catalog is large and changes frequently, so the plugin prefers the
live listings and keeps only small curated static lists as fallbacks (see
`models.ts`). The `auto-model*` ids are NanoGPT's own routing meta-models and
are the most stable choices.

## Development

Built, from the repository root, as part of the main app's `npm run build:plugins`,
which type-checks every bundled plugin against `plugins/tsconfig.json` and writes
`index.js`. `npx tsx scripts/build-plugins.ts --only qtap-plugin-nanogpt` rebuilds this
one alone.
