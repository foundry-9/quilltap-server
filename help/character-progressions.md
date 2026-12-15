---
url: /aurora/:id?section=details
---

# Progressions

> **[Open this page in Quilltap](/aurora)**

A progression is a span of time that a character is going through: a pregnancy that began in August and is due in May, a ship's cannon that needs ten minutes to recharge, a curse that lifts at the next full moon. You give it a start, an end and a name. A progression can also have no end and simply count the time since something happened, such as a child's age (see "Progressions With No End" below). From then on, Quilltap works out how far along it is and tells the character at the start of each turn. This matters because AI models are poor at date arithmetic and do not notice that time has passed. Left alone, a model will invent a confident number.

Here is an example of what a character is told:

> *Pregnancy: You are carrying a child. You are 20 weeks along; due in 18 weeks, 4 days.*

> *Cannon recharge: 2 minutes, 10 seconds elapsed, 7 minutes, 50 seconds remaining, 22% complete (0.2/1.0 MJ).*

Quilltap calculates both lines from the clock. The model does not guess.

## Where to Find Progressions

1. Open **Aurora** (Quilltap's character screen) and select a character.
2. Open the **Details** section of the character's page.
3. Find the **Progressions** card, below the Dossier.

Each entry shows its name, its identifier (the short name a custom tool uses), a badge (**not yet begun**, **in progress**, **counting up** for one with no end, or **complete**), a **private** badge if it is private, and the exact line the character will read. The line updates as time passes. What you see on the card is what the character is told.

An archived character's card is read-only. Rehydrate the character first.

## Add a Progression

1. Click **+ Add Progression**. If the character has none yet, click **Create First Progression**.
2. Fill in the fields described below.
3. Click **Add progression**.

A character can carry at most 32 progressions. At that point the button is greyed out.

To change an entry, click its pencil icon, make your edits and click **Save changes**. To remove one, click its trash icon and confirm with **Delete progression**. Any custom tool that names it will stop finding it.

## The Fields

**Name** (up to 80 characters). How the progression is announced, for example "Cannon recharge". You can change it at any time.

**Identifier.** A short token such as `cannon`, made from the name when you create the entry. Accents are removed, so "Café debt" suggests `cafe-debt`. You can edit it while you create the entry. After you save, it is fixed. Custom tools (see below) use it to find the progression, so it stays the same even if you rename the entry. It must be lowercase, start with a letter and use only letters, digits, `_` and `-`.

**Description** (up to 500 characters). One sentence in the second person, in your own words: "You are carrying a child." It is placed before the default wording so the character knows what the numbers are about.

**Begins** and **Ends.** The start and end as a date and time, entered in your own timezone. The end must be after the start. The buttons **+10 minutes**, **+1 hour**, **+1 day**, **+1 week** and **+9 months** set the end relative to the start. Tick **No end: count up from the start** for a progression that never finishes (see "Progressions With No End" below).

**Spoken in.** The unit the report uses: seconds, minutes, hours, days, weeks, months or years. It changes only the wording. A report shows whole units plus a remainder in the next smaller unit, such as "20 weeks, 3 days".

**Mentioned.** How often the character is told. See the next section.

**Once it finishes.** Choose **keep reporting it** to keep reporting the finished state, or **say so once, then go quiet** to report completion one time and then stop.

**Include the percentage in the default wording.** Adds "45% complete" to the default report. It has no effect on a custom wording.

**Public.** See "Public or Private" below.

**It fills a measurable amount.** See "Amounts" below.

**How it's told.** An optional custom wording. See "Custom Wording" below.

The editor also shows a live preview of the line the character reads and the line others are told.

## How Often the Character Is Told

Each progression chooses its own pace under **Mentioned**:

| Setting | When the character is told | Good for |
|---|---|---|
| **every turn** | On each turn the character is prompted | Things measured in seconds or minutes |
| **whenever the (unit) count changes** | Only when the whole count of the unit changes, for example week 20 becoming week 21 | Slow things |
| **at most once every** (a number and seconds, minutes, hours, days or weeks) | At most once in each clock period you choose | Something that should be present but not constant |

Some events override the pace:

- A progression you just edited is reported on the character's next turn.
- So is one that a custom tool just changed.
- A progression that begins or finishes always says so on that turn.

Quilltap works out the pace from the character's own last turn in that chat. A character who is prompted but says nothing, such as a "nothing to add" pass, leaves no new turn behind. An hourly progression may therefore be mentioned again within the same hour. This is harmless, and it avoids writing to the database in the middle of every turn.

## Before and After the Span

Before it starts, the report says "(name): begins in (time)." After it ends, it says "(name): complete; (time) since it finished." These two wordings are fixed. A custom wording applies only while the progression is running.

## Progressions With No End

Some things have a start but no end: a child's age, the years since a war, how long two characters have been married. Tick **No end: count up from the start** under **Ends**. The progression then only tells how much time has passed since it began:

> *Wren's age: 3 years, 2 months.*

A progression with no end:

- Is never complete. Its badge reads **counting up** once it has begun.
- Has no end date, no percentage and no amount. The editor hides **Once it finishes**, the percentage option and **It fills a measurable amount**.
- Tells others the same line, if it is public.
- Works well with **whenever the (unit) count changes**: an age kept in years is then mentioned once a year, on the anniversary.

In a custom wording, `{{elapsed}}`, `{{elapsedWhole}}` and `{{start}}` work as usual. `{{remaining}}`, `{{remainingWhole}}`, `{{end}}`, `{{percent}}` and `{{quantity}}` have nothing to say and come out blank, and the editor shows a red note under the box if you use them. For example:

```
Your daughter Wren is {{elapsedWhole}} old.
```

To give it an end later, untick the box and choose an end date.

## Months and Years

Quilltap counts a month as 30.436875 days and a year as 365.2425 days, which are the average lengths. A progression that began on the 31st does not change month on the 31st. The arithmetic is the same every time and needs no calendar.

## Amounts

If the span fills something, such as a capacitor to one megajoule, a vat to 200 litres or a magazine to 30 rounds, tick **It fills a measurable amount** and fill in:

- **Full amount.** The total.
- **Unit** (up to 16 characters). For example MJ.
- **Decimals.** How many decimal places to show, from 0 to 6.

The report then shows the level next to the percentage, such as "(0.2/1.0 MJ)". Quilltap works out the current amount from the clock. You never store it.

## Custom Wording

Leave **How it's told** blank to use the default wording, which is built from your description, the elapsed and remaining time, the percentage and the amount. When the box is empty it shows faded example text; that text is not saved, and the preview below the box shows the wording that will actually be used. Or write your own sentence (up to 500 characters). For example:

```
{{description}} You are {{elapsedWhole}} along; due in {{remaining}}.
```

| Placeholder | What appears |
|---|---|
| `{{name}}` | The progression's name |
| `{{description}}` | Your description, or nothing |
| `{{elapsed}}` | For example "20 weeks, 3 days" |
| `{{elapsedWhole}}` | For example "20 weeks" |
| `{{remaining}}` | The same, counting down |
| `{{remainingWhole}}` | Whole units only |
| `{{percent}}` | A whole number from 0 to 100 |
| `{{quantity}}` | For example "0.3/1.0 MJ", or nothing |
| `{{start}}` and `{{end}}` | The date, with a time of day when the unit is smaller than a day, in the chat's time zone |
| `{{increment}}` | The unit word, such as "week" |

If you write a placeholder Quilltap does not know, it stays in the sentence exactly as typed. That lets you see which name is wrong. Placeholders need two curly braces on each side. If you write a known name with other brackets, such as `((elapsedWhole))` or `{elapsedWhole}`, it is also shown as typed, and the editor shows a red note under the box saying which one to fix.

## Public or Private

A public progression is part of what other people can learn about the character. A private one is not. Progressions start out public.

A public progression appears for others in plain third-person wording, never your description or custom wording:

> *Pregnancy: 13 weeks, 1 day elapsed, 25 weeks, 6 days remaining.*

It is shown in places where others learn about the character: when the Host introduces a character joining a chat, in the identity card shown to whoever answers a Carina query (an inline question to another character) that this character asked, and when a tool looks up the character. A finished progression set to go quiet drops out of the public view at the same time it stops being reported to the character.

A private progression is reported to the character only. The card shows **private**, and the editor previews both versions.

A pregnancy at six months is obvious to everyone, so public suits it. A curse that lifts at the full moon may be a secret, so make it private.

## On the Homepage

When you rest the pointer on a character's portrait on the [homepage](homepage.md), the card that opens lists up to three of their progressions that are under way: started and not yet ended. Progressions that have not begun and finished ones are left out. Each shows a bar and how far along it is out of its whole length, in whole units of its **Spoken in** unit: a pregnancy kept in weeks shows something like "18/39 weeks", and a wedding kept in days "3/7 days". A unit counts once it has fully passed, and the total is rounded to the nearest whole unit. The one ending soonest comes first. A progression with no end has no bar. It shows only the time since it began, such as "3 years", and is listed after the ones with an end. Private progressions are listed with a lock, because only you see the homepage. Rest the pointer on one to see the line other characters are shown and its start and end dates, or only its start date for one with no end.

## Progressions and Custom Tools

Progressions are stored in the character's `metadata.json` file in their vault (the document store Quilltap keeps for that character). [Custom tools](custom-tools.md) (tools you build in Pascal's Workbench) can read and change them. A tool can:

