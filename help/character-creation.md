---
url: /aurora/new
---

# Creating Characters

> **[Open this page in Quilltap](/aurora/new)**

This page explains how to create a character from scratch. You can fill in a form by hand, or let an AI model draft the text for you with the AI Wizard. Either way you only need a name to begin. Everything else can be added later.

## Before You Start

A character is played by an AI model, so it helps to have a connection profile set up first. A connection profile is a saved link to an AI provider (such as Anthropic, OpenAI or a local model) and a particular model. You create one in Settings; see [Connection Profiles](connection-profiles.md). You can create a character without one, but you need one to chat with it, and the AI Wizard needs one to write text for you.

## Open the New Character Form

1. Click **Characters** at the top of the rail to open the Characters page.
2. Click **Create Character**.
3. Fill in the form. Only **Name** is required.
4. Click **Create Character** at the bottom of the form.

For the fastest start, type only a name and a short description, click **Create Character**, then click **Start Chat** on the page that opens.

The character's own page opens as soon as it is created. From then on there is no Save button: every field saves itself as you work. The New Character form is the one place that has a create button, because until you press it there is no character to save things against.

If you close the tab before you create the character, Quilltap asks first when you have entered anything, because the form is not saved anywhere.

If you leave **Name** empty, the form stops with the message "A character must have a name." Names can be up to 100 characters long.

## The Form's Three Cards

The form has three cards: **Facts**, **Dossier** and **How a chat begins**.

### Facts

- **Name** is what the character is called. It is the only required field.
- **Title** is your private label for the character, such as "the protagonist" or "the rival." It is not how other characters refer to them.
- **Aliases** are other names the character answers to. Type one and press Enter. Add as many as you like.
- **Pronouns** can be a preset or **Custom**. They are included in the instructions sent to the model so it refers to the character correctly. Quilltap also uses a plain she/her or he/him setting when it draws the character, so a she/her character is drawn as a woman even when she wears a man's shirt. Any other setting leaves that choice to the image model. For a custom entry, the third box is the form that comes before a noun ("her lamp", "their lamp"), not the standalone form ("hers", "theirs").
- **Birthday** is optional and cannot be a future date. When you set a real date, Quilltap works out the character's age and adds a year on each birthday. Leave it empty and the age is whatever your text says.
- **Kind of character** is **Roleplay character** (the default) or **Assistant**. A roleplay character is a person in a story, with stakes of their own. An assistant is a capable aide whose job is doing work for you, such as research or drafting.

Tags (short labels you attach to a character) are not on this form, because they need a saved character. Add them from the character's page; see [Organizing Characters](character-organization.md).

### Dossier

The Dossier has six text fields. Each one is read by a different party, and each is best written from that party's point of view. Each empty field shows a hint and a short example in grey, so you can see the style.

| Field | Who reads it | How to write it |
|---|---|---|
| **Identity** | Other characters | What a stranger knows on sight or by reputation, written about the character. Example: "Ariadne is a research librarian at the Athenaeum." |
| **Description** | Other characters | How acquaintances see them: behavior, mannerisms, speech habits. Not physical appearance. Example: "She finishes other people's sentences, then apologizes for it." |
| **Manifesto** | The character | The few basic truths everything else must agree with, addressed to the character. Example: "You do not lie to Charlie, not even kindly." |
| **Personality** | The character | What the character knows about themselves, addressed to the character. Example: "You keep your worry behind your teeth." |
| **First Message** | You, in the chat | The opening message the character sends when a chat starts, in their own voice. |
| **Example Dialogues** | The model | Sample exchanges that show how the character talks. |

Write example dialogues as lines that start with `{{char}}:` for the character and `{{user}}:` for you. Quilltap replaces those placeholders with the real names in each chat. For example:

```
{{user}}: Why become a pirate?
{{char}}: Because the galaxy doesn't belong to the wealthy. It belongs to those bold enough to take it.
```

### How a Chat Begins

