# L2 — The chat list and New Chat: what the census still lists, and why

Each line is one the census prints for L2 (`npx tsx scripts/port-census.ts L2`), with its reason (spec 2 §5.9).

- `string: @keyframes chatCardHighlight { 0% { opacity: 1; transform: translateX(0); } 50% { opacity: 1; transform: translateX(10px); } 100% { opacity: 0; transform: translateX(10px); } } .chat-card-highlight-arrow { animation: chatCardHighlight 2.5s ease-out forwards; }` — not words but a style sheet, which React writes in a `<style>` in `app/salon/SalonListView.tsx`, so nothing of it reads on screen. The Angular app allows no style in a component (D13), so the same rule is in `app/styles/_app-rules.css`, which both UIs load. What wears it is tested: `web/src/app/surfaces/salon-list/salon-list-view.spec.ts`, "brings an imported chat to view and points at it for a moment".
- `string: Sets how prose, dialogue, and asides are dressed for this conversation. You may change your mind later from the chat&rsquo;s own sidebar.` — the string is assembled differently but reads the same on screen: React writes the apostrophe as the JSX entity `&rsquo;` (`components/new-chat/NewChatForm.tsx`) and the census compares the source text. `web/src/app/surfaces/new-chat/new-chat-modal.spec.ts`, "marks the defaults, and sends a pick", sees "from the chat’s own sidebar".

Not census lines, and left for other lanes (spec 3 §4.4). Each is an empty slot marked in the template where React draws the piece, with what it reads and what it calls:

- In the chat card (`salon-list/chat-card.ts`): the Concierge's mark (`ConciergeMark`, L5).
- In the chat list (`salon-list/salon-list-view.ts`): the SillyTavern import wizard (`ImportWizard`, L12), whose button says it is not ported yet; `importCompleted(chatId)` is what the wizard calls. Quick-hide (L7) provides `ChatVisibility` (`salon-list/chat-visibility.ts`); until then nothing is hidden and "Show Autonomous Rooms" is off.
- In the cast picker (`new-chat/character-picker-panel.ts`) and in the form: the subprompt picker (`SubpromptPicker`, L11).
- In the form (`new-chat/new-chat-form.ts`): the image profile picker (`ImageProfilePicker`, L22), the off-duty hint (`ConciergeOffDutyHint`, L5), the scenario select and its browser (`ScenarioSelect`, `ScenarioBrowserDialog`, `useScenarioRefBody`, L20), the Scenario Builder (`ScenarioBuilderDialog`, L20), whose button says it is not ported yet, the outfit selector (`OutfitSelector`, L13), the date and time card (`TimestampConfigCard`, L23), and the toolbar and source view of the Markdown field (`MarkdownLexicalEditor`, L8), around `qt-rich-editor`.
- The help button beside the page heading ("Help: Chats") is drawn by `qt-page-title` and shows nothing until L31 provides `HelpTopics`.
