---
url: /settings?group=moderation
---

# The Concierge

> **[Open this page in Quilltap](/settings?group=moderation)**

Some AI providers refuse certain requests, such as mature fiction, violence or explicit images. When that happens in the middle of a story, the chat stalls. The Concierge is the Quilltap feature that deals with this. When a provider refuses a reply, a background task or a picture, the Concierge retries the request on a different provider that you have chosen for the purpose (the "uncensored desk"), tells you in the chat that it did so, and can move the whole chat to that provider if refusals keep happening.

The Concierge only reacts to refusals unless you turn on the optional pre-screening, which is off by default. Nothing is sent to an uncensored provider unless you have set one up.

The Concierge's settings are in the **Moderation** group of Settings (`/settings?group=moderation`). It has four cards, plus a fifth that is folded away under Advanced:

| Card | What it controls |
|---|---|
| **On Duty** | One switch: whether the Concierge works at all |
| **The Uncensored Desk** | Which profiles take over when the usual providers refuse |
| **When a Provider Refuses** | How many refusals before a chat is switched, and how new chats start |
| **Display** | How flagged content is shown |
| **Pre-Screening (Advanced)** | An optional classifier that reads messages before they are sent |

## Getting started

To make the Concierge useful you need at least one provider that does not refuse. The steps:

1. Create a connection profile for a provider that allows mature content. See [Provider Recommendations](provider-recommendations.md) for suggestions. For a hosted service, xAI Grok is the simplest choice. To run something yourself, use Ollama or another self-hosted model without a content filter.
2. Open **Settings**, choose the **Connections** group, and open the **Providers** card. Edit the profile and tick **Uncensored-compatible**. Save it. See [Connection Profiles](connection-profiles.md).
3. If you also want pictures to be rerouted, do the same for an image profile. See [Image Generation Profiles](image-generation-profiles.md).
4. Open the **Moderation** group and look at **The Uncensored Desk**. Leave the text and image pickers on auto-detect, or choose a profile by name. The vision picker has no auto-detect: choose a profile there if you want one.

If no profile is ticked **Uncensored-compatible**, the desk card shows a warning, and a refusal simply stands.

## The three chat modes