- **System Prompt** is the main instruction to the model, addressed to the character. Example: "You are Ariadne. You answer plainly and you never flatter." It is saved as the character's first named system prompt, called **Default**. You can add more prompts later, and choose which is the default, in the **Prompts** section of the character's page. **Import Template** fills the field from one of your saved prompt templates; see [Prompts](prompts.md).
- **Scenario** is the scene a chat opens in, written as plain scene text addressed to no one. Example: "The reading room is empty at this hour, rain against the high windows." It is saved as the character's first scenario, titled **Opening scene**. A character can have many scenarios, or none. When you start a chat you choose which one applies.
- **Default connection profile** is the model that plays this character. The choices are your saved connection profiles, or **No default profile**. You can pick a different one for any single chat.

## Create With the AI Wizard

The AI Wizard writes the character's text from a short seed. It uses one of your connection profiles, so it calls a model and may cost money with a paid provider. A full run with every field selected makes several model calls. Most of them do not depend on each other, so the Wizard sends several at the same time (four by default). To change how many, see [Character Generation](character-generation.md).

1. On the New Character form, type a **Name** and, if you like, a few words in **Description**. The Wizard treats anything already in the form as input.
2. Click **AI Wizard** at the top of the form.
3. **Select AI Model.** Choose a connection profile and click **Next**.
4. **Physical Description Source.** Choose where the Wizard should get the character's appearance: use the existing character data, upload a new image, select from the gallery, upload a document (text, Markdown or PDF), or skip it. **Select from gallery** opens a **Select Image** window: for a saved character you choose between its **Photo Album**, its **Avatar Rolls** and **All photos** (My Photos); for a character not yet created it shows **All photos**. Click a picture to use it. For an uploaded image, JPEG, PNG, GIF, WebP and AVIF files up to 10 MB are accepted. SVG files are not offered, because vision models cannot read them. The gallery may still show SVG pictures, but if you click one, a message asks you to choose a different picture. Quilltap sends the model a smaller copy of a large image; the stored image is not changed. For an uploaded document, the Wizard reads the first 50,000 characters. If the document is longer, a notice says so while the fields are written and again when you review them. Reading an image needs a vision-capable profile. If the profile you chose in the first step cannot read images, the Wizard asks you to pick one that can.
5. **Select Fields.** Optionally type **Background Context** (the world, scenario or backstory) in the box. Then tick the fields to generate: Name, Title, Properties (Pronouns & Aliases), Identity, Description, Manifesto, Personality, Scenarios, Example Dialogues, First Message, System Prompt, Physical Description and Wardrobe. **Select all** and **Clear all** are above the list. A field that already has content is marked "(has content)". Click **Review & Generate**.
6. **Generate.** Click **Generate Character Content**. The Wizard shows the state of each field: waiting, in progress, finished or failed. If you ticked **Name**, the name is written first, by itself. After that several fields are in progress at once. When it finishes, open any field to read it.
7. Click **Apply to Character**.

On the New Character form, **Apply to Character** fills in the form. Nothing is saved until you click **Create Character**. The Wizard's extras (scenarios, physical description and wardrobe items) are saved at the same moment. If one of the extras cannot be saved, a message says so. You can edit any text before you create.

The Wizard keeps the fields distinct: the same trait should not be repeated across Identity, Description, Manifesto and Personality, and anything a character can take off belongs in the wardrobe rather than the physical description. A field that failed is marked as failed instead of being saved half-written. Run the Wizard again for just that field. If the connection is lost before the run finishes, the Wizard says that the generation ended early, and you can start it again.

You can also run the Wizard on an existing character. Open their page, click **Generate**, and choose **AI Wizard…**. There, results are written straight to the character. A generated system prompt is saved as a new prompt named **AI Wizard**, or as **Default** if the character had none, and your existing prompts are left as they were.

## Other Ways to Create a Character

- **Import from SillyTavern** on the Characters page brings in a character file made for SillyTavern (PNG or JSON).
- **Summon From Lore** builds a character from source text such as a wiki page, story notes or a character sheet. See [AI Character Import](ai-character-import.md).
- You can import a Quilltap export. See [Importing and Exporting Characters](character-import-export.md).

## After You Create a Character

The character's page opens. These are the usual next steps:

1. Click **Start Chat** to try them out. A short test chat shows quickly what needs adjusting.
2. Click the avatar to choose a photo, upload one or generate a portrait.
3. In **Details**, add tags in the **Facts** card.
4. In **Appearance**, write the **Physical description**, add photos, and open the **Wardrobe**. What a character is wearing is told to the model and to the image generators, so the scene and the pictures agree. See [Wardrobe](wardrobe.md).
5. In **Chat Defaults**, set the image generation profile and other defaults for new chats.