- **Read one.** For example `progress.cannon.complete` or `progress.cannon.percent`. The other readable fields include `percent`, `elapsedMs`, `remainingMs`, `state`, `started`, `quantity` and `openEnded`. A progression with no end has no `percent`, `remainingMs`, `endTime` or `remaining`.
- **Be hidden until a progression finishes.** A `fire_cannon` tool gated on `progress.cannon.complete` is not offered to the model while the cannon is charging. The model is never told the tool exists, so it cannot ask for it early.
- **Re-arm one.** On a successful roll, a tool can write a new start and end, for example `{{now}}` and `{{now}} + 600000`. The character is told on the next turn.
- **Create one.** Writing to an identifier that does not exist creates a new progression with sensible defaults.
- **Remove one**, when it no longer matters.

The full details are in [Custom Tools](custom-tools.md) and [Pascal's Workbench](pascals-workbench.md).

## What the Model Cannot Do

The model has no tool to start a progression, move an end date or mark one complete. Only you, through the card or the vault file, and the server-side rolls of custom tools can change them. If a model could edit its own countdown, it would end up guessing at the clock again.

There is one exception. A character with **System transparency** on can read and write files in their own vault with the document tools, and `metadata.json` is one of those files. If a progression matters to your story, do not give that character transparency. See [System Transparency](character-system-transparency.md).

## Edit the File by Hand

You can edit progressions directly in `metadata.json`. They are stored under one reserved key, `progressions`. Every other key in the file is yours and is never checked. This is the shape:

```json
{
  "faction": "Ordo Aurum",
  "progressions": {
    "cannon": {
      "name": "Cannon recharge",
      "startTime": "2026-09-08T14:02:10Z",
      "endTime": "2026-09-08T14:12:10Z",
      "timeIncrement": "minute",
      "percentageReport": true,
      "reportFrequency": "turn",
      "quantity": { "total": 1.0, "unit": "MJ", "precision": 1 },
      "onComplete": "once",
      "public": true
    }
  }
}
```

Notes for hand editing:

- `reportFrequency` is `turn`, `increment`, or a number plus `s`, `m`, `h`, `d` or `w` (for example `1h`).
- `onComplete` is `keep` or `once`.
- Leave out `endTime` for a progression with no end. It must then have no `quantity`.
- Times must be in ISO format with a zone: `Z` or an offset such as `+02:00`. A time with no zone is rejected.
- An entry you edit by hand has no `updatedAt`, so the change waits for the normal pace instead of being announced on the next turn. Add an `updatedAt` time if you want it announced at once.
- Point your editor at `/schemas/qtap-progression.schema.json` to check the shape.

An entry that cannot be read is skipped on its own. The other progressions and the character carry on, and the card lists the names of any skipped entries so you can fix them.

## If Something Goes Wrong

**The character never mentions the progression.** Check the badge. A progression that has not begun says "begins in...". A completed one set to **say so once, then go quiet** stops after one mention. Also check **Mentioned**: a slow pace means long stretches of silence.

**The character got the number wrong in their reply.** Quilltap supplies the correct number, but the model may still misquote it. Use a pace of **every turn** for something that matters, and use `{{elapsedWhole}}` or `{{remainingWhole}}` for simpler numbers.

**It was mentioned twice in an hour.** See the note on pace above. A skipped turn can cause one extra mention.

**The save fails.** The end must be after the start, the identifier must be well formed, and the character may carry at most 32.

**The card says some entries could not be read.** Open `metadata.json` in the Scriptorium and correct the named entries. A date without a zone is the usual cause.

**Add Progression is greyed out.** The character is archived, or already has 32.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora/:id?section=details")`

## Related Pages

- [Editing Characters](character-editing.md) — The rest of the character's page
- [Custom Tools](custom-tools.md) — Read and change progressions from a tool
- [Pascal's Workbench](pascals-workbench.md) — Build custom tools
- [Shared Character Vaults](shared-character-vaults.md) — Where a character's `metadata.json` lives
- [System Transparency](character-system-transparency.md) — Why a transparent character can edit their own file