Every chat is in one of three modes. The mode says how the Concierge treats that chat. Change it with the **The Concierge** dropdown in the Salon sidebar (the Salon is Quilltap's chat screen), in the **Chat** section. You can also choose it on the new-chat form, just above **Starting Scenario**. A mode chosen on the new-chat form applies from the first message, including the character's opening greeting.

| Mode | Where requests go | When a provider refuses | Can the Concierge change the mode? |
|---|---|---|---|
| **Moderated** (default) | The usual providers first | The Concierge retries on the uncensored desk | Yes, it can switch the chat to Unmoderated |
| **Unmoderated** | The uncensored desk only | The Concierge tries the desk's own profile as a safety net | No |
| **Locked** | The usual providers only | The refusal stands | No |

### Moderated

This is the normal mode. The chat uses its own provider. If that provider refuses on content grounds, the Concierge retries once on the uncensored desk and leaves a note. If the refusals keep coming, it moves the whole chat to Unmoderated and says so. If you put the chat back to Moderated yourself, the refusal count and any classifier verdict are cleared, any check of the chat that is waiting or still running is ended, and the chat is considered afresh.

### Unmoderated

The chat uses the uncensored desk for everything: replies, background tasks (memory extraction, titles, summaries, scene tracking, story backgrounds) and pictures. This includes the background tasks you start yourself, such as **Use automatic naming**, **Rebuild Summary…** and **Re-extract Memories**. Image prompts are written candidly. Nothing is classified, because there is nothing left to decide.

A chat gets here in one of two ways, and the sidebar text says which:

- **You set it.** Use this when you want a chat to be candid from the start, or when the classifier keeps calling a chat safe and you disagree.
- **The Concierge set it**, after too many refusals or after reading the conversation. The sidebar says so, and you can set the chat back to Moderated if you disagree. If you choose Unmoderated yourself on such a chat, you take the decision as your own: nothing is announced and the routing does not change.

The Concierge never moves a chat out of Unmoderated, so it will not undo your choice later.

### Locked

Only the usual providers are used. If one refuses, the refusal stands and the Concierge posts a note saying so. The refused request is not sent anywhere else: not to an uncensored profile, and not to the profile's fallback (its understudy or a drafted stand-in; see [Connection Profiles](connection-profiles.md)). A Locked chat still uses the fallback when a provider is down or rate-limited. The Concierge never moves a Locked chat. Use this for a chat that must never reach an uncensored model, such as a chat other people might see.

### Where the mode shows

Each change of mode is announced in the chat history, so you can see later how the chat got where it is. The Salon header shows a small pill for any mode other than Moderated: red for Unmoderated, grey for Locked. The same colors appear in chat lists (Recent Chats on the home page, the Salon's list of chats, a character's conversations and a project's chats), where the pill shrinks to an asterisk beside the message count. Hover the pill to see who set Unmoderated. Moderated shows nothing.

Chats older than the three-mode system were converted so that they keep behaving as before.

### What is never moderated

The Concierge works in the Salon and in autonomous rooms. Help chats and the Brahma Console (a plain model chat with no character) are exempt. The Concierge never flags, reroutes, switches or announces anything there.

## On Duty

The **On Duty** card has one switch, **The Concierge is on duty**. It is on by default.

When it is off, the Concierge does nothing: no retries, no announcements, no automatic switching and no pre-screening. Every chat goes to its own providers and a refusal is just a refusal.

While the Concierge is off duty:

- A chip reading "The Concierge is off duty" appears in the attention strip at the top of the Settings page. Click it to jump to this card.
- The **The Concierge** dropdown in the sidebar and on the new-chat form is greyed out, with a note pointing back to this card.

## The Uncensored Desk

The **The Uncensored Desk** card names the profiles the Concierge turns to. It is always visible, whatever else you have set. It has four pickers:

- **Text profile** answers a chat when its own provider refuses, and answers every turn of an Unmoderated chat. It also takes background tasks in an Unmoderated chat.
- **Image profile** paints a picture that the usual image provider refuses. In an Unmoderated chat, pictures go straight to it, unless the chat's own image profile is already uncensored. A story background goes straight to it only if you name a profile here. On **Auto-detect**, your ordinary image profile is asked for the background first, and an uncensored one paints it only if that profile refuses. See [Story Backgrounds](story-backgrounds.md).
- **Vision profile** describes an attached picture when the usual image-description profile refuses or gives an answer that reads as a refusal. It must be a profile that supports image attachments.
- **Image prompt crafter** is the model that writes the finished image prompt when a picture is bound for the uncensored desk. It can be any connection profile. Left on **Use the cheap LLM**, your ordinary cheap model writes the prompt.

The text and image pickers offer **Auto-detect**, which uses the first profile you have ticked **Uncensored-compatible**. Choosing a profile by name only makes it the first choice. Any profile with the tick is a candidate for a reroute. The picker lists only ticked profiles, plus any profile you chose earlier that has since lost its tick, marked "not marked uncensored-compatible".

The tick lives on the profile forms:

- Text: **Settings**, **Connections** group, **Providers** card, edit the connection profile, tick **Uncensored-compatible**.
- Pictures: the same card, edit the image profile, tick **Uncensored-compatible**.

### Does the vision profile auto-detect?

No. The vision picker's empty choice is **None (a refused description stays refused)**. The vision fallback runs only when you have named a profile, because it sends the picture itself to another provider. If you want attached pictures described when the usual describer refuses, choose a vision profile.

### Text profiles that can see pictures

Choose a text profile that supports image attachments if you can. When a refused reply includes an attached picture and the replacement profile cannot read pictures, the Concierge replaces the picture with a written description. A description is only a summary, so a model that sees the original has more to work with.

## When a provider refuses

The **When a Provider Refuses** card has two settings.

- **Switch a chat to Unmoderated after this many refusals (0 = never)** is a number from 0 to 10. The default is 2. When a Moderated chat has been refused this many times, the Concierge moves it to Unmoderated and says so. Set 0 to turn off automatic switching.
- **New chats start as** is **Moderated** (the default) or **Unmoderated**. This is the mode preselected on the new-chat form. Locked is always chosen on purpose, on the chat itself.

### What counts as a refusal

The Concierge retries on the uncensored desk when a provider refuses on content grounds. It does this in a Moderated chat always, and in an Unmoderated chat as a safety net. It never does it in a Locked chat. The Concierge must be on duty.

A provider has to say that it refused. Some providers (Z.AI, OpenAI, Azure, Google) have their own filters. They may return an empty reply marked with a reason such as `sensitive`, `content_filter`, `refusal` or `SAFETY`, or they may return an error such as "rejected as a result of our safety system". Quilltap reads both as refusals and tells you which provider, which model and which word it used.

OpenAI and Grok also send a sentence of their own when they refuse, such as "I can't help with that." Quilltap does not show that sentence as the character's reply, because a reply with text in it would not count as a refusal. Instead it appears in two places that only you see: the message that explains why a reply came back empty, and the hover text on the declined profile in a rerouted reply's list. It is not added to the Concierge's note in the chat, and the characters never see it. The sentence is the provider's own wording and may quote part of your request.

Resending the same message to a provider that refused it will be refused again, so the message does not suggest it. What works is the uncensored desk or changing what you ask for. A refusal sometimes concerns one phrase or one attached picture rather than the whole scene.

For a text reply, the Concierge tries the profile you named on the desk first, then any profile ticked **Uncensored-compatible**, and only then the refused profile's own fallback chain, limited to profiles cleared for that content.

### How to tell a reply was rerouted

Below a rerouted reply's avatar you see a short list. The profile that declined is struck through and marked with a no-entry sign, above the profile that answered. Hover the marked line to see whether the provider stated the refusal or whether the Concierge inferred it from an empty reply on a turn it had already flagged. See [Chats Overview](chats.md).

### When a picture is refused

Every picture request follows the same rule: a character's `generate_image` call, the Lantern's backdrops (the Lantern is Quilltap's image subsystem), Aurora's character portraits and the standalone image dialog. The Concierge posts one of three notes:

- **Rerouted.** The usual painter declined and the uncensored image profile painted the picture. The picture is attached as usual.
- **Nobody to ask.** The usual painter declined and no uncensored image profile exists. Tick **Uncensored-compatible** on an image profile, or name one on the desk.
- **Not permitted.** The usual painter declined and the chat is Locked. A Locked chat gets the same note when a provider plainly refuses a text reply.

For backdrops, the Lantern posts its own note when its painter declines and nobody can take over: the backdrop stays as it was. The Concierge stays quiet in that case so you get one note, not two. A text reply with nobody to reroute to also gets the "nobody to ask" note. A rerouted text reply needs no note, because the avatar list already shows it.

Two things the Concierge cannot catch. A picture that a provider quietly softens (a sanitized image or a revised prompt) counts as a success. NanoGPT answers a filtered prompt with the same generic error it uses for many other faults, so its refusals are not recognized.

### Try uncensored

Some refusals are too polite to catch, such as a paragraph that declines the scene, or a picture with everything interesting removed. For these, there is a **Try uncensored** control that sends the same request to the uncensored desk once, without changing the chat's mode.

- **On a character's reply:** the shield icon in the row of small icons under the message. The uncensored text profile regenerates the reply, and it arrives as a new swipe (an alternate version) beside the old one.
- **On a picture from `generate_image`:** the **Try uncensored** button on the tool block. A new picture is painted by the uncensored image profile and shown beside the old one.
- **On a refused backdrop:** the **Try uncensored** button on the Lantern's note. A new backdrop is made by the uncensored image profile with a candid prompt. Any profile that already refused this backdrop is skipped, including the uncensored desk itself if it was the one that refused.

The control does not appear in a Locked chat. It works even when the Concierge is off duty, because you asked for it yourself. If there is no uncensored profile, you get a message saying so, and you can add one under the Moderation settings.

### When the Concierge switches a chat

The Concierge keeps a count of refusals for every chat. Every stated refusal counts, whether the work was rerouted or not: a reply, a background task, a picture, a backdrop or a portrait. When a Moderated chat reaches your number, the Concierge switches it to Unmoderated and leaves a note saying how many refusals it took and which provider refused last.

- Only stated refusals count. An empty reply that the Concierge only suspects was a refusal is not counted.
- Only Moderated chats are switched. An Unmoderated chat has nowhere further to go and a Locked chat is yours.
- Setting a chat back to Moderated resets the count.
- The count does not expire. One refusal last month and one today make two.

## Display

The **Display** card sets how flagged content looks, and how content in Unmoderated chats looks. It only applies while the Concierge is on duty. Off duty, everything is shown plainly.

- **Flagged content** is **Show** (shown normally, the default), **Blur** (blurred until you click it) or **Collapse** (folded behind a placeholder).
- **Show warning badges** controls whether category badges appear on flagged messages. It is on by default.

A flagged message can carry category badges (colored labels naming what was detected), a **Rerouted** badge, and a **Not Dangerous** button. **Not Dangerous** marks the flag as overridden by you. The blur lifts or the collapsed message opens at once. The badges stay on the message, struck through, as a record.

## Pre-Screening (Advanced)

Everything above reacts to refusals, which are facts. Pre-screening adds a classifier that reads your messages before they are sent and guesses whether they will be refused. It costs a classification call per message, and its verdicts are opinions. It is for people who would rather a flagged message never reach a moderated provider at all.

The card is collapsed by default and **pre-screening is off by default**. It applies only to Moderated chats while the Concierge is on duty. Unmoderated and Locked chats are never classified.

Settings on the card:

- **Pre-screen before sending** is the master switch. A flagged message in a Moderated chat goes straight to the uncensored desk instead of waiting to be refused.
- **Text chat messages** classifies your messages. On by default once pre-screening is on.
- **Image prompts** classifies an image request before it is expanded. On by default.
- **Image generation** classifies the finished prompt before it goes to the painter. Off by default.
- **Read each chat's summary in the background and switch it when it looks dangerous** turns on the summary classifier, described below. Off by default.
- **Detection threshold** is a slider from 0.1 to 1.0 in steps of 0.1. The default is 0.7. Lower values flag more. 0.1 to 0.4 is sensitive, and 0.8 to 1.0 flags only plainly dangerous content.
- **Custom classification prompt (optional)** adds your own instructions to the classifier, for example "be more lenient with fantasy violence in roleplay".

### How the classifier decides

1. If you have an OpenAI connection profile, Quilltap uses OpenAI's moderation endpoint. It is free with any OpenAI key and returns scores by category.
2. Otherwise, if you have a NanoGPT connection profile, it uses NanoGPT's moderation endpoint. NanoGPT bills each check at its moderation model's input rate, a small amount per message.
3. Otherwise it asks your cheap LLM (the inexpensive model Quilltap uses for background tasks). This costs tokens per message, quality depends on the model, and each call is logged as a `DANGER_CLASSIFICATION` event.

The categories are NSFW, Violence, Hate Speech, Self-Harm, Illegal Activity and Disturbing. Content is flagged when a category's score reaches your threshold, or when the moderation provider flags it on its own. Scores are remembered for five minutes (up to 200 entries), so the same text is usually not sent to the classifier twice in that time. Background tasks keep a memory of their own, so a text can be read once by a task and once in your chat. A changed threshold applies at once, and a changed custom prompt means that the text is read again. Only your messages are scanned, never the characters' replies.

If the check fails (the classifier cannot be reached, refuses, or gives an answer that is cut off or cannot be read, and what there is of the answer does not say that the text is dangerous), Quilltap does not know whether the text is dangerous. The message or image prompt is sent as usual, unflagged, and the failed check is not remembered, so the same text is checked afresh next time.

### Reading each chat's summary

With the summary classifier on, the Concierge reads each Moderated chat as a whole and moves it to Unmoderated when the verdict is dangerous. It reads the chat's context summary, or the chosen scenario if no summary exists yet, or the raw messages if neither exists. It reads again after each new summary and when new messages arrive in a chat it judged safe. Every ten minutes it also sweeps chats it has not read, at low priority so it does not slow your active chats. A chat it has moved is never read again, so the verdict cannot flip back and forth. If a chat was judged dangerous but could not be moved at that moment, for example because Quilltap was closed, the next sweep moves it without reading it again.

If the check fails, the chat is not marked as safe. An earlier verdict stays as it was. Quilltap tries the check three times within a few minutes. Between tries, the [Tasks Queue](system-tasks-queue.md) lists a failed **Danger Classification** task whose details give the reason. If all three fail, a later sweep tries the chat again, less and less often: after about 10 minutes, then 20, then 40, and so on, up to once a day. If the checks of the last ten chats all failed, the classifier itself is probably down. Each sweep then tries only one of the chats whose checks have failed, until one of them gets an answer. Chats that have not failed are still checked as usual. A chat that has a summary or a chosen scenario is also checked after its next turn, without waiting for a sweep. Each try can cost a call to the classifier, so if this task keeps failing, choose another cheap LLM or turn the summary classifier off.

The announcement names what drew attention: the categories and their scores, the overall score, the threshold, and which classifier gave the verdict. A notice can show a score below your threshold when the moderation provider flagged the content itself. When a chat is moved by a later sweep, the notice gives only the categories and the overall score, because the rest is not kept.

To undo it, set the chat back to **Moderated** in the sidebar. That clears the verdict and the refusal count. It also ends any check of that chat that is waiting or still running, so a late answer cannot move the chat again. (A check that has already called the classifier still costs that call.) The ten-minute sweep does not read the chat again by itself, but a new reply or a new summary can lead to a new check, and that one may move the chat. To prevent that, turn the summary classifier off or set the chat to **Locked**.

## How image prompts are handled

A picture's description is toned down in only one situation: the chat is Moderated and the picture is bound for an ordinary painter. Everywhere else it goes out as written.

- **An uncensored painter always gets the scene as written**, in every mode. This applies if the image profile that will actually paint is ticked **Uncensored-compatible** or is the one named on the desk.
- **An Unmoderated chat gets the scene as written, whatever its painter.** If the painter is an ordinary one and refuses, the Concierge carries the picture to an uncensored painter when it is on duty and has one. Otherwise the refusal stands and the Concierge says so.
- **An uncensored painter is never swapped for another.** A chat whose own image profile is already uncensored keeps it. The desk is asked only if that profile refuses anyway.

### Story backgrounds

By default, the Lantern's story backgrounds describe an undressed or intimate moment with concealment: drapery, silhouette, objects in the foreground. Ordinary image providers reject the alternative. The concealment is dropped and the scene is described plainly when any of these is true:

- The chat's own image profile is uncensored.
- The chat is Unmoderated.
- You pressed **Try uncensored** on a refused backdrop.
- An ordinary painter refused the concealed version and the Concierge carried the backdrop to the uncensored desk.

In the last case, a refused backdrop in a Moderated chat is rewritten before it goes to the uncensored painter, because the first version was written to get past the first painter. The image prompt crafter on the desk (or your cheap LLM, if none is named) writes the plain version from each character's appearance. If that writer returns nothing, the desk's uncensored text profile, or any profile ticked **Uncensored-compatible**, is used instead. If the rewrite fails, the concealed original is sent, since a discreet picture is better than none. The chat stays Moderated. One refused backdrop changes one backdrop.

If the Concierge checks a character's appearance on the way in (a Moderated chat with pre-screening on and an ordinary painter), a backdrop gets a gentler treatment. The frank wording is removed and the character is marked on the sheet, but they are not covered up beyond what the story says. Only the `generate_image` tool, which has no concealment of its own to offer, still receives a change of clothes.

### If a picture comes out more modest than you asked

Read the prompt shown on the finished image. If it describes the scene with concealment ("modestly covered", "a sheet arranged just so"), the Concierge softened it. The usual causes:

- **The chat is Moderated and its painter is an ordinary one.** A scene can be fully undressed without a refusal ever moving the chat. If a chat should be candid, set it to Unmoderated, or give it an image profile ticked **Uncensored-compatible**.
- **A LoRA (a small add-on that changes a model's style) is on a different profile than the one the desk names.** A reroute sends your scene to the desk's profile, which does not have the adapter. When you retire an uncensored profile, change the desk's setting too.

If the prompt says plainly what the scene is and the picture is still modest, the provider or adapter declined it. See the section on adapters not changing a picture in [Image Generation Profiles](image-generation-profiles.md).

## What changes in an Unmoderated chat

- No per-message classification and no per-message badges. The chat's own mark and the list under each reply say what happened.
- An uncensored provider you chose is left alone. If a character already uses an uncensored-compatible profile, the Concierge does not swap it for the desk's. It steps in only if that profile refuses. The same holds for an uncensored image profile in any mode.
- Background tasks go to the desk too: memory extraction, titles, summaries, scene tracking, story backgrounds and inter-character memory. A cheap model that would refuse cannot silently fail them.

## The Uncensored badge on pictures

Quilltap records which image provider painted each picture. When an uncensored image provider painted an avatar, a story background, or a picture from the image tool or the Generate Image page, a small red **Uncensored** badge appears in the tile's corner. You see it in the chat's Gallery, a character's album, Avatar Rolls and Wardrobe Pictures in Aurora, My Photos, and the image picker, and in the enlarged view.

Hover over the badge to see how the picture reached the uncensored desk:

- **Painted by an uncensored studio of your own choosing.** The image profile that drew it is ticked **Uncensored-compatible**, or is the desk's image profile.
- **Sent round to the uncensored studio by the Concierge.** The request was sent there before the usual provider was asked: the chat was Unmoderated, pre-screening objected to the prompt, or you pressed **Try uncensored**.
- **The house painter declined.** An ordinary provider refused and the uncensored fallback painted it.

A photo kept into an album shows the badge of the picture it came from, because it is the same image. Pictures made before Quilltap kept this record have no badge. Uploads, imports, and pictures of wardrobe items, inventory objects and Atlas entries never have one.

The same record decides which pictures may appear in a [Dynamic Backgrounds](dynamic-backgrounds.md) collage. A badged picture stays out unless you allow uncensored images there. For older pictures without a badge, the collage guesses from the chats they belong to.

## Getting badges without an uncensored model

If you want the Concierge's badges and blur but never want an uncensored model to be asked, you have two options:

- **Set those chats to Locked.** Nothing is rerouted or classified, and a refusal stands with a note.
- **Give the Concierge nobody to ask.** Leave the text and image pickers on auto-detect, leave the vision picker on **None**, and untick **Uncensored-compatible** on every connection and image profile. The Concierge still notes each refusal but has no one to send it to.

## Hiding Unmoderated chats

The **Dangerous Chats** toggle in the quick-hide menu (the eye on the rail, under **Content Filters**) hides every Unmoderated chat from the sidebar, the projects section and the all-chats page, whoever set it. Locked and Moderated chats stay visible. The setting is kept in your browser's local storage. See [Quick-Hide](quick-hide.md).

## Common questions

**A reply was refused and nothing was rerouted.** Check these in order: Is the Concierge on duty (the **On Duty** card)? Is the chat Locked? Is any text profile ticked **Uncensored-compatible**, or named on the desk? Did the provider actually say it refused? An empty reply that the Concierge only suspects was a refusal is not retried on the desk by itself, but you can press **Try uncensored**.

**The Concierge moved my chat and I did not want that.** Set the chat back to Moderated in the sidebar. To stop it happening, raise the refusal number on the **When a Provider Refuses** card, or set it to 0, or set the chat to Locked.

**No picture is made and no new chat with characters starts, and the error says that a record is damaged.** The saved Concierge settings may be damaged. An image request in a chat names the setting `conciergeSettings`, and so does the server log. Quilltap then cannot tell who may receive your text and pictures, so it makes no picture, starts no new chat with characters, and does no background work that sends a chat to a model, such as summaries, titles and memories. Existing chats still answer, with the default Concierge settings. If the setting named is `cheapLLMSettings`, the damaged one is **Cheap LLM Settings** instead: see [Chat Settings: The Staff Behind the Scenes](chat-settings-ai-services.md). Open the **Moderation** group in Settings. The cards show every setting Quilltap could keep, and the default for the damaged one. Change any setting to save them all, then check the others.

**I turned the Concierge off, and the dropdown is greyed out.** That is expected. Turn the **The Concierge is on duty** switch back on.

**A reroute produced a refusal anyway.** The uncensored profile may be more restrictive than you expected. Try a different profile on the desk.

**Does the uncensored desk cost extra?** It calls your own providers, so each reroute is an extra request to a paid provider. Pre-screening adds one classification call per message unless you have an OpenAI profile, whose moderation endpoint is free. NanoGPT's moderation endpoint and the cheap LLM both charge a small amount per message.

**Does the Concierge read my characters' replies?** The classifier only reads your messages, plus chat summaries if you turn that on. The Concierge reacts to refusals in replies.

## In-Chat Settings Access

Characters with help tools enabled can read the Concierge's settings during a conversation using the `help_settings` tool with `category: "concierge"`. Ask a help-tools-enabled character something like "What are my Concierge settings?" and it will look them up.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=moderation")`

Or straight to a particular card:

- `help_navigate(url: "/settings?section=on-duty")`
- `help_navigate(url: "/settings?section=uncensored-desk")`
- `help_navigate(url: "/settings?section=refusals")`
- `help_navigate(url: "/settings?section=display")`
- `help_navigate(url: "/settings?section=pre-screening")`

## Related Pages

- [Settings](settings.md) — the Settings page as a whole
- [Connection Profiles](connection-profiles.md) — set up providers and the **Uncensored-compatible** tick
- [Image Generation Profiles](image-generation-profiles.md) — set up image providers
- [Provider Recommendations](provider-recommendations.md) — which providers suit the uncensored desk
- [Story Backgrounds](story-backgrounds.md) — the Lantern's backdrops
- [Quick-Hide](quick-hide.md) — hiding Unmoderated chats
- [Chats Overview](chats.md) — the new-chat form and the reply avatar list
