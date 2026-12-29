---
url: /settings?section=image-profiles
---

# Image Generation Profiles

> **[Open this page in Quilltap](/settings?section=image-profiles)**

An image generation profile tells Quilltap which image service to use, which model on that service, and what settings to send with each request. With a profile in place, characters can create pictures during a chat, you can make pictures from the Generate Image page, and Quilltap can paint character avatars, story backgrounds and wardrobe pictures.

Image generation works like this. Quilltap sends a written description (a "prompt") to an image service, and the service returns a picture. Image services are paid by the picture, so each picture costs money on your provider account.

## What you need

- An account with one of the supported image providers, and an API key from it (an API key is a password-like string that lets Quilltap use your account).
- An image profile that uses that key.

The supported providers are OpenAI, Google, Grok (xAI), OpenRouter, Z.AI and NanoGPT. Midjourney, Stable Diffusion and local engines such as ComfyUI are not supported by the plugins that come with Quilltap.

Every image provider that comes with Quilltap needs an API key. A plugin you install yourself can say that its image provider needs no key, for example one that sends requests to an image program on your own computer. A profile for such a provider works without a key. Quilltap does not include a plugin like this.

## Finding your image profiles

Image profiles are stored with the providers that make the pictures.

1. Click **Settings** (the gear icon on the rail).
2. Choose the **Connections** group and open the **Providers** card.
3. With the view set to **By provider** (the default), open the card of the provider you use, such as OpenAI, Google or NanoGPT.

Under the provider's keys, every profile that uses that provider is listed: connection profiles, image profiles and embedding profiles together. Image profiles have an **Image** badge. Click a row to open it.

To see only image profiles, click **By kind** at the top of the Providers card and open **Image Profiles**. This list has a **New Profile** button, **Edit** and **Delete** buttons on each profile, a badge with the provider's icon and name, and badges for **Default** and **Uncensored**. A link straight to this page opens **By kind** with **Image Profiles** already open. Quilltap remembers which view you chose last, on this browser.

## Creating a profile

### Step 1: Get an API key

Create a key on the provider's site:

- **OpenAI:** platform.openai.com. Create or reuse an API key.
- **Google:** aistudio.google.com (Google AI Studio). Create a Gemini API key.
- **Grok:** console.x.ai. Create an API key.
- **OpenRouter:** openrouter.ai. One key reaches every image model OpenRouter routes.
- **Z.AI:** z.ai, in the API platform. Create an API key.
- **NanoGPT:** nano-gpt.com, on the API page. It is pay-as-you-go with no subscription, and the same key also works for chat and embeddings.

### Step 2: Add the key to Quilltap

1. If the provider already has a card under **Settings**, **Connections**, **Providers**, open it and choose **+ Add**, then **API key**. The provider is filled in for you. If it has no card yet, use **Add an API key** on the **Add a provider** card at the end of the list and pick the provider.
2. Give the key a label, paste the key, and click **Create API Key**.
3. Click **Test** on the new key row to check that it works.

See [API Keys](api-keys-settings.md) for details.

### Step 3: Create the profile

1. On the provider's card, click **+ Add** and choose **Image profile**. The form opens with the provider selected, its first model filled in, and, if the provider has exactly one key, that key chosen. The **Image profile** entry is greyed out for a provider that makes no pictures, such as Ollama. From **By kind**, the **New Profile** button opens the same form with OpenAI selected, and you choose the provider yourself. Whenever the chosen provider needs a key and you have exactly one stored for it, that key is chosen for you.
2. Fill in the form (described below).
3. Click **Create Profile**. When editing an existing profile the button reads **Update Profile**. The button stays greyed out until the form has a name and a model.

If you close the form with the **×** button or the Escape key after changing something, Quilltap asks whether to discard your changes first. A click outside the form does not close it while it holds changes. **Cancel** always closes it without saving.

The form is titled **Create Image Profile** (or **Edit Image Profile**).

## The profile form

