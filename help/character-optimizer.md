---
url: /aurora
---

# Refine from Memories & Instructions

> **[Open this page in Quilltap](/aurora)**

Characters change as you use them. After many chats, a character's memories may show habits, feelings and relationships that their written profile never mentions. **Refine from memories & instructions** (also called the Character Optimizer) asks an AI model to read those memories, your own written directions, or both, and to propose specific edits to the character's profile. You review each proposal and accept, reject or edit it. Nothing changes until you click **Apply**.

Use it when a character has drifted from their description, when you want to change something about a character and have the change carried through every field that mentions it, or when you want a second opinion on a character you have used for a long time.

This feature calls a language model several times in one run, so it uses your provider's tokens and may cost money. A run with many scenarios and prompts makes more calls than a run on a simple character.

## Open the Optimizer

1. Open **Aurora** (Quilltap's character screen) and select a character.
2. In the character's header, open the **Generate ▾** menu.
3. Choose **Refine from memories & instructions…**.

The optimizer opens in a large dialog. The menu item is not available for an archived character. Archived characters show **Rehydrate** instead.

## What You Need First

- **A connection profile.** A connection profile is a saved link to an AI provider and model. If you have none, the dialog says **No Connection Profile Available**. Create one under the Foundry's Connection Profiles section (see [Connection Profiles](connection-profiles.md)).
- **Enough memories, if you want to refine from memories.** The character needs at least 2 memories that have each been reinforced at least twice. A memory is "reinforced" when later conversations confirm it. Only memories the character holds about themselves count. Memories about other people, memories older versions of Quilltap saved without an owner, and memories that have been archived into digests are all left out. If your count seems low, this is usually why.
- **Instructions, if you want to skip memories.** See below.

A capable model gives noticeably better results than a small or cheap one. The work is analysis and writing, and weak models tend to produce vague or off-voice text.

## Step 1: Set Up the Run

The first screen is the setup form.

**Select AI Model.** The connection profile that does the work. The character's own default profile is selected at first. You can pick any other profile in the list.

**Your Instructions (optional).** Up to 8,000 characters of your own direction. Describe the change you want, such as a new situation, a softer temper, a different way of speaking, or a full rewrite. For example: "She has left the navy and now runs a bookshop in Bath. Rewrite everything to suit." The optimizer applies your instructions to every part of the profile they bear on, not only the field you happen to name. Where your instructions and the memories disagree, your instructions win.

**Consult the Commonplace Book.** The Commonplace Book is a character's long-term memory. This box is ticked by default. Untick it to refine from your instructions alone. The memory controls then disappear, and **Commence Refinement** stays greyed out until you have written instructions.

**Maximum Memories to Analyse.** A slider from 5 to 200 in steps of 5. The default is 30. The optimizer takes the most significant qualifying memories up to this number. Raise it for a character with a long history. Lower it for a focused review.

**Filter Memories.** A collapsed section (click it to open) that narrows which memories are used:

- **Search Query** (up to 500 characters). Only memories that match are considered. With **Use semantic search** ticked (the default), Quilltap matches by meaning using embeddings (numeric fingerprints of meaning). If no embedding service is available, or the search fails, it falls back to plain text matching. Untick it for plain text matching only.
- **Since** and **Before.** Date limits on when the memory was created. **Since** includes the date you choose. **Before** excludes it.

Filters apply first, then the count limit. If 142 memories match and the slider is at 30, the 30 most significant are used.

**Save as suggestions in the vault (for later discussion).** This box appears only for characters that have a vault (the document store Quilltap keeps for a character). See "Save Proposals Instead of Applying" below.

When the form is ready, click **Commence Refinement**. **Cancel** closes the dialog.

## Step 2: Wait for the Analysis

The dialog shows three stages with a progress bar and a timer:

1. **Loading.** It reads the character's profile and, if you left the Commonplace Book ticked, selects the memories.
2. **Analysing.** The model looks for behavior patterns in the memories that the profile does not yet capture. If you gave instructions, it also lists each change they call for.
3. **Composing suggested refinements.** The model writes the actual proposed text.

During the third stage the optimizer makes one pass for each subject. Several passes run at the same time (four by default), and the dialog shows how many have finished and which are under way, for example "3 of 9 passes finished" followed by the names of the passes in progress. The passes are:

1. The general fields (identity, description, manifesto, personality, example dialogues, talkativeness).
2. Each existing scenario, in a pass of its own.
3. Each existing system prompt, in a pass of its own.
4. The physical description.
5. The wardrobe.
6. Aliases.
7. Any entirely new system prompts.

Giving each subject its own pass uses more model calls, but each scenario and prompt is judged on its own terms. If one pass fails, the others still finish, and the dialog lists each failed pass and the reason above the suggestions. If every pass fails, the run ends with an error and the first reason. The passes do not depend on each other, so the order they finish in does not matter; the suggestions are always presented in the order listed above. To change how many passes run at once, see [Character Generation](character-generation.md).

A line under the progress bar shows how many memories were used, for example "142 memoirs matched; top 30 selected for analysis". When the analysis finishes, a summary lists the patterns it found (under **Observed Behavioural Tendencies**), or, for a run from instructions alone, the changes your instructions call for (under **Changes Called For**). A suggestion only appears if the model rates it as a noticeable change.

## Step 3: Review Each Suggestion

Suggestions appear one at a time. Each card shows:

- A **badge** naming the field, such as Description, Personality, System Prompt or Wardrobe.
- The **present wording** and the proposed wording. An empty field is shown as an addition, not a change.
- The **rationale**: why the change is proposed.
- **Evidence**: the memory excerpts, or the part of your instructions, behind the change.
- A **significance** bar: **Minor**, **Moderate** or **High Significance**.

For each suggestion you can click:

- **Accept** to take the proposed text as written.
- **Reject** to decline it.
- **Edit & Accept** to change the text in a box, then click **Accept Amended Version** (or **Abandon Edits** to go back). An image prompt shows its character count and limit under the box, and cannot be accepted while it is over the limit.

Use **Previous** and **Next**, or the row of dots at the top, to move between suggestions in any order. You can change a decision at any time before applying. When you reach the last suggestion, **Review Changes** takes you to the final step. **Review & Apply Changes** at the bottom does the same at any point.

## Step 4: Apply the Changes

The last screen lists every accepted change, marked **Revised** or **Newly Added**. Read the list, then click **Apply** (the button reads "Apply 5 Changes", with your count). **Back to Review** returns you to the suggestions.

The changes are saved together into the character's vault files (for example `personality.md`, `Prompts/<Name>.md` and `Scenarios/<Title>.md`), and the character's page reloads. A new system prompt is saved under the name the optimizer proposed. If you were in the middle of an edit on the page, it is saved first.

Applying cannot be undone with one click. If you change your mind, edit the character by hand afterwards (see [Editing Characters](character-editing.md)).

If you accept nothing, the screen says **No Changes Accepted** and offers **Return to Review**.

## Save Proposals Instead of Applying

If the character has a vault, the setup form includes **Save as suggestions in the vault (for later discussion)**. With it ticked, nothing is reviewed or applied. The optimizer writes all of its proposals into one markdown file in the character's vault:

`Suggestions/refinement-<YYYYMMDD-HHMMSS>.md`

The file begins with details about the run, then lists your instructions (if any), the analysis summary and the patterns found. Each proposal follows, under these headings: General Fields, Scenario Refinements, Physical Description, Wardrobe, Aliases, System Prompt Refinements and Proposed New System Prompts. Each proposal shows the current and proposed text, a significance score, the rationale and the supporting memories. If any passes failed, a last section, **Passes That Did Not Finish**, lists each one and the reason. Those parts of the character were not reviewed.

When the run finishes, the dialog shows **Suggestions Inscribed** and the file path, along with any passes that failed.

This is useful when you want to talk the changes over with the character in a chat. A character that can read its own vault can open the file with `doc_read_file` (see [System Transparency](character-system-transparency.md) for when that is allowed). To use a proposal later, edit the character yourself, or run the optimizer again in normal mode.

## What the Optimizer Can Change

| Field | What the optimizer does |
|---|---|
| Identity | What strangers know on sight or by reputation: name as used publicly, station, occupation. |
| Description | How acquaintances see the character: behavior, mannerisms, speech habits. Not looks and not inner thoughts. |
| Manifesto | The character's core truths. Proposed rarely, and only when memories contradict a basic point or reveal a foundational fact. |
| Personality | The character's own self-knowledge and inner drivers. |
| Example Dialogues | Sample exchanges that show the character's voice. |
| Talkativeness | A number from 0.1 to 1.0. |
| Scenarios | Rewrites of existing scenarios only. It never creates new ones. |
| System Prompts | Rewrites of existing prompts, and new prompts with a suggested name when memories show a style the current set does not cover. |
| Physical Description | The prose description and the four image prompts (short, medium, long, complete). Only when memories reveal a visible trait. |
| Wardrobe | New items for a habitual garment or accessory, or a sharper description of an existing item. It never proposes removing items or putting body features in the wardrobe. |
| Aliases | Nicknames other characters keep using, as additions only, at most three per run. |

The optimizer does not change names, pronouns, titles or first messages. It reads them, together with the full wardrobe, so its proposals fit what is already there.

## How It Writes

Each field has a point of view, and the optimizer keeps to it. A private mannerism does not go into Identity, and public reputation does not go into Personality. If a suggestion lands in the wrong voice, use **Edit & Accept**.

It also keeps each field's form of address. Fields only the character reads (Manifesto, Personality, System Prompts) are written to the character: "You keep your worry behind your teeth." Fields others read (Identity, Description) describe the character from outside. Image prompts stay as short descriptive phrases.

## Drift the Optimizer Corrects

Long-running chats can push a character into habits that make them worse company. The optimizer treats these as problems to correct, not as traits to record.

- **Repeated tics.** A gesture, prop or phrase that appears in nearly every reply is treated as something to ration, not to write in more firmly.
- **Governing the character you play.** If the memories show a character demanding sign-offs, second keys or approvals, contradicting what you narrated, or treating your silence as agreement, the optimizer proposes text that steers the character back. It never writes a rule into any field that limits what a character you play (some apps call this a persona) may do or requires your actions to be approved. See [Prompts](prompts.md) for the safeguards that system prompts carry.
- **Keeping a tally.** A character that tracks your slips, attaches conditions to agreeing, or corrects your stories is moved back toward plain trust. The optimizer never records agreeableness or warmth as a weakness.
- **Flattening (roleplay characters).** A character who stays perfectly calm in a real crisis, such as an armed intruder, has drifted. The usual cause is an absolute like "never tense" or "always calm" in the prompt. The optimizer replaces it with how this character's composure bends when the stakes are real. Assistant characters are not checked for this, because an even keel suits them.
- **Sanitizing (roleplay characters).** If a character is defined as fearful, distrustful, self-serving or hostile, but the memories show a model of courage and good fellowship, the optimizer proposes text that restores what the flaw makes them do. A character who was never written that way is not changed.

The optimizer also will not remove a system prompt's guidance on listening and tone. Example dialogues it proposes show the character catching a joke, answering a casual line briefly and turning serious when it matters.

## Tips

- A sweeping change of circumstances works best as instructions alone. Keep the Commonplace Book ticked when you want the character's history to shape the result too.
- Describe the outcome you want ("he has lost his fortune and is bitter about it"), not a list of fields. The optimizer finds the places that need to change.
- Use the search filter to focus on one topic, such as "betrayal" or "relationship with the duke". Use **Since** to focus on a recent change in the character.
- Raise the memory count to 100 or more for characters with hundreds of reinforced memories.
- Run it again after the character has had many new conversations.
- Reject what does not fit. The suggestions are proposals.

## If Something Goes Wrong

**"Not enough reinforced memories to analyze."** The character has fewer than two qualifying memories. Chat with the character more, widen or clear your filters, or write instructions. A run that has instructions goes ahead without the memories.

**Commence Refinement is greyed out.** You have no connection profile, or the Commonplace Book is unticked and the instructions box is empty.

**The optimizer found no suggestions.** The model judged that the profile already matches the memories, or that no change was significant. Try more memories, a different filter, or write instructions. If some passes failed, the dialog names them instead, because those parts of the character were not reviewed.

**A message says the model ran out of room.** The model reached its output limit before it finished an answer, so Quilltap discarded that answer instead of showing you a cut-off suggestion. Suggestions from the other passes are not affected. Quilltap already allows more room for longer text, so this usually means the model's own output limit is too small for the field, or that the model spent most of its room on reasoning before it answered. Use a model with a larger output limit, or lower the reasoning setting in the connection profile, and run again. You can also shorten a very long prompt or scenario by hand first.

**A message says an answer could not be read as suggestions.** The model answered that pass, but not in the format Quilltap asked for, so there was nothing it could show you. That part of the character was not reviewed. Suggestions from the other passes are not affected. This is more common with small models and models on your own computer. Run again, or choose a connection profile with a more capable model.

**The run is slow.** It makes one model call for each pass, and a character with many scenarios and prompts has many passes. A slower model takes longer. With a hosted provider, raising the number of passes that run at once can shorten the wait; with a model on your own computer it usually does not. See [Character Generation](character-generation.md).

A long answer is not cut off while the model is still writing it. Quilltap gives up on a pass only when the model goes silent: when nothing arrives for at least five minutes at the start (longer for a pass that may need a long answer), or for two minutes once the answer has begun. If a model on your own computer needs longer than that before it starts, raise **Request Timeout (seconds)** in its [connection profile](connection-profiles.md), which Ollama and llama.cpp profiles have.

**Several passes fail with rate-limit errors.** The dialog names the passes that failed. Your provider is refusing that many requests at once. Lower the number in [Character Generation](character-generation.md) and run again. The dialog cannot be closed while a run is in progress.

**A suggestion has the wrong tone.** Use **Edit & Accept** and fix the wording.

**The Suggestions option is missing.** It appears only for characters that have a vault. The checkbox does not appear without one.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora")`

## Related Pages

- [Characters](characters.md) — Overview of characters
- [Editing Characters](character-editing.md) — Edit fields by hand
- [Character System Prompts](character-system-prompts.md) — Write and manage system prompts
- [Connection Profiles](connection-profiles.md) — Set up AI providers
- [Character Generation](character-generation.md) — How many passes run at the same time
- [Shared Character Vaults](shared-character-vaults.md) — What a character's vault holds
