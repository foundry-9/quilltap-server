# System Flowcharts

Visual workflow diagrams for the core Quilltap systems: prompt building, memory extraction, scene tracking, story backgrounds, the Concierge content routing layer, the Salon turn pipeline and the context build.

These diagrams use [Mermaid](https://mermaid.js.org/) syntax and render in GitHub, VS Code (with extensions), and most modern documentation tools.

---

## Table of Contents

1. [Initial Chat System Prompt Assembly](#1-initial-chat-system-prompt-assembly)
2. [Subsequent Turn System Prompt Assembly](#2-subsequent-turn-system-prompt-assembly)
3. [Memory Extraction Pipeline](#3-memory-extraction-pipeline)
4. [Scene Tracking Summarizer](#4-scene-tracking-summarizer)
5. [Story Background Generator (The Lantern)](#5-story-background-generator-the-lantern)
6. [The Concierge: Content Routing Overview](#6-the-concierge-content-routing-overview)
7. [Unified Message Lifecycle](#7-unified-message-lifecycle)
8. [Salon Turn Pipeline](#8-salon-turn-pipeline)
9. [Context Build](#9-context-build)
10. [Character Write](#10-character-write)
11. [Casting and the Opening](#11-casting-and-the-opening)

---

## 1. Initial Chat System Prompt Assembly

How the system prompt is constructed for the **first operator message** in a chat with an LLM character. The chat's own first line — the greeting — is a turn too, built the same way with `purpose: 'opening'`; see [§11](#11-casting-and-the-opening).

Key files: `lib/chat/context/system-prompt-builder.ts`, `lib/chat/context-manager.ts`, `lib/services/chat-message/orchestrator.service.ts`, `lib/services/chat-message/context-builder.service.ts`

```mermaid
flowchart TD
    A[User sends first message] --> B[POST /api/v1/messages]
    B --> C["handleSendMessage()<br/><i>orchestrator.service.ts</i>"]
    C --> D["processMessage()<br/>Load chat metadata, resolve character"]

    D --> E{"Multi-character<br/>chat?"}
    E -->|Yes| F[Resolve all participants<br/>with statuses]
    E -->|No| G[Resolve single character]
    F --> H[Resolve user identity / persona]
    G --> H

    H --> I["resolveMessageDangerState()<br/><i>danger-orchestrator.service.ts</i><br/>(see Concierge flowchart)"]
    I --> J["buildMessageContext()<br/><i>context-builder.service.ts</i>"]

    J --> K[Resolve timezone<br/>chat -> user settings -> env -> system]
    K --> L["buildContext()<br/><i>context-manager.ts</i>"]

    L --> SP["buildSystemPrompt()<br/><i>system-prompt-builder.ts</i>"]

    SP --> SP1["1. Character Identity Preamble<br/><i>'You are {char}...'</i>"]
    SP1 --> SP2{"timestampConfig<br/>.autoPrepend?"}
    SP2 -->|Yes| SP2a[2. Inject timestamp]
    SP2 -->|No| SP3
    SP2a --> SP3{"roleplayTemplate<br/>exists?"}
    SP3 -->|Yes| SP3a[3. Roleplay template system prompt]
    SP3 -->|No| SP4
    SP3a --> SP4{"toolInstructions<br/>provided?"}
    SP4 -->|Yes| SP4a[4. Tool instructions]
    SP4 -->|No| SP5
    SP4a --> SP5[5. Project context<br/><i>always on first message</i>]
    SP5 --> SP6[6. Base system prompt<br/><i>selected or default from character</i>]
    SP6 --> SP7{"character<br/>.personality?"}
    SP7 -->|Yes| SP7a[7. Character Personality section]
    SP7 -->|No| SP8
    SP7a --> SP8{"aliases?"}
    SP8 -->|Yes| SP8a[8. Character aliases]
    SP8 -->|No| SP9
    SP8a --> SP9{"pronouns?"}
    SP9 -->|Yes| SP9a[9. Character pronouns]
    SP9 -->|No| SP10
    SP9a --> SP10{"physicalDescriptions?"}
    SP10 -->|Yes| SP10a[10. Physical descriptions]
    SP10 -->|No| SP11
    SP10a --> SP11{"clothingRecords?"}
    SP11 -->|Yes| SP11a[11. Clothing / outfits]
    SP11 -->|No| SP12
    SP11a --> SP12{"scenario<br/>available?"}
    SP12 -->|Yes| SP12a[12. Scenario / setting]
    SP12 -->|No| SP13
    SP12a --> SP13{"exampleDialogues?"}
    SP13 -->|Yes| SP13a[13. Example dialogues]
    SP13 -->|No| SP14
    SP13a --> SP14{"tools available?"}
    SP14 -->|Yes| SP14a[14. Tool reinforcement<br/><i>character-voiced</i>]
    SP14 -->|No| SP15
    SP14a --> SP15{"Multi-char?"}
    SP15 -->|No| SP15a[15. User persona info]
    SP15 -->|Yes| SP15b[15. Multi-character context<br/><i>all participants, statuses</i>]
    SP15a --> SP16
    SP15b --> SP16{"silent mode?"}
    SP16 -->|Yes| SP16a[16. Silent mode instructions]
    SP16 -->|No| SP17
    SP16a --> SP17{"status change<br/>notifications?"}
    SP17 -->|Yes| SP17a[17. Status change notifications]
    SP17 -->|No| SP18
    SP17a --> SP18["18. Identity reinforcement<br/><i>'Respond only as {char}...'</i>"]

    SP18 --> MEM["assembleRecall()<br/><i>lib/memory/recall/assemble.ts</i>"]

    MEM --> MEM1["buildRecallQuery()<br/>distil + embed ONCE"]
    MEM1 --> MEM2["searchRecall()<br/>gather (top-K ∪ probes ∪ window rows ∪ anchors) → hydrate → score → select"]
    MEM2 --> MEM3["frozen archive → recap (chat start) → head → inter-character<br/>a row in at most one pool"]
    MEM3 --> MEM4["render.ts<br/>age · subject · words · keywords — no debug labels"]
    MEM4 --> DELIVER["deliverRecall()<br/>after compression + request assembly:<br/>stamp delivered lines, append ring, debug record"]
    DELIVER --> FMT

    FMT["formatMessagesForProvider()<br/>Provider-specific formatting"]
    FMT --> STREAM["streamMessage()<br/><i>streaming.service.ts</i><br/>Call LLM API"]
    STREAM --> RESP[Stream response to client via SSE]
```

---

## 2. Subsequent Turn System Prompt Assembly

How the system prompt differs on **turns after the first**.

```mermaid
flowchart TD
    A[User sends message N > 1] --> B["processMessage()<br/><i>orchestrator.service.ts</i>"]
    B --> C["resolveMessageDangerState()<br/>(see Concierge flowchart)"]
    C --> D["buildMessageContext()<br/><i>context-builder.service.ts</i>"]

    D --> E{"Compression<br/>enabled & needed?"}
    E -->|Yes| E1["Compress conversation history<br/><i>compression.ts</i><br/>Phase 1: history, Phase 2: memories"]
    E -->|No| F
    E1 --> F

    F --> G["buildSystemPrompt()<br/><i>Same 18-step assembly as initial</i>"]

    G --> DIFF[Key differences from first turn]

    DIFF --> D1["Timestamp: only if autoPrepend=true<br/><i>START_ONLY mode skips after first</i>"]
    DIFF --> D2{"Project context<br/>reinjection interval<br/>reached?"}
    D2 -->|"Yes (every N msgs)"| D2a[Include project context]
    D2 -->|No| D2b[Skip project context]
    DIFF --> D3[No memory recap generated<br/><i>only on first character response</i>]
    DIFF --> D4[Context summary may be<br/>injected if available]

    D1 --> MEM
    D2a --> MEM
    D2b --> MEM
    D3 --> MEM
    D4 --> MEM

    MEM["assembleRecall()<br/>one query, one embedding"]
    MEM --> INJ["Recall rides the trailing sections<br/>of the new user message"]
    INJ --> SUM["Rolling summary rides as a<br/>Librarian whisper in the history;<br/>rows it absorbed are dropped"]
    SUM --> CONV

    CONV[Attach conversation messages<br/><i>recent kept verbatim,<br/>older may be compressed</i>]
    CONV --> FMT["formatMessagesForProvider()"]
    FMT --> STREAM["streamMessage() -> LLM API"]
    STREAM --> RESP[Stream response via SSE]
```

---

## 3. Memory Extraction Pipeline

From chat messages landing in the database through extraction, gating, reinforcement, and storage.

Key files: `lib/services/chat-message/memory-trigger.service.ts`, `lib/memory/extraction/`, `lib/memory/admission/`, `lib/memory/scoring/`

```mermaid
flowchart TD
    subgraph Trigger["Units of work"]
        A[Turn closes, or a chain ends with a line<br/>not yet covered / autonomous speaker finishes] --> B["triggerTurnMemoryExtraction()<br/><i>memory-trigger.service.ts</i>"]
        B --> E["enqueueMemoryExtraction()<br/>MEMORY_EXTRACTION pass: 'turn'"]
        CA[Carina answer posted] --> CE["CARINA_MEMORY_EXTRACTION"]
        FO[Context summary folds] --> FX["generateContextSummary()<br/><i>context-summary.ts</i>"]
        SW[Daily sweep / regenerate] --> CU["MEMORY_EXTRACTION pass: 'other-fold' / 'episode-fold'<br/><i>maintenance/fold-catchup.ts</i>"]
    end

    subgraph Context["One context per unit of work"]
        E --> CTX["buildExtractionContext()<br/><i>extraction/context.ts</i><br/>cast, project, route, clock, settings,<br/>rate limiter, cursors — read once"]
        CE --> CTX
        FX --> CTX
        CU --> CTX
    end

    subgraph Extract["Passes (runPass, extraction/run.ts)"]
        CTX --> P1["self-turn<br/>one call per slice"]
        CTX --> P2["other-turn<br/>one call per observer<br/>(mode turn / hybrid)"]
        CTX --> P3["other-fold<br/>per observer per 60-message slice<br/>cursor advanced per slice"]
        CTX --> P4["episode-fold<br/>per slice, for every present character"]
        P1 --> PARSE["parse → cap (passCap + event slot)<br/>→ hybrid / rate-limit floor<br/><i>extraction/parse.ts, rate-limit.ts</i>"]
        P2 --> PARSE
        P3 --> PARSE
        P4 --> PARSE
    end

    subgraph Gate["Admission (prepareCandidate for the whole window, then admitPreparedCandidate)"]
        PARSE --> CAND["For each MemoryCandidate:<br/>name-presence + episodic anchor safety nets<br/><i>admission/prepare.ts</i>"]
        CAND --> EMB["Embed (one retry). Permanent or not set up: that candidate is dropped.<br/>Passing: nothing from the window is admitted<br/>(a last attempt keeps what was embedded)<br/><i>caller's process — the job child for extraction</i>"]
        EMB --> RPC["admitMemory host-RPC → parent<br/><i>admitPrepared, admission/admit.ts</i>"]
        RPC --> SIM["gatherNeighbours: top 5 live rows, both tiers;<br/>superseded members → their digest<br/><i>admission/neighbours.ts</i>"]
        SIM --> THRESH{"decideAdmission (pure)<br/>closest eligible neighbour?"}

        THRESH -->|">= 0.90 same subject/kind/occasion"| ABSORB
        THRESH -->|"0.85 - 0.90 same subject/kind/occasion,<br/>and no new detail from another line (mayTakeIn)"| REINFORCE
        THRESH -->|"cold, not superseded"| PROMOTE
        THRESH -->|"0.70 - 0.85, or close but ineligible<br/>(another line's new details included)"| RELATED
        THRESH -->|"< 0.70"| INSERT
    end

    subgraph Actions["Admission Actions (parent, real rows)"]
        ABSORB["absorb<br/>incrementReinforcement(1) only"] --> DONE
        PROMOTE["promote-and-reinforce<br/>memoryIndex.setTier(hot)"] --> REINFORCE
        REINFORCE["reinforce<br/><i>foldInto → applyFold</i>"]
        REINFORCE --> R3["extractNovelDetails()<br/><i>Regex-based, no LLM</i>"]
        R3 --> R5["appendReinforcementFootnotes (delta, cap 8)"]
        R5 --> R7["incrementReinforcement(by)<br/>reinforcedImportance = min(1, i + log2(n) * 0.05)"]
        R7 --> R8[Re-embed through memoryIndex if the embedded text changed]
        R8 --> DONE

        RELATED["insert-linked"]
        RELATED --> REL1[Create new memory with its embedding]
        REL1 --> REL2[addRelatedMemoryIds on both sides]
        REL2 --> DONE

        INSERT["insert"]
        INSERT --> INS1[Create new memory record with its embedding]
        INS1 --> INS2[memoryIndex.indexInserted]
        INS2 --> DONE
    end

    subgraph Weight["Time-Decay Weighting (at retrieval)"]
        DONE[Memory stored] --> W1["Memory retrieval request"]
        W1 --> W2["daysOld = now - max(createdAt, lastReinforcedAt)"]
        W2 --> W3["timeDecay = 0.5 ^ (daysOld / 30)<br/><i>Half-life: 30 days</i>"]
        W3 --> W4["salience = reinforcedImportance * timeDecay<br/><i>no floor; lib/memory/scoring</i>"]
    end

    subgraph Result["Return to Caller"]
        W4 --> RES["MemoryProcessingResult<br/>memoryIds[], reinforcedMemoryIds[],<br/>relatedMemoryIds[], tokenUsage, debugLogs"]
        RES --> STORE["Debug logs stored on<br/>source message in DB"]
    end
```

---

## 4. Scene Tracking Summarizer

Two related subsystems: the **context summary** (running narrative) and the **scene state tracker** (structured snapshot of the current scene).

Key files: `lib/chat/context-summary.ts`, `lib/background-jobs/handlers/context-summary.ts`, `lib/background-jobs/handlers/scene-state-tracking.ts`, `lib/memory/cheap-llm-tasks/image-scene-tasks.ts`

```mermaid
flowchart TD
    subgraph Trigger["Post-Message Triggers"]
        A[Assistant message finalized] --> B["Message Finalizer<br/><i>message-finalizer.service.ts</i>"]
        B --> C["triggerContextSummaryCheck()"]
        B --> D["triggerSceneStateTracking()"]
    end

    subgraph CtxSummary["Context Summary Pipeline"]
        C --> CS1{"At title<br/>checkpoint?<br/><i>Interchanges: 2,3,5,7,10,<br/>then every 10</i>"}
        CS1 -->|No| CS_SKIP[Skip summary update]
        CS1 -->|Yes| CS2["Enqueue CONTEXT_SUMMARY job"]
        CS2 --> CS3["Handler: context-summary.ts"]
        CS3 --> CS4[Get existing summary +<br/>new messages since last check]
        CS4 --> CS5["updateContextSummary()<br/><i>chat-tasks.ts</i><br/>Cheap LLM call"]
        CS5 --> CS6["System prompt:<br/>'Update running summary...'<br/>Input: current summary + new messages<br/>Output: < 300 words, 3rd person, past tense"]
        CS6 --> CS7[Save to chat.contextSummary]
        CS7 --> CS8[Update lastRenameCheckInterchange]
        CS8 --> CS9["Chain: title update job"]
        CS8 --> CS10["Chain: CHAT_DANGER_CLASSIFICATION job<br/><i>only when summaryClassification is on (opt-in)</i>"]
    end

    subgraph SceneState["Scene State Tracking Pipeline"]
        D --> SS1["Enqueue SCENE_STATE_TRACKING job"]
        SS1 --> SS2["Handler: scene-state-tracking.ts"]
        SS2 --> SS3{"isDangerousChat?"}
        SS3 -->|Yes| SS3a["Route to uncensored<br/>cheap LLM provider<br/>(see Concierge)"]
        SS3 -->|No| SS4
        SS3a --> SS4

        SS4 --> SS5{"First turn<br/>or subsequent?"}
        SS5 -->|First| SS6[Load last 20 messages +<br/>character baselines +<br/>scenario context]
        SS5 -->|Subsequent| SS7[Load messages since last update<br/>+ 2-message overlap +<br/>previous scene state JSON]

        SS6 --> SS8{"contextSummary<br/>available?"}
        SS7 --> SS8
        SS8 -->|Yes| SS8a["Include 'Story so far: {summary}'"]
        SS8 -->|No| SS9
        SS8a --> SS9

        SS9 --> SS10["updateSceneState()<br/><i>image-scene-tasks.ts</i><br/>Cheap LLM call"]
        SS10 --> SS11["Output JSON:<br/>{location, characters[{id, name,<br/>action, appearance, clothing}],<br/>updatedAt, messageCount}"]
        SS11 --> SS12[Save to chat.sceneState]
    end

    subgraph Usage["How These Are Used"]
        CS7 --> U1["Context building:<br/>Injected between system prompt<br/>and conversation as compressed history"]
        CS7 --> U2["Title generation:<br/>Literary title from summary"]
        CS7 --> U3["Scene state tracking:<br/>Provides narrative context"]
        SS12 --> U4["Story background generation:<br/>Scene context without extra LLM call"]
        SS12 --> U5["Appearance resolution:<br/>Current clothing/appearance state"]
    end
```

---

## 5. Story Background Generator (The Lantern)

Key files: `lib/background-jobs/handlers/story-background.ts`, `lib/background-jobs/handlers/title-update.ts`, `lib/memory/cheap-llm-tasks/image-scene-tasks.ts`, `lib/image-gen/appearance-resolution.ts`

```mermaid
flowchart TD
    subgraph Triggers["Trigger Points"]
        T1["Title auto-update completes<br/><i>title-update.ts</i>"] --> T1a["queueStoryBackgroundIfEnabled()"]
        T2["Manual: POST /api/v1/chats/[id]<br/>?action=regenerate-background"] --> T2a["handleRegenerateBackground()"]
    end

    subgraph Check["Pre-Checks"]
        T1a --> CHK
        T2a --> CHK
        CHK{"Story backgrounds<br/>enabled?"}
        CHK -->|No| STOP[No-op]
        CHK -->|Yes| CHK2{"Image profile<br/>available with<br/>valid API key?"}
        CHK2 -->|No| STOP
        CHK2 -->|Yes| ENQ["enqueueStoryBackgroundGeneration()<br/><i>queue-service.ts</i><br/>Deduplicates: reuses pending job"]
    end

    subgraph JobProc["Background Job Processing"]
        ENQ --> PROC["Job Processor claims job<br/><i>processor.ts</i>"]
        PROC --> HANDLER["handleStoryBackgroundGeneration()<br/><i>story-background.ts</i>"]
    end

    subgraph Context["Context Gathering"]
        HANDLER --> LOAD[Load chat, characters,<br/>image profile, chat settings]
        LOAD --> DANGER{"isDangerousChat?"}
        DANGER -->|Yes| DANGER1["Use uncensored cheap LLM<br/>(see Concierge)"]
        DANGER -->|No| SCENE
        DANGER1 --> SCENE

        SCENE --> SCENE1{"Fresh scene state?<br/><i>within 5 messages</i>"}
        SCENE1 -->|Yes| SCENE2[Use scene state directly<br/><i>Skip LLM call</i>]
        SCENE1 -->|No| SCENE3["deriveSceneContext()<br/><i>image-scene-tasks.ts</i><br/>Cheap LLM: analyze last 20 msgs<br/>-> 1-3 sentence atmospheric desc"]
    end

    subgraph Appearance["Character Appearance Resolution"]
        SCENE2 --> APP
        SCENE3 --> APP

        APP["resolveCharacterAppearances()<br/><i>appearance-resolution.ts</i>"]
        APP --> APP1{"Scene state has<br/>appearance data?"}
        APP1 -->|Yes| APP2[Use scene state appearance<br/><i>Skip LLM call</i>]
        APP1 -->|No| APP3["resolveAppearance()<br/>Cheap LLM task"]

        APP3 --> APP4{"Content refusal?"}
        APP4 -->|Yes| APP5[Retry with uncensored provider]
        APP4 -->|No| APP6
        APP5 --> APP6

        APP2 --> SAN
        APP6 --> SAN
        SAN{"Needs sanitization<br/>for image provider?"}
        SAN -->|Yes| SAN1["sanitizeAppearancesIfNeeded()<br/><i>Make safe for image API</i>"]
        SAN -->|No| CRAFT
        SAN1 --> CRAFT
    end

    subgraph Generate["Image Generation"]
        CRAFT["craftStoryBackgroundPrompt()<br/><i>image-scene-tasks.ts</i><br/>Cheap LLM: scene + characters<br/>-> atmospheric landscape prompt"]
        CRAFT --> PROV["Create image provider instance"]
        PROV --> GEN["provider.generateImage()<br/>1792x1024, quality=hd, style=natural"]
        GEN --> SAVE
    end

    subgraph Store["Storage & Display"]
        SAVE[Upload to file storage<br/>in /story-backgrounds/ folder]
        SAVE --> META[Create file metadata record<br/>SHA256 hash, dimensions, MIME type,<br/>generation prompt, linked to chat + characters]
        META --> UPD1["Update chat:<br/>storyBackgroundImageId,<br/>lastBackgroundGeneratedAt"]
        UPD1 --> UPD2{"Project with<br/>latest_chat mode?"}
        UPD2 -->|Yes| UPD3[Update project reference]
        UPD2 -->|No| DONE[Complete]
        UPD3 --> DONE
    end

    subgraph Display["Display Modes (Project Level)"]
        DONE --> DM{"backgroundDisplayMode"}
        DM -->|theme| DM1[No background, theme colors]
        DM -->|latest_chat| DM4[Most recent chat's<br/>AI-generated image]
    end
```

---

## 6. The Concierge: Content Routing Overview

How the Concierge intercepts, classifies, and optionally reroutes content across all subsystems.

Key files: `lib/services/chat-message/danger-orchestrator.service.ts`, `lib/services/dangerous-content/gatekeeper.service.ts`, `lib/services/dangerous-content/provider-routing.service.ts`

```mermaid
flowchart TD
    subgraph Policy["Concierge policy (resolveConciergeSettings)"]
        M1["Off duty (conciergeSettings.enabled = false):<br/>no failover, no pre-screen, no auto-switch"]
        M2["On duty, Moderated chat: failover on refusal;<br/>pre-screen below only if preScreen.enabled (opt-in)"]
        M3["On duty, Unmoderated chat: routeDirect<br/>(uncensored desk, no classification)"]
        M4["Locked chat: ordinary providers only"]
    end

    subgraph Classification["Content Classification"]
        MSG["Content to classify<br/><i>User message, image prompt,<br/>or chat summary</i>"]
        MSG --> MOD{"Moderation provider<br/>with a key?"}
        MOD -->|Yes| CLS["1. Moderation provider<br/><i>free ones first</i>"]
        MOD -->|No| LLM["2. Fallback: cheap LLM"]
        CLS --> CACHE{"Scores remembered for this text,<br/>instructions and classifier?<br/><i>5-min TTL, 200-item LRU</i>"}
        LLM --> CACHE
        CACHE -->|Yes| RESULT
        CACHE -->|No| ASK[Ask the classifier]
        ASK -->|A verdict: scores remembered| RESULT
        ASK -->|Failed, cut off, refused, unreadable| UNKNOWN["unknown: never remembered.<br/>A turn or picture goes on unflagged;<br/>the chat job stores nothing and is retried"]

        RESULT["Threshold applied:<br/>clear or flagged<br/>categories: nsfw, violence, hate_speech,<br/>self_harm, illegal_activity, disturbing<br/>scores: 0-1 per category"]
    end

    subgraph Routing["Provider Routing (pre-screen flag)"]
        RESULT --> ROUTE{"flagged<br/>AND failoverAllowed?"}
        ROUTE -->|No| ORIG[Use original provider]
        ROUTE -->|Yes| R1{"Explicit uncensored<br/>profile configured?"}
        R1 -->|Yes| R2[Use configured uncensored profile]
        R1 -->|No| R3["Scan profiles for<br/>isDangerousCompatible = true"]
        R3 --> R4{"Found?"}
        R4 -->|Yes| R5[Use compatible profile]
        R4 -->|No| R6["Fail-open:<br/>Use original profile<br/><i>Never blocks</i>"]
    end

    subgraph Flags["Message Flagging"]
        RESULT --> FLAG["Attach DangerFlags to message:<br/>category, score,<br/>wasRerouted, reroutedProvider"]
        FLAG --> DISPLAY{"displayMode?"}
        DISPLAY -->|SHOW| SHOW[Full content + warning badges]
        DISPLAY -->|BLUR| BLUR[Blurred/obscured content]
        DISPLAY -->|COLLAPSE| COLLAPSE[Hidden, expandable]
    end

    subgraph ChatLevel["Chat-Level Classification"]
        FLAG --> STICKY["Chat danger classification<br/><i>chat-danger-classification.ts</i>"]
        STICKY --> STICKY1{"Already marked<br/>isDangerousChat?"}
        STICKY1 -->|Yes| STICKY2["Sticky: never re-checks<br/><i>Once dangerous, always dangerous</i>"]
        STICKY1 -->|No| STICKY3[Classify from context summary<br/>+ recent messages]
        STICKY3 --> STICKY4[Update: isDangerousChat,<br/>dangerScore, dangerCategories]
    end

    subgraph Background["Scheduled Background Scans"]
        BG["Scheduled danger scan<br/><i>Every 10 minutes</i>"]
        BG --> BG1{"Any user opted into<br/>preScreen.summaryClassification?"}
        BG1 -->|No| BG2[Skip]
        BG1 -->|Yes| BG3[Find unclassified chats that are due<br/><i>a failing chat waits longer each time</i>]
        BG3 --> BG4["Enqueue CHAT_DANGER_CLASSIFICATION<br/>jobs for each"]
        BG1 -->|Yes| BG5["Move chats judged dangerous and still Moderated<br/>to Unmoderated, from the stored verdict"]
    end
```

### Concierge Integration Points Across Systems

```mermaid
flowchart LR
    subgraph Chat["Chat Message Flow"]
        CM1[User message] --> CM2["resolveMessageDangerState()"]
        CM2 --> CM3{"Dangerous?"}
        CM3 -->|"Yes + AUTO_ROUTE"| CM4[Reroute to<br/>uncensored LLM]
        CM3 -->|No / DETECT_ONLY| CM5[Use original LLM]
        CM4 --> CM6[Stream response]
        CM5 --> CM6
    end

    subgraph Memory["Memory Extraction"]
        ME1["Chat marked<br/>isDangerousChat"] --> ME2["Uses uncensored<br/>cheap LLM selection"]
        ME2 --> ME3[Extracts memories<br/>without content refusals]
    end

    subgraph Scene["Scene State Tracking"]
        SC1["Chat marked<br/>isDangerousChat"] --> SC2["Routes to uncensored<br/>cheap LLM"]
        SC2 --> SC3[Tracks scene state<br/>including explicit content]
    end

    subgraph Background["Story Backgrounds"]
        BG1["Chat marked<br/>isDangerousChat"] --> BG2["Uses uncensored<br/>cheap LLM for context"]
        BG2 --> BG3["Appearance resolution:<br/>retry with uncensored<br/>on content refusal"]
        BG3 --> BG4["sanitizeAppearancesIfNeeded()<br/>before sending to<br/>image provider"]
    end

    subgraph Image["Image Generation (Tools)"]
        IG1[User image prompt] --> IG2["Classify prompt"]
        IG2 --> IG3{"Dangerous?"}
        IG3 -->|"Yes + AUTO_ROUTE"| IG4["Route to uncensored<br/>image provider"]
        IG3 -->|No| IG5[Use original provider]
        IG4 --> IG6[Generate image]
        IG5 --> IG6
    end
```

---

## 7. Unified Message Lifecycle

End-to-end view of what happens when a user sends a message, showing how all systems interconnect.

```mermaid
flowchart TD
    USER[User sends message] --> API["POST /api/v1/messages"]
    API --> ORCH["handleSendMessage()<br/><i>orchestrator.service.ts</i>"]

    ORCH --> LOAD[Load chat, character(s),<br/>connection profile, settings]

    LOAD --> CONCIERGE["THE CONCIERGE<br/>resolveMessageDangerState()"]

    CONCIERGE --> CONCIERGE1{"Danger mode<br/>enabled?"}
    CONCIERGE1 -->|OFF| BUILD
    CONCIERGE1 -->|"DETECT_ONLY /<br/>AUTO_ROUTE"| CONCIERGE2[Classify content]
    CONCIERGE2 --> CONCIERGE3{"Dangerous +<br/>AUTO_ROUTE?"}
    CONCIERGE3 -->|Yes| CONCIERGE4["Switch to uncensored<br/>provider + API key"]
    CONCIERGE3 -->|No| BUILD
    CONCIERGE4 --> BUILD

    BUILD["BUILD SYSTEM PROMPT<br/><i>system-prompt-builder.ts</i><br/>18-component assembly"]
    BUILD --> MEMORIES["INJECT MEMORIES<br/>Semantic search + weight ranking<br/>+ memory recap (if first msg)"]
    MEMORIES --> SUMMARY{"Context summary<br/>available?"}
    SUMMARY -->|Yes| SUM1[Inject compressed history]
    SUMMARY -->|No| CONV
    SUM1 --> CONV
    CONV[Attach conversation messages]
    CONV --> FORMAT["Format for provider"]
    FORMAT --> STREAM["STREAM TO LLM<br/><i>streaming.service.ts</i>"]

    STREAM --> RESPONSE[Receive streamed response]
    RESPONSE --> SAVE[Save assistant message<br/><i>the user post was recorded<br/>before the call</i>]

    SAVE --> FINAL["MESSAGE FINALIZER<br/><i>message-finalizer.service.ts</i>"]

    FINAL --> POST1["MEMORY EXTRACTION<br/><i>Async fire-and-forget</i>"]
    FINAL --> POST2["CONTEXT SUMMARY CHECK<br/><i>At title checkpoints</i>"]
    FINAL --> POST3["SCENE STATE TRACKING<br/><i>Background job</i>"]
    FINAL --> POST4["DANGER CLASSIFICATION<br/><i>Chat-level, if enabled</i>"]

    POST1 --> MEM_PIPE["Extract user + character memories<br/>Gate: reinforce / relate / insert<br/>Store with embeddings"]

    POST2 --> SUM_PIPE["Update running summary<br/>-> Chain: title update<br/>-> Chain: danger recheck"]

    SUM_PIPE --> TITLE{"Title updated?"}
    TITLE -->|Yes| LANTERN

    POST3 --> SCENE_PIPE["Update scene state JSON<br/>(location, characters,<br/>actions, appearance, clothing)"]

    LANTERN["THE LANTERN<br/><i>Story Background Generator</i>"]
    LANTERN --> LANTERN1["Gather scene context<br/>(from scene state or LLM)"]
    LANTERN1 --> LANTERN2["Resolve character appearances<br/>(from scene state or LLM)"]
    LANTERN2 --> LANTERN3["Craft image prompt<br/>(cheap LLM)"]
    LANTERN3 --> LANTERN4["Generate image<br/>1792x1024 landscape"]
    LANTERN4 --> LANTERN5["Save + update chat/project<br/>background references"]

    POST4 --> DANGER_PIPE["Classify chat from summary<br/>Sticky: once dangerous,<br/>always dangerous"]

    style CONCIERGE fill:#f9d71c,stroke:#333,color:#333
    style BUILD fill:#4a9eff,stroke:#333,color:#fff
    style MEM_PIPE fill:#50c878,stroke:#333,color:#fff
    style SUM_PIPE fill:#da70d6,stroke:#333,color:#fff
    style SCENE_PIPE fill:#ff7f50,stroke:#333,color:#fff
    style LANTERN fill:#87ceeb,stroke:#333,color:#333
    style DANGER_PIPE fill:#f9d71c,stroke:#333,color:#333
```

---

## 8. Salon Turn Pipeline

How one character's turn is built and run inside `processMessage()` (`orchestrator.service.ts`). Each phase is its own module under `lib/services/chat-message/`; the orchestrator calls them in order. The stream around them (turn control, keep-alives, the error frame) is `openTurnStream()` in `turn-stream.ts`, and the chain after the first turn is `executeTurnChain()` in `turn-orchestrator.service.ts`.

```mermaid
flowchart TD
    START["processMessage()"] --> HOLD["1. HOLD<br/>resolveTurnHold()<br/><i>turn-holds.service.ts</i>"]
    HOLD --> FAIR{"Fair-rotation check<br/>qualifies?"}
    FAIR -->|"next seat is another<br/>user-driven seat"| FAIRPAUSE["maybePauseForUserSeatTurn()<br/>record post, point the floor<br/>at that seat"]
    FAIR -->|no| PREP
    FAIRPAUSE --> DONE1([return: no reply])

    PREP["2. PREPARE<br/>responder, API key, identity, agent mode,<br/>compression, cheap LLM, Concierge,<br/>cast, skip offer, raised hand, Prospero<br/><i>turn-preparation.service.ts</i>"]
    PREP --> RECORD["3. RECORD<br/>recordOperatorPost()<br/>staged tools, dice, USER row, links,<br/>Librarian, danger flags, Pascal, Carina<br/><i>operator-post.service.ts</i>"]
    RECORD --> HELD{"Held<br/>(paused / storyteller)?"}
    HELD -->|yes| FINISH["finishHeldPost()"] --> DONE2([return: no reply])
    HELD -->|no| TOOLS["4. TOOLS<br/>resolveTurnToolSlate()<br/>build, effect ceiling, tool mode,<br/>instructions, stop sequences<br/><i>turn-tools.service.ts</i>"]
    TOOLS --> CONTEXT["5. CONTEXT<br/>runPreContextPreCompute() + buildMessageContext()<br/>then spliceTurnExtras()"]
    CONTEXT --> SHORT{"Courier or<br/>storyteller bid?"}
    SHORT -->|Courier| COURIER["dispatchCourierTransport()"]
    SHORT -->|bid| BID["callForBid()"]
    SHORT -->|no| GEN["6. GENERATE<br/>runPrimaryStream() → runNativeToolLoop()<br/>→ runTurnTextToolPasses()<br/>→ attemptEmptyResponseRecovery()"]
    GEN --> SETTLE["7. SETTLE<br/>settleTurn() / resolveTurnOutcome()<br/><i>turn-outcome.service.ts</i>"]
    SETTLE --> OUT{"outcome"}
    OUT -->|reply| FINAL["finalizeMessageResponse()"]
    OUT -->|tools-only| TOOLSAVE["save tool rows"]
    OUT -->|pass| PASS["Host pass note,<br/>cycle advances"]
    OUT -->|bare-yield| YIELD["Host yield note,<br/>chain stops"]
    OUT -->|"stopped / empty"| QUIET["done event only"]
```

Every path that records an operator post — an answered turn, a paused chat, a storyteller round, the fair-rotation pause — goes through `recordOperatorPost()`, so a held post is the same post an answered one is.

A chat's greeting runs this same pipeline as a continue-mode turn with `purpose: 'opening'` (no operator post to record): the Core whisper is offered, the skip is withheld, the recap pool runs, the opening note trails the context, and a character with a scripted `firstMessage` skips GENERATE and is closed by `finalizeScriptedOpener()` — the same tail as `finalizeMessageResponse()`. See [§11](#11-casting-and-the-opening).

---

## 9. Context Build

How `buildContext()` (`lib/chat/context-manager.ts`) assembles one turn's messages. Each phase is a module under `lib/chat/context/`; `buildContext` calls them in order. The whispers post to the transcript in the order shown; the request's message order is set separately by `buildLeadingSystemBlocks()`, `historyContextMessages()` and `composeTrailingMessage()`. History is chosen last, so every other part of the request is measured first (bug 263).

```mermaid
flowchart TD
    START["buildContext()"] --> TX["createTurnTranscript()<br/>one pre-turn read of the chat's events,<br/>shared by the gates, cadences and ledger"]
    TX --> TIME["resolveAnnouncedTime()<br/>timestamp gate, one clock value"]
    TIME --> SYS["1. buildTurnSystemPrompt()<br/>compiled stack, subprompts, Taboo,<br/>standing instructions<br/><i>turn-system-prompt.ts</i>"]
    SYS --> COMP["2. compressTurnHistory()<br/>budget gate → cached or sync summary<br/>→ system block 3 + windowStart<br/><i>turn-compression.ts</i>"]
    COMP --> SCENE["3. buildTurnSceneState()<br/>stored scene + live wardrobe<br/>+ per-recipient cache<br/><i>turn-scene-state.ts</i>"]
    SCENE --> RECALL["4. assembleTurnRecall() ∥ retrieveTurnKnowledge()<br/>→ compressTurnMemories()<br/><i>turn-recall.ts</i>"]
    RECALL --> WHISPER["5. Staff whispers<br/>postTurnTimestamp → offerCoreWhisper<br/>→ postCommonplaceWhispers (+ scene commit, sweep)<br/>→ announceTurnMail<br/><i>turn-whispers.ts</i>"]
    WHISPER --> TRAIL["6. Trailing sections, read in parallel<br/>progressions ∥ Inventory ∥ referent ledger<br/>+ closing echo ∥ inform block ∥ established-fact reminder ∥ whisper-reply note; turn notes<br/><i>turn-trailing.ts, inform-block.ts, established-fact-reminder.ts, whisper-privacy.ts</i>"]
    TRAIL --> MEASURE["countMessagesTokens() over blocks 1–3,<br/>timestamp line, trailing message<br/>(scene note over the candidate rows)<br/>+ reservedOutgoingTokens"]
    MEASURE --> HIST["7. turnHistoryRows() → packTurnHistory()<br/>window cut (both chat shapes),<br/>summary anchors, pack to what is left<br/><i>turn-history.ts</i>"]
    HIST --> ASM["buildLeadingSystemBlocks()<br/>+ historyContextMessages()<br/>+ timestamp line + trailing message"]
    ASM --> DELIVER["8. deliverRecall()<br/>stamp delivered lines, ring, debug log<br/><i>skipped for a storyteller bid</i>"]
    DELIVER --> DONE([BuiltContext])
```

Snapshot whispers (the Commonplace Book's per-turn whisper, Aurora's Core whisper, the fold-posted relevant-conversations list) replace a recipient's earlier ones through `sweepPriorWhispers()` (`lib/chat/whisper-sweep.ts`) once the fresh one is posted, reading the chat fresh so a whisper from an overlapping build is swept too.

---

## 10. Character Write

How a change to a character reaches its row and its vault. A character is one slim `characters` row plus one vault; `CharactersRepository` is a binding of `AbstractStoreBackedRepository` (`lib/database/repositories/store-backed.repository.ts`, binding `lib/characters/vault/binding.ts`), and which field lives in which vault file is `CHARACTER_VAULT_LAYOUT` (`lib/characters/vault/layout.ts`). Prompts and scenarios never ride `update()`; they are written one file each.

```mermaid
flowchart TD
    PUT["PUT /api/v1/characters/[id]<br/>strict schema derived from the entity<br/><i>lib/characters/api-schemas.ts</i>"] --> DEF{"defaultSystemPromptId?"}
    DEF -->|routed| SETDEF["setDefaultSystemPrompt()<br/>flags + column together"]
    PUT --> UPD["repository.update(id, patch)"]
    META["PUT ?action=patch-metadata<br/>{ set, unset }"] --> PATCH["patchMetadata()<br/>merged under the character's write chain"] --> UPD
    UPD --> RAW["readForUpdate() — one strict read,<br/>the row as stored"]
    RAW --> GUARD["guardUpdate()<br/>archive tombstone; refuses<br/>systemPrompts / scenarios"]
    GUARD --> MERGE["mergeForUpdate()<br/>the merged row must be valid,<br/>or nothing is written"]
    MERGE --> ROUTE["applyDocumentStoreWriteOverlay()<br/>each layout entry the patch touches<br/>renders its file(s)<br/><i>lib/characters/vault/write.ts</i>"]
    ROUTE --> PROPS["properties.json<br/>read-modify-write, strict:<br/>invalid file → throw, never seed over it"]
    ROUTE --> MD["identity / description / manifesto /<br/>personality / example-dialogues .md"]
    ROUTE --> PHYS["physical-description.md + physical-prompts.json<br/>null = Clear (humanoid kept)"]
    ROUTE --> MJ["metadata.json (whole object)"]
    ROUTE --> ROW["_update(): row schema only →<br/>no managed field can reach $set"]
    ROW --> HOOK["afterRename() → store-name reconcile"]
    HOOK --> HYD["applyDocumentStoreOverlayOne()<br/>fold over the layout table<br/><i>lib/characters/vault/hydrate.ts</i>"]
    HYD --> RT["publishRealtime('characters', id)"]

    ITEM["/prompts, /scenarios routes"] --> OPS["addSystemPrompt / updateSystemPrompt / …<br/>raw row + folder listing, archive guard"]
    OPS --> ONE["one file, found by frontmatter id:<br/>write · rename via renameDocument + sweep · delete<br/><i>lib/characters/vault/items.ts</i>"]
    OPS --> COL["defaultSystemPromptId kept in step"]
    ONE --> RT
```

Create is the base's `create()`: write the row, `provisionOfficialStore()` (the binding's `ensureCharacterVault(…, { adopt: false })` scaffolds a fresh vault, then `writeCharacterVaultManagedFields()` projects the in-memory character), `afterCreate()` reconciles store names. The startup heal and `?action=repair-vault` seed only an absent `properties.json` / `metadata.json`; a present file is never rewritten (#148).

---

## 11. Casting and the Opening

How a chat comes to be: a quick, model-free **cast**, then an **opening** run on whatever first needs the chat opened.

```mermaid
flowchart TD
    POST["POST /api/v1/chats"] --> CAST["castChat()<br/><i>lib/chat/opening/cast.ts</i>"]
    CAST --> DEF["resolveCastingDefaults()<br/>title, timestamp, image profile, template,<br/>tools, avatars, Concierge, scenario, outfit modes<br/><i>defaults.ts</i>"]
    DEF --> ROW["chats.create() + setOpeningState('pending', plan)"]
    ROW --> CON["applyRequestedConciergeState()<br/><i>concierge.ts</i>"]
    CON --> CONT{"continuation?"}
    CONT -->|yes| BACK["applyChatContinuation()"] --> R201
    BACK -->|"chat deleted meanwhile"| R404(["404"])
    CONT -->|no| R201(["201 { chat, openingState: 'pending' }"])

    SALON["Salon opens a chat not 'done'<br/>POST …/messages { continueMode, opening }"] --> RUN
    ACTION["POST …?action=open"] --> RUN
    AUTO["beginAutonomousRun()"] --> RUN
    RUN["runOpening()<br/>under the stream's turn control;<br/>resumes after openingPhase<br/><i>run.ts</i>"] --> P1["stacks"] --> P2["prospero<br/>briefing + per-seat whispers"] --> P3["host-scenario"] --> P4["host-user-character"]
    P4 --> P5["arrivals — seatArrivals()<br/>outfit → inventory → stack → Host welcome<br/>→ Aurora whisper → avatar<br/><i>arrival.ts</i>"]
    P5 --> FLAV{"flavour"}
    FLAV -->|salon| GREET["greeting: processMessage()<br/>purpose 'opening' (see §8)"]
    FLAV -->|continuation| DONE
    FLAV -->|autonomous| DONEA["mark 'done'"] --> START["autonomous-start<br/>(ad hoc, opened for its own sake)"]
    GREET --> DONE["setOpeningState('done')<br/>publishRealtime('chats')"]
```

Every phase narrates through a `GreenRoomNarrator` (`narrator.ts`) — `greenRoom` stream frames in the Salon (`narrator-frames.ts`), silence elsewhere. A seat added or merged mid-chat arrives through the same `seatArrival()`.

---

## File Reference Index

| System | Key Files |
|--------|-----------|
| **System Prompt** | `lib/chat/context/system-prompt-builder.ts`, `lib/chat/context-manager.ts`, `lib/services/chat-message/context-builder.service.ts`, `lib/services/chat-message/orchestrator.service.ts` |
| **Memory Extraction** | `lib/services/chat-message/memory-trigger.service.ts`, `lib/memory/extraction/`, `lib/memory/admission/`, `lib/memory/scoring/` |
| **Memory Storage** | `lib/memory/admission/`, `lib/memory/index-store/`, `lib/memory/retire.ts`, `lib/memory/recall/` (search, assemble, deliver), `lib/embedding/embedding-service.ts`, `lib/embedding/vector-store.ts`, `lib/database/repositories/memories.repository.ts` |
| **Context Summary** | `lib/chat/context-summary.ts`, `lib/background-jobs/handlers/context-summary.ts`, `lib/memory/cheap-llm-tasks/chat-tasks.ts` |
| **Scene State** | `lib/background-jobs/handlers/scene-state-tracking.ts`, `lib/memory/cheap-llm-tasks/image-scene-tasks.ts` |
| **Story Backgrounds** | `lib/background-jobs/handlers/story-background.ts`, `lib/background-jobs/handlers/title-update.ts`, `lib/image-gen/appearance-resolution.ts` |
| **The Concierge** | `lib/services/chat-message/danger-orchestrator.service.ts`, `lib/services/dangerous-content/gatekeeper.service.ts`, `lib/services/dangerous-content/provider-routing.service.ts`, `lib/background-jobs/handlers/chat-danger-classification.ts`, `lib/background-jobs/scheduled-danger-scan.ts` |
| **Background Jobs** | `lib/background-jobs/queue-service.ts`, `lib/background-jobs/processor.ts`, `lib/background-jobs/handlers/child-handlers.ts`, `lib/background-jobs/handlers/server-handlers.ts` |
| **Context Build** | `lib/chat/context-manager.ts`, `lib/chat/context/turn-system-prompt.ts`, `turn-compression.ts`, `turn-scene-state.ts`, `turn-recall.ts`, `turn-whispers.ts`, `turn-trailing.ts`, `turn-history.ts`, `turn-transcript.ts` (all in `lib/chat/context/`), `lib/chat/whisper-sweep.ts` |
| **Casting and the Opening** | `lib/chat/opening/` (`schema.ts`, `cast.ts`, `defaults.ts`, `concierge.ts`, `run.ts`, `staff.ts`, `arrival.ts`, `narrator.ts`, `narrator-frames.ts`, `green-room/`), `web/src/app/surfaces/salon-room/green-room-panel.ts` |
| **Character Write** | `lib/database/repositories/characters.repository.ts`, `lib/database/repositories/store-backed.repository.ts`, `lib/characters/vault/` (`layout.ts`, `hydrate.ts`, `write.ts`, `items.ts`, `binding.ts`, `health.ts`), `lib/characters/api-schemas.ts`, `lib/mount-index/character-vault.ts`, `lib/mount-index/ensure-official-store.ts` |
| **Salon Turn Pipeline** | `lib/services/chat-message/orchestrator.service.ts`, `turn-stream.ts`, `turn-holds.service.ts`, `turn-preparation.service.ts`, `operator-post.service.ts`, `turn-tools.service.ts`, `turn-extras.ts`, `turn-outcome.service.ts`, `turn-orchestrator.service.ts` (all in `lib/services/chat-message/`) |
| **Streaming** | `lib/services/chat-message/streaming.service.ts` |
| **Templates** | `lib/templates/processor.ts` |