- **Name.** Any name you like, for example "DALL-E HD", as long as no other image profile has it. While you type a name another image profile has, a note under the field says so and **Create Profile** stays greyed out. See "Profile names must be unique" below.
- **Provider.** The image service. Changing it starts the profile over on that provider: its first built-in model, no options, and no key unless the provider has exactly one.
- **API Key.** One of your stored keys for that provider. If you have none for it, a note under the field says so. A provider that needs a key cannot be saved without one: **Create Profile** then shows "API key is required" under the field. If the provider's plugin says it needs no key, this field is either hidden or offers **None — the endpoint needs no key**, and you can save the profile without a key.
- **Base URL.** Appears only for a provider whose plugin needs an address, such as a plugin for an image program on your own computer. No image provider that comes with Quilltap needs one, so you will not normally see it. Choosing such a provider fills in the address its plugin suggests.
- **Model.** Which image model to use. The list starts with the plugin's built-in models; with many models it becomes a box you can type into to search. Choose a key and click **Fetch Models** (to the right of the field's label) to ask the provider which image models your key can reach. For a provider whose plugin needs no key, Quilltap asks the provider for its models without one. A green count means the list came from the provider. If the provider cannot be reached, a note says you are seeing the built-in list. Only models that make images are listed. When there is no list at all, type the model's name.
- **Test.** Asks the provider for its image models with the chosen key and shows "API key is valid" or the provider's error. It is greyed out until you choose a key, for a provider that needs one. It does not make a picture, so it costs nothing.
- **Options for the model.** The fields below the model change with the model you choose. See the next section.
- **LoRA Adapters (Optional).** Appears only for models that accept them. See the LoRA section.
- **Uncensored-compatible.** Tick it if this profile will paint content that stricter providers refuse. The Concierge uses this tick to choose a profile when another provider refuses a picture. See [The Concierge](the-concierge.md).
- **Set as default image profile.** Tick it to make this the default profile.

Models you can pick, by provider:

- **OpenAI:** gpt-image-2.5-sunburst, gpt-image-2.5-flare, gpt-image-2, gpt-image-1.5, gpt-image-1, gpt-image-1-mini, and the older dall-e-3 and dall-e-2.
- **Google:** gemini-2.5-flash-image and gemini-3-pro-image-preview at first, and every Gemini image model your key can reach after **Fetch Models**.
- **Grok:** grok-imagine-image, grok-imagine-image-pro, grok-2-image.
- **OpenRouter:** a few image models at first, and every model OpenRouter routes that produces images after **Fetch Models**, including models that produce only an image.
- **Z.AI:** cogview-4-250304, glm-image.
- **NanoGPT:** hidream, the flux-2 family, recraft-v3 and gpt-image-2 at first, with about two hundred more after **Fetch Models**.