[Editing Characters](character-editing.md) covers every field on the page.

## Writing Good Character Text

A few habits make characters behave better:

- **Be specific.** "A detective" gives the model little to work with. "A 35-year-old detective with ten years on the force, tough outside, deeply empathetic to victims, haunted by one cold case" gives it a person.
- **List real traits, including flaws.** "Intelligent but insecure about it, uses humor as a defense, loyal to a fault" works better than "nice, smart, funny."
- **Keep the fields consistent.** If the first message is shy and the personality is bold, the model will mix them.
- **Show the voice.** A first message with attitude, such as "Well, well... another visitor finds their way to my study. Tea?", sets the tone better than "Hi."
- **Keep the system prompt short.** Three to five focused paragraphs is plenty. State who they are, how they speak and what they care about. Repeating yourself wastes space.
- **Address each field to its reader.** Write Manifesto, Personality and system prompts to the character ("You are…"). Write Identity and Description about the character ("She is…").

Physical descriptions are different. They are plain descriptive phrases, such as "auburn hair cut short; grey eyes; a scar across the left knuckle", because the text also drives image generation. The **Physical description** card on **Appearance** has several lengths for different uses: **Head & Shoulders** (for avatars, 500 characters at most), **Short Prompt** (350), **Medium Prompt** (500), **Long Prompt** (750), **Complete Prompt** (1,000) and a freeform **Full Description**.

## What the AI Wizard Puts in a System Prompt

A system prompt written by the Wizard is written in the character's own voice. It follows the character's kind. For a roleplay character it says how they react when the story turns. For an assistant it says how they do the work: accurately, admitting what they do not know, and without padding. It also carries the safeguards in the sample prompts on [Prompts](prompts.md), such as treating what you narrate as what happened, and not inventing facts to win an argument. A disposition of trust, such as backing you first in a crisis, is added only when the material makes the character your companion, family or crew. The Wizard always starts a new character as a roleplay character. It does not guess the kind from your text.

## If Something Goes Wrong

**Create Character does nothing, or shows "A character must have a name."** Fill in **Name**. It is the only required field.

**The Wizard's first step says "No connection profiles available."** Create one first in Settings. See [Connection Profiles](connection-profiles.md).

**The Wizard's image step asks for a vision profile.** Reading an image needs a model that can see images. Choose a vision-capable profile, or choose a different source for the physical description. A profile is listed only if it is marked as able to read images and its provider can send them. Profiles that use Ollama, OpenAI Compatible or DeepSeek are not listed, because Quilltap does not send images to those providers.

**The Wizard says the picture never reached the model.** The provider or model answered without receiving the image, so the Wizard discarded the answer instead of using an invented description. Choose a different vision profile and run the Wizard again.

**A field in the Wizard failed.** The model may have run out of room or returned something unusable. Run the Wizard again with only that field ticked, or try a different model.

**Several fields in the Wizard failed with rate-limit or "too many requests" errors.** Your provider is refusing that many requests at once. Lower the number in [Character Generation](character-generation.md), then run the Wizard again with only the failed fields ticked.

**The character behaves differently from what I wrote.** The model reads every field together. Check for fields that contradict each other, and check which system prompt is the default. Start a chat and change one thing at a time.

**The character does not use the model I chose.** A chat can override the character's default connection profile. Check the profile shown in the chat's settings.

**I want to change the name or fix text everywhere.** See the **Bulk edits** card in **History**, described in [Characters Overview](characters.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora/new")`

## Related Pages

- [Characters Overview](characters.md) — how characters work and where things are
- [Editing Characters](character-editing.md) — changing a character after creation
- [AI Character Import](ai-character-import.md) — building a character from source text
- [Character Generation](character-generation.md) — how many model calls the Wizard makes at the same time
- [Character System Prompts](character-system-prompts.md) — writing the system prompt
- [Wardrobe](wardrobe.md) — clothing and outfits
- [Connection Profiles](connection-profiles.md) — setting up the model that plays a character
- [Chats](chats.md) — starting a conversation
