# L1 — Home: what the census still lists, and why

Each line is one the census prints for L1 (`npx tsx scripts/port-census.ts L1`), with its reason (spec 2 §5.9).

- `string: &middot;` — the string is assembled differently but reads the same on screen: both sides write the entity, but the census decodes an Angular template's text and compares React's as written. `web/src/app/surfaces/home/resume-card.spec.ts`, "says who is in it, where it is filed, how long it runs and where things stand", sees `Alice · The Estate`.
- `string: &rarr;` — the string is assembled differently but reads the same on screen (the same entity difference). `web/src/app/surfaces/home/character-card.spec.ts`, "lists only the progressions under way, soonest end first, the private one locked", sees the arrow between the two dates.
- `string: &rsquo;s page` — the string is assembled differently but reads the same on screen (the same entity difference). `web/src/app/surfaces/home/character-card.spec.ts`, "opens on keyboard focus with the title and the way to the character page, and describes the button", sees `Open Alice’s page`.
- `string: Make a character&rsquo;s acquaintance` — the string is assembled differently but reads the same on screen (the same entity difference). `web/src/app/surfaces/home/characters-section.spec.ts`, "says so when there is no one", sees the sentence.
- `string: View all &rarr;` — the string is assembled differently but reads the same on screen (the same entity difference). `web/src/app/surfaces/home/chats-band.spec.ts`, "gives the newest chat the resume card and lists the rest", sees `View all →`.

## Slots waiting for other lanes

The census does not list these: each component's file is another lane's (spec 3 §4.4). The place of each is marked in the template named.

- The Create Project dialog (`components/projects/CreateProjectDialog.tsx`, L17): `quick-actions-row.ts`. New Project says it is not ported.
- The Concierge's mark (`components/chat/ConciergeMark.tsx`, L5): `resume-card.ts` and `recent-chat-item.ts`, after the message count.
- The group badge (`components/characters/GroupMembershipBadge.tsx`, L10): `character-card.ts`. The "+N" badge is drawn; the first six are not.
- The tag badge (`components/tags/tag-badge.tsx`, L10): `nav-quick-hide-panel.ts`. The tag's name stands there in plain text.
- Quick-hide's state (`components/providers/quick-hide-provider.tsx`, L7): the door is `web/src/app/data/quick-hide.ts`. Until it is provided Home hides nothing, and the Quick-hide panel says it is not ported.