Creating a profile does not call the image service, so it costs nothing. To check that it works, click **Test** in the form (or **Test** on the key's row), then ask for a picture in a chat. That picture is billed by your provider.

## Options that depend on the model

Quilltap asks each provider's plugin which options the chosen model really uses, so the form only shows options that will have an effect. For example, a size list comes from the sizes that model advertises, and steps or guidance settings appear only for models that read them. When you change the model, the options change with it.

- **Your values are kept when you switch models.** An option the new model does not use is hidden, not erased. Switch back and it is still there.
- **A blank option means "let the model decide".** The greyed number you see is the default that will apply.
- Options you may see include **Default Size**, **Quality**, **Style** (where the provider offers it), and **Inference Steps** and **Guidance Scale** (for models that have those settings).
- For NanoGPT, **Inference Steps** and **Guidance Scale** appear only for models that NanoGPT gives those settings, such as `hidream`, `flux-lora`, `qwen-image` and `z-image-turbo`, and older SDXL and Illustrious models such as `dreamshaper-xl`, `animagine-xl-31` and `wai-illustrious-sdxl`. The text under each field gives the range the model takes and the value it uses if you leave the field blank. If you switch to a model without these settings, the values stay saved in the profile but are not sent. They are used again when you choose a model that has them. A saved value outside the new model's range is sent as the nearest value the model takes, and the profile keeps your number.

Some providers have only a few options. Google shows **Default Aspect Ratio**. Z.AI shows **Default Size**, with Z.AI's recommended sizes. Grok has no options here; you steer a Grok picture with the prompt. OpenRouter shows no options.

The options always come from the provider's plugin. A provider whose plugin lists no options shows none. If Quilltap cannot fetch the options, the form says so; click **Retry** to ask again. Your saved values are not changed while the options are missing.

### How long a prompt can be

Sometimes a cheap model (the inexpensive model Quilltap uses for background tasks) writes the final prompt for the image provider: for every story background, and for a picture from the image tool or the **Generate Image** page whose prompt names a character with a placeholder such as `{{Ariadne}}`. Quilltap tells it how long the prompt may be:

- For pictures from the image tool and the **Generate Image** page, the limit is the one the provider's plugin declares: 8,000 characters for Grok and 4,000 for Z.AI. A provider that declares none, such as OpenAI, Google, NanoGPT or OpenRouter, gets 4,000 characters. A longer prompt is cut at the limit.
- For story backgrounds, the prompt is kept under 1,200 characters, or under the provider's own limit if that is smaller.

### Picture shape: portrait, landscape, square

Providers ask for the shape of a picture in different ways. Some want exact pixels, some want an aspect ratio, and some can only be steered by the wording of the prompt. Quilltap hides this. A character calling the image tool names an orientation, and Quilltap translates it for the provider:

- **portrait:** taller than wide, for a face or a figure.
- **landscape:** wider than tall, for a scene.
- **square:** equal sides.

You can ask a character in chat for a portrait, landscape or square picture. Avatars default to portrait, and story backgrounds default to wide landscape. If a provider cannot make a shape (DALL-E 2 makes only squares, for example), Quilltap does not send a size the provider would reject, and nudges the composition with words instead.

NanoGPT routes to many models, each with its own list of allowed sizes. Quilltap checks the model's own list before each request and asks for the closest size it offers. Some models, such as Qwen Image 2.1, list `1k` and `2k` in place of exact sizes. If you choose one of these as the profile's **Default Size**, Quilltap keeps it for avatars, story backgrounds and other pictures with a set shape. A `2k` picture can cost more than a `1k` one on some models. If a model refuses every shape except a square, Quilltap asks once more for a square rather than failing. Providers sometimes return a different shape than requested, so Quilltap measures every finished picture and records its real size.

## OpenAI options

### GPT Image 2.5: Flare and Sunburst

OpenAI's two newest models have names instead of numbers.

- **Flare** is faster and noticeably cheaper than GPT Image 2 at comparable quality. Use it for high-volume work, such as a room of minor characters or many quick variations.
- **Sunburst** is slower and more expensive, and better at detailed, polished pictures. Use it for pictures you care about most.

Both accept any size whose edges are divisible by 16, at any proportion from 1:3 to 3:1, up to 3840x2160. Anything above 2560x1440 is experimental and may be declined when OpenAI is busy. The profile form shows a sensible selection of sizes, but the models accept many more.

### GPT Image output options

Every GPT Image model shows four more options:

- **Background.** **Transparent** returns the subject cut out with no background, which suits avatars and tokens. **Opaque** forces a filled background. **Auto** lets the model decide. A transparent background needs a format that supports it, so if you ask for JPEG, Quilltap substitutes PNG.
- **Output Format.** PNG (lossless, supports transparency), WebP (smaller, supports transparency) or JPEG (smallest, no transparency).
- **Output Compression.** A number from 0 to 100, used only for WebP and JPEG. Higher keeps more detail. PNG ignores it.
- **Moderation.** OpenAI's own filter, set to **Auto** or the less strict **Low**. **Low** is not off. OpenAI's usage policies apply whatever you choose.

Quality choices are Auto, Low, Medium and High, plus Extra High and Max on the 2.5 models. The older DALL-E models use Standard and HD.

If you set an option the chosen model does not support, such as Extra High quality on gpt-image-2 or a transparent background on DALL-E 3, Quilltap leaves it out of the request and notes this in the logs, rather than letting OpenAI reject the whole request. An unsupported size is the exception: it falls back to 1024x1024.

## LoRA adapters

A LoRA is a small add-on file that changes a model's style, such as a look, a face or a way of drawing. Not every model accepts them, and the ones that do differ in how many they take and how they want them described.

When you choose a model that accepts adapters, a **LoRA Adapters (Optional)** panel appears under the options. If the model does not accept adapters, the panel is not shown. If the profile already has adapters and you switch to such a model, a note says that pictures will be made without them. The adapters stay saved, and they are used again when you choose a model that accepts them. Click **Add LoRA** to add a row. Each row has:

- **Source** (required). Where the weights are: a HuggingFace `owner/model-name`, or a direct URL to a `.safetensors` file. The panel says which kinds the chosen model accepts. If a row's source is a kind the model does not accept, the row is marked in amber and left out of every request until you change the source or the model.
- **Strength.** How strongly the adapter applies. The slider's range and starting value come from the model. Leave it alone to use the model's default. If you switch to a model with a narrower range, a strength outside it is sent as the nearest value the model allows.
- **Trigger Phrase (optional).** Many adapters only work when a particular word or phrase is in the prompt. Whatever you enter here is added to the prompt for every picture this profile paints.

Adapters are applied in the order listed. A profile's LoRAs apply everywhere that profile paints: pictures asked for in a chat, character avatars, story backgrounds and wardrobe previews.

### The Query button

Next to **Source** is a **Query** button. It asks HuggingFace what it knows about the adapter. It is available only when there is something to look up: a bare `owner/model-name`, or any huggingface.co address (Quilltap extracts the repository even from a long link to a weights file). Weights hosted elsewhere have no registry entry, so the button stays disabled.

The result shows:

- the base model the adapter's card names,
- whether the repository is tagged as an adapter or is actually a whole model,
- which `.safetensors` files the repository holds,
- whether it is gated (needs a HuggingFace token),
- how well regarded it is,
- the trigger phrase its author declared. Click **Use it** to copy it into the row's **Trigger Phrase** field.

The adapter's name in the corner of the result links to its model card in a new tab.

The result is information, not a compatibility check. Quilltap may show that the adapter was trained on Flux 1 Dev while your profile uses Flux 2 Dev, and it will not say whether that works. Read the model card when in doubt. The result is cleared when you edit **Source**, so it never describes an address you have since changed.

Two things to watch for:

- A repository with more than one `.safetensors` file is ambiguous if you give only `owner/model-name`. Quilltap picks one, and it may not be the one you want. Give the file's direct URL if you have a preference.
- A gated repository needs a HuggingFace token. The panel tells you whether the model you chose has a place to put one. Most do not.

### Presets are not adapters

Some models, such as `flux-lora`, have a **LoRA Preset** field in the options. That is a different thing: the name of a style the provider already has, not weights you fetched. Putting a HuggingFace address in the preset field will not work. Put adapters in the **Source** row and preset names in the preset field. You can use either one without the other.

### How many adapters a model takes

Each model has a limit, and the panel shows your count, such as "2 of 3". A row whose source the model does not accept is not counted. **Add LoRA** is disabled at the limit. If you move a profile with many adapters to a model that takes fewer, the extra rows are marked in amber and are left out of every request until you remove earlier ones or switch back. Nothing is deleted, and switching back restores the full set.

For NanoGPT:

| Models | Adapters | What a **Source** can be |
|---|---|---|
| Flux 2 Dev LoRA (`flux-2-dev-lora`) | 4 | A HuggingFace `owner/model-name` or a direct URL |
| Flux 2 Klein, Flux 2 Klein Base (the ids that end in `-lora`), Z-Image Turbo LoRA, Krea V2 Turbo LoRA | 3 | A HuggingFace `owner/model-name` or a direct URL |
| Krea 3 LoRA, Qwen Image 2.1 LoRA, Anima LoRA, MOSS Image LoRA, P-H3 (`p-h3-image`), FLUX.3 Klein, MiniMax H3 (`minimax-h3/text-to-image` and `minimax-h3/image-edit`) | 3 | A direct URL only |
| `flux-lora`, Pruna P-Image LoRA | 1 | A HuggingFace `owner/model-name` or a direct URL |

A direct URL is an `https://` link to the weights file itself, not to a HuggingFace page. For a file on HuggingFace, use its download link, which has `/resolve/` in it. NanoGPT can charge a different price for a picture made with adapters.

If NanoGPT lists a model as taking LoRAs but Quilltap does not know how that model expects to receive them, Quilltap does not send any. After **Fetch Models**, the profile says so when you choose the model. Quilltap also sends no adapters to `flux-lora/inpainting`, because NanoGPT does not say how that model takes them.

If NanoGPT cannot fetch an adapter, it refuses the picture without a charge, but its message may not mention the adapter: it can say that the input images could not be processed, or tell you to try a different prompt. When a request with an adapter is refused that way, Quilltap adds a note to the error that the adapter may be the cause. Check that the link opens without signing in and points at the weights file itself.

## Profile names must be unique

Two image profiles cannot have the same name. The check ignores capital letters and extra spaces at the ends, so "Flux" and "  flux " count as the same name. If you try to save a name another image profile already has, the form shows a message like "An image profile named "flux" already exists" and nothing is saved. Choose a different name and save again. A connection profile or an embedding profile may share a name with an image profile; the rule applies within each kind.

If an import or restore brings in an image profile whose name is already used here, Quilltap adds a number, for example "Flux (2)".

When you upgrade to Quilltap 4.17, any image profiles that already share a name are renamed the same way. The oldest one keeps its name, and each later one gets a number, for example "Flux" and "flux (2)". Nothing else about the profiles changes, and chats and characters that use them keep using them.

## Editing and deleting a profile

To edit a profile:

1. Click its row on the provider's card, or **Edit** on its card in **By kind**.
2. Change the name, key, model, options or LoRAs. When you change the model, the options rearrange to fit it.
3. Click **Update Profile**.

To delete a profile, go to **By kind**, open **Image Profiles**, click **Delete** on the profile, then **Delete profile** in the small box that asks first. Deleting is not done from the By provider view. A chat that used the deleted profile will need another one.

## The default profile

Tick **Set as default image profile** on a profile to make it the default. The **By kind** list shows a **Default** badge on it. Quilltap uses the default in these places:

- **New chats.** A new chat starts with the project's default image profile if it has one, otherwise the main character's, otherwise your default profile. A chat's own profile is what the image tool uses from then on, so a chat created with no image profile cannot make pictures until you choose one.
- **Story backgrounds.** Quilltap picks the chat's own profile first, then the project's default image profile, then the default set under **Story Backgrounds** in Settings, and last your default profile. This is decided each time a background is painted, so existing chats follow a change at once.
- **Character avatars and wardrobe pictures.** These use your default profile when no more specific one is chosen. The **Wardrobe Images** card in the Images group can name a different profile for wardrobe pictures. See [Wardrobe Images](wardrobe-images.md).

Characters creating pictures with the image tool in a chat use that chat's own image profile, not the default.

## Using image profiles in chats

### Choosing the profile for a chat

1. Open the chat and open the sidebar.
2. Find **Image Provider** and pick a profile. **None (image generation disabled)** turns off picture creation in this chat.

On the new-chat form, the same choice is **Image Generation Profile (Optional)**. If you have no profiles, the form says "No image profiles configured."

### Asking for a picture

Ask a character for a picture in the chat, for example "Generate a portrait of a fantasy character with purple hair." The character calls the image tool (`generate_image`), the picture appears in the chat, and it is saved in the chat's history and gallery. You can ask the character to change it or make variations. If the character asks for several pictures and some come back empty or cannot be saved, the others are usually kept and the character is told how many were lost. With some services, one unusable picture still makes the whole request fail, or is left out without being counted.

Two other ways to make pictures, both described in [Generate Image](generate-image.md):

- The **Generate image** button in the composer, which opens the image generator inside the chat. You can try as many times as you like, change the profile's settings for one picture, build the picture from the chat's current scene with **Use the scene**, and attach only the pictures you choose.
- The **Generate Image** page (button on the home page), the same generator outside any chat. **Other Characters...** inserts a character by name, such as `{{Ariadne}}`. The page is not part of a chat, so `{{me}}`, `{{I}}` and `{{char}}` stand for no one there; name the character instead.

### Placeholders in the chat's image dialog

The **Generate image** button in a chat opens a dialog with a **Quick Insert** list beside the prompt. The first button carries the name of the character you play in this chat and inserts `{{me}}`. The other buttons insert the chat's other characters by name, such as `{{Ariadne}}`. Characters removed from the chat, or away from it, are not listed. Each placeholder is replaced with that character's appearance before the picture is drawn.

- `{{me}}`, `{{I}}` and `{{char}}` all mean the character you play in this chat. If you play more than one, it is the first one, the one the `{{me}}` button names. If you play none and are impersonating a character (speaking for one of the chat's characters yourself), it is that character, and the `{{me}}` button names it. A character you played that has been removed from the chat no longer counts.
- When you play a character, `{{user}}` means the first character the model plays in the chat.
- If you play no character in the chat and are impersonating none, `{{me}}` falls back to the first character in the chat.

When a character asks for a picture with the image tool, `{{me}}` means that character instead.

### Things named in the prompt

If a prompt mentions something stored in [the Atlas](atlas.md), such as "the convertible parked by the lighthouse", Quilltap includes that thing's described appearance, even when no character is named. A placeholder like `{{Convertible}}` that matches an Atlas entry and not a character is read as that entry. If a character and an Atlas entry share a name, the character wins. If the model that writes prompts is unavailable, the appearances are added to the end of the prompt. In the plain image dialog, which has no prompt writer, a thing you name is added to your prompt the same way. A prompt that names nothing is sent as written.

### After a picture is made

Pictures stay in the chat history, can be downloaded, used as attachments in other messages, and added to your image library.

## Providers at a glance

### OpenAI (GPT Image and DALL-E)

- Good all-round quality and text inside pictures.
- Sizes: any size up to 3840x2160 for GPT Image 2 and 2.5. 1024x1024, 1024x1536 and 1536x1024 for earlier GPT Image models. 1024x1792 and 1792x1024 for DALL-E 3.

### Google (Gemini)

- The Gemini image models, such as gemini-2.5-flash-image. A profile that names no model uses gemini-2.5-flash-image.
- Aspect-ratio control. There is no negative prompt; to keep something out of a picture, describe the scene you want instead.
- Google has shut down its Imagen models. A profile still set to imagen-4 or imagen-4-fast fails with Google's "not found" error. Choose a Gemini image model for it.

### Grok (xAI)

- grok-imagine-image, grok-imagine-image-pro and the older grok-2-image.
- Fast, with aspect-ratio control. The pro model renders at 2k.

### OpenRouter

- One key for many image models. **Fetch Models** asks OpenRouter's catalog directly.

### Z.AI

- cogview-4-250304 and glm-image, with a fixed set of recommended sizes up to 1664x928 and 928x1664. Economical.
- Z.AI's image links expire after 30 days. Quilltap saves each picture locally when it arrives, so this does not affect you.

### NanoGPT

- hidream is the default, with the flux-2 family, recraft-v3, gpt-image-2 and about two hundred more.
- One pay-as-you-go key for pictures, chat and embeddings.
- Many of its models accept LoRAs, including the Flux 2, FLUX.3 Klein, Z-Image, Krea, Qwen Image 2.1, MiniMax H3 and Pruna P-Image families. See "How many adapters a model takes" above for the list.
- Each model has its own native sizes. Quilltap picks the closest one to what you ask for.
- A few models, such as the newer GPT Image families, offer quality tiers. After **Fetch Models**, a **Quality** list appears for those models only.

## Choosing settings

- **Faster and cheaper:** a faster model, standard or low quality, a smaller size.
- **Best quality:** a newer model, high quality or HD, a larger size. This costs more and takes longer.
- **A particular style:** set a style on the profile if the model offers one, and describe the style in the prompt (photorealistic, watercolor, 3D render, sketch).
- **Controlling cost:** make several profiles, such as a cheap one for drafts and a high-quality one for final pictures, and switch between them in the chat sidebar.

## If something goes wrong

### The provider declined the picture

Most image providers have their own safety filter and refuse some requests. When the Concierge is on duty, it retries once on an uncensored image profile: the one named on its desk (`/settings?section=uncensored-desk`), or any image profile with **Uncensored-compatible** ticked. It posts a short note saying who declined and who painted. This applies to the Lantern's backdrops and Aurora's portraits too, in any chat that is not **Locked**. In a Locked chat, or when there is no uncensored profile, the note says so instead. See [The Concierge](the-concierge.md).

### The error says "Image generation is not enabled for this chat"

The chat has no image profile. Open the chat sidebar, find **Image Provider** and choose a profile. If you have none, create one first.

### The chat does not offer my image profile

The profile may not exist yet, its API key may be missing (the profile list shows a missing-key warning for a provider that needs a key), or the chat may point at a profile you have since deleted. Create or repair the profile, then choose it under **Image Provider** in the chat sidebar.

### Saving says the name already exists

Another image profile already has that name, ignoring capital letters and extra spaces. Choose a different name. If you are not sure which profile has it, look at the **Image Profiles** list in **By kind**.

### Saving says "API key provider does not match profile provider"

The profile names a key that was stored for a different provider. A profile can only use a key stored for its own provider. Open the profile, choose a key for the provider in the **Provider** field under **API Key**, and save again. If you have no key for that provider, add one first (see [API Keys](api-keys-settings.md)).

### The Provider field shows an error and a Retry button

Quilltap could not load the list of installed image providers, so the form has nothing to offer in the **Provider** list. This can happen while Quilltap is still starting up or if the server stopped answering for a moment. Click **Retry**. If the error comes back, reload the page, and check that Quilltap is still running.

### The key does not work

- Click **Test** on the key row in the provider's card, or **Test** in the profile form.
- Check on the provider's site that the key is active and allowed to make images.
- Make sure the key belongs to the same provider as the profile. The profile list shows a missing-key warning if a profile has lost its key.

### The model is missing from the list, or "Model not found"

The built-in list may be out of date. Select the key and click **Fetch Models** to get the live list. If a model you used before has been retired by the provider, choose another.

### Other common errors

The toast and the notice above the composer show the provider's own message. When a picture from the chat's **Generate image** dialog or the **Generate Image** page fails, its entry in the **Attempts** list shows the step it failed at, what went wrong in plain words and the provider's own message, for example that the model is no longer available (see [Generate Image](generate-image.md)). Typical messages:

- "Invalid API key": the key is wrong or expired.
- "Insufficient credits": the provider account is out of money.
- "Rate limit exceeded": too many requests at once. Wait and try again.
- "the server did not send a PNG, JPEG, GIF or WebP image": the provider answered with a link, and what came back from it was not a picture, for example an error page or an expired link. Try again. If it keeps happening, the provider's image server is having trouble.

### Pictures look poor

- Try a newer or higher-tier model.
- Raise the quality setting (HD or High).
- Write a more detailed prompt.
- Try another provider.

### Generation is slow

Large sizes, high quality and busy providers all take longer. Try a faster model, a smaller size, or a quieter time of day.

Quilltap waits up to five minutes for a picture. If the provider has not answered by then, the request ends with a timeout error and no picture. This usually means the provider is having an outage. Check its status page and try again later.

### A LoRA seems to have no effect

This is the most expensive LoRA problem, because the picture still comes back and you are still charged. No error is raised, because the provider saw nothing wrong. Three causes cover almost every case.

**The adapter and model do not match.** Adapters are trained for one base model and do not carry over to related ones. An adapter trained on Flux 2 Klein does nothing on Flux 2 Dev. Click **Query** next to the Source to see which base model the adapter's card names, then set the profile's **Model** to match. Quilltap sends what you configured and cannot tell that the adapter was meant for another model.

**The trigger phrase is missing.** Most adapters respond only to a trigger, which the adapter's page names. It is sometimes a short list of words, in which case a phrase containing all of them works. **Query** often fills it in for you. Enter it in the row's **Trigger Phrase** field.

**The prompt never asks for what the adapter does.** An adapter made to unlock candid depictions cannot do that if the prompt does not ask for it. For story backgrounds in a Moderated or Locked chat with an ordinary painter, the prompt writer conceals the scene. Tick **Uncensored-compatible** on the profile with the adapter, or set the chat to Unmoderated, and the scene is described plainly. See the story backgrounds section of [The Concierge](the-concierge.md).

## In-Chat Settings Access

Characters with help tools enabled can read your configured image profiles and story background settings during a conversation using the `help_settings` tool with `category: "images"`. This returns each profile's name, provider, model, and default status, plus your story backgrounds configuration and the designated wardrobe artist. It never returns your API keys. Ask a help-tools-enabled character something like "What image profiles do I have?" and it will look them up.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=image-profiles")`

To go to the wardrobe picture setting:

`help_navigate(url: "/settings?section=wardrobe-images")`

## Related Pages

- [Generate Image](generate-image.md) — the image generator on the home page and in a chat's composer
- [API Keys](api-keys-settings.md) — store credentials for image providers
- [The Concierge](the-concierge.md) — chooses the uncensored image profile and the image-prompt crafter, and reroutes refused pictures
- [Wardrobe Images](wardrobe-images.md) — the profile that draws wardrobe pictures
- [Chat Settings: AI Services](chat-settings-ai-services.md) — the image description profile, which reads pictures rather than making them
- [Connection Profiles](connection-profiles.md) — the language models that write and interpret image prompts
- [Story Backgrounds](story-backgrounds.md) — automatic backdrops for chats
- [The Atlas](atlas.md) — named things whose appearance a prompt that mentions them receives
