# Award pipeline: flowcharts

How a duel gets from a command to an approved award. What each function does is in [README.md](README.md).

GitHub draws these diagrams by itself. In VS Code, the Markdown preview needs a Mermaid extension.

1. [The whole picture](#1-the-whole-picture)
2. [Ways in](#2-ways-in)
3. [Closing a session](#3-closing-a-session)
4. [Shadow mode](#4-shadow-mode)
5. [A click on a DM button](#5-a-click-on-a-dm-button)
6. [What each button does](#6-what-each-button-does)
7. [An award's life](#7-an-awards-life)

**Colours:** blue = a way in, green = the new pipeline, grey = the old flow, yellow = a decision, red = stopped or failed.

## 1. The whole picture

```mermaid
flowchart TD
    cmd(["/duel"]):::entry --> flag
    menu(["Message menu:<br/>Conclude Duel/Scene"]):::entry -->|"forced"| flag
    flag{"FEATURES.AWARDS.DUEL"}:::choice
    flag -->|"off"| old["Old flow<br/>funcsDuel.processDuel"]:::old
    flag -->|"shadow"| old2["Old flow<br/>funcsDuel.processDuel"]:::old
    flag -->|"on"| close["Close the duel<br/>pipeline.close"]:::new

    old --> oldpost["Old approval post"]:::old
    old2 --> oldpost
    old2 -->|"then"| shadow["Work it out again<br/>shadow.shadow"]:::new
    shadow --> debug["Comparison in the<br/>duel debug channel"]:::new

    close --> post["DM approval post<br/>+ award.json"]:::new
    close --> summary["Summary for the players,<br/>transcript, scene break"]:::new

    post --> dmClick(["A DM clicks a button"]):::entry
    dmClick --> handle["approval.handle"]:::new
    handle -->|"Approve"| pay["Charge daily caps<br/>Pay RPP<br/>Post in the XP log"]:::new
    handle -->|"Undo"| back["Take all of that back"]:::new
    handle -->|"Reject, Reopen,<br/>Note, Override"| change["Change the award"]:::new
    handle -->|"Calcs, Inspect"| view["Show it to that DM only"]:::new
    pay --> save["Save award.json and redraw the post"]:::new
    back --> save
    change --> save
    save --> post

    midnight(["Start-up and<br/>every midnight"]):::entry --> prune["Delete cap usage<br/>older than 7 days<br/>ledger.prune"]:::new

    classDef entry fill:#dbeafe,stroke:#2563eb,color:#111
    classDef new fill:#dcfce7,stroke:#16a34a,color:#111
    classDef old fill:#e5e7eb,stroke:#6b7280,color:#111
    classDef choice fill:#fef9c3,stroke:#ca8a04,color:#111
```

**The merge sets `shadow`.** The `on` path and its buttons are in the code but only run in DEV until D2.

## 2. Ways in

Every command and click arrives at `interactionCreate.js`, which finds the command and checks permissions.

```mermaid
flowchart TD
    slash(["/duel"]):::entry --> ic["interactionCreate.js"]
    menu(["Menu: Conclude Duel/Scene"]):::entry --> ic
    btn(["Button on a duel message"]):::entry --> ic
    echo(["/awardecho and its buttons<br/>DEV only"]):::entry --> ic

    ic --> mc["menuConclude.execute"]
    ic --> ex["cmd_EndDuel.execute"]
    ic --> bt["cmd_EndDuel.button"]
    ic --> ec["testcmd_AwardEcho"]

    mc --> where{"A mechanics channel?"}:::choice
    where -->|"yes, with the picked message"| ex
    where -->|"no"| scene["/scene: old scene flow"]:::old

    ex --> flag{"The flag"}:::choice
    flag -->|"on"| close["Awards.close"]:::new
    flag -->|"off or shadow"| old["funcsDuel.processDuel"]:::old
    old -->|"shadow, and it reached the DMs"| shadow["Awards.shadow"]:::new

    bt --> which{"What was clicked?"}:::choice
    which -->|"id doesn't start with duel."| ignore["Nothing: the question<br/>that asked is waiting for it"]
    which -->|"duel.startDuel"| start["/startduel"]:::old
    which -->|"the message has award.json"| handle["Awards.handleComponent"]:::new
    which -->|"anything else"| oldbtn["Old approve, undo<br/>or transcript"]:::old

    ec -->|"command, always a dry run"| close
    ec -->|"button"| handle

    classDef entry fill:#dbeafe,stroke:#2563eb,color:#111
    classDef new fill:#dcfce7,stroke:#16a34a,color:#111
    classDef old fill:#e5e7eb,stroke:#6b7280,color:#111
    classDef choice fill:#fef9c3,stroke:#ca8a04,color:#111
```

- **Clicks go by the message, not the flag,** so posts from either flow keep working after the flag changes.
- **Closing when a thread is archived** still uses the old scene and table code. The pipeline can already do it (`auto`), but
  duels get it in D5 and scenes in S2.

## 3. Closing a session

`pipeline.close`. The boxes are the stages in order, with what a duel does in each.

```mermaid
flowchart TD
    start(["pipeline.close('duel')"]):::entry --> RESOLVE
    RESOLVE["RESOLVE<br/>Mechanics channel? Initiative ended?<br/>Create the award"]:::new
    RESOLVE --> SOURCES["SOURCES<br/>Find paired channels: none for duels"]:::new
    SOURCES --> LOCK["LOCK<br/>Lock the channel"]:::new
    LOCK --> GATHER["GATHER<br/>Read the initiative log and the RP"]:::new
    GATHER --> IDENTIFY["IDENTIFY<br/>Combatants with a level = characters<br/>Must be 2, with a player each"]:::new
    IDENTIFY --> VALIDATE["VALIDATE<br/>Enough RP? Add warnings"]:::new
    VALIDATE --> OUTCOME{"OUTCOME<br/>Who won?"}:::choice
    OUTCOME -->|"winner given, or<br/>one left standing"| CALCULATE
    OUTCOME -->|"unclear"| ask["Select box:<br/>who won?"]:::new
    OUTCOME -->|"unclear, and<br/>nobody to ask"| block["Approve will be<br/>disabled"]:::new
    ask --> CALCULATE
    block --> CALCULATE
    CALCULATE["CALCULATE<br/>Exp and gold, then check the award"]:::new
    CALCULATE --> PREVIEW["PREVIEW<br/>Apply today's caps to a copy"]:::new
    PREVIEW -->|"shadow mode"| shadowstop(["Stops here.<br/>Nothing was posted"]):::entry
    PREVIEW --> CONFIRM{"CONFIRM<br/>Players: 👍 or 👎"}:::choice
    CONFIRM -->|"all 👍, or 30 seconds<br/>without an answer"| POST_DM
    CONFIRM -->|"skipped when forced<br/>or automatic"| POST_DM
    POST_DM["POST_DM<br/>Post with award.json and buttons<br/>Ping Helper and Staff"]:::new
    POST_DM --> POST_PLAYER["POST_PLAYER<br/>Summary in the mechanics channel"]:::new
    POST_PLAYER --> CLOSE["CLOSE<br/>Transcript, scene break,<br/>summary and next-duel button<br/>in the RP channel"]:::new
    CLOSE --> finish["Save the message ids<br/>Reply: Sent to the DMs for review"]:::new
    finish --> unlock

    CONFIRM -->|"one 👎"| refused
    ask -->|"Cancel, or no answer"| refused
    RESOLVE & LOCK & GATHER & IDENTIFY & VALIDATE -->|"can't go on"| refused["Refused<br/>Tell the user why"]:::bad
    refused --> unlock
    error["Anything unexpected<br/>before the post exists"]:::bad --> report["Tell the user briefly<br/>Send details and award.json<br/>to the debug channel"]:::bad
    report --> unlock
    soft["A failure in POST_PLAYER or CLOSE"]:::bad --> quiet["Debug channel only.<br/>The award is already posted,<br/>so the rest goes on"]:::bad
    quiet --> finish
    unlock(["Release every lock"]):::entry

    classDef entry fill:#dbeafe,stroke:#2563eb,color:#111
    classDef new fill:#dcfce7,stroke:#16a34a,color:#111
    classDef choice fill:#fef9c3,stroke:#ca8a04,color:#111
    classDef bad fill:#fee2e2,stroke:#dc2626,color:#111
```

| How it was closed | Asks the players | Too little RP, or initiative still active |
|---|---|---|
| `/duel` | Yes | Refused |
| Message menu (forced) | Only who won, if unclear | Warning for the DMs |
| Automatic | No | Warning for the DMs |

## 4. Shadow mode

What the live bot does after the merge. Everything in grey is the same as today.

```mermaid
sequenceDiagram
    actor P as Players
    participant C as cmd_EndDuel
    participant O as Old flow (funcsDuel)
    participant S as shadow.js
    participant L as pipeline.close
    participant D as Duel debug channel
    actor DM as DMs

    P->>C: /duel
    C->>O: processDuel(…, onClosed)
    O->>P: Who won? Is this correct?
    O->>DM: Old approval post
    O-->>C: onClosed(finished duel)
    C->>P: Reply, as today
    opt The duel reached the DMs
        C->>S: start message, winner, old exp, link
        S->>L: same duel, until PREVIEW, with its own locks
        Note over L: Asks nobody, posts nothing,<br/>saves nothing
        L-->>S: award, and a copy with today's caps
        S->>S: compare exp and level per character
        S->>D: "no differences", or "different" with award.json
    end
```

- If the old flow refuses the duel, nothing is compared.
- If the pipeline refuses a duel the old flow accepted, that is shown as a difference.
- If the comparison itself fails, only the debug channel and the log hear about it.

## 5. A click on a DM button

`approval.handle`, the same for every button.

```mermaid
flowchart TD
    dmClick(["A DM clicks a button"]):::entry --> kind{"Which kind?"}:::choice
    kind -->|"Calcs, Inspect"| read1["Read award.json<br/>Does the action fit its status?"]:::new
    kind -->|"Reject, Override"| read2["Read award.json<br/>Does the action fit its status?"]:::new
    kind -->|"Note"| popup["Pop-up"]:::new
    kind -->|"Approve, Undo,<br/>Reopen"| lock

    read1 --> show(["Show it to that DM only.<br/>Nothing is saved"]):::entry
    read2 --> ask["Menus and pop-up"]:::new
    ask --> lock
    popup --> lock

    lock{"Is the post locked?"}:::choice
    lock -->|"yes"| busy["'This is already<br/>being processed'"]:::bad
    lock -->|"no: lock it"| read3["Read a fresh award.json<br/>Does the action still fit?"]:::new
    read3 -->|"no"| changed["'This award has<br/>changed since'"]:::bad
    read3 -->|"Approve or Undo"| marker["Save as applying<br/>or reverting"]:::new
    read3 -->|"the others"| run
    marker --> run["Do the work"]:::new
    run --> save["Add it to the history<br/>Save award.json and redraw the post"]:::new
    save --> unlock(["Release the lock"]):::entry

    run -->|"fails"| report["Details to the debug channel"]:::bad
    save -->|"fails"| report
    report --> half{"Was it an approval<br/>or undo?"}:::choice
    half -->|"yes"| resume["Save how far it got.<br/>The same button continues it"]:::new
    half -->|"no"| cleanup["Remove posts that were<br/>already made for it"]:::new
    resume --> tell["Tell the DM"]:::bad
    cleanup --> tell
    changed --> tell
    tell --> unlock

    classDef entry fill:#dbeafe,stroke:#2563eb,color:#111
    classDef new fill:#dcfce7,stroke:#16a34a,color:#111
    classDef choice fill:#fef9c3,stroke:#ca8a04,color:#111
    classDef bad fill:#fee2e2,stroke:#dc2626,color:#111
```

Closing a menu or pop-up, or leaving it unanswered, changes nothing.

## 6. What each button does

```mermaid
flowchart LR
    subgraph A["Approve"]
        direction TB
        a1["Charge the daily caps<br/>ledger.apply"] --> a2["Pay overflow as RPP<br/>payout.pay"]
        a2 --> a3["Post in the XP log<br/>notes.postLog"] --> a4["Add ✅ where the duel starts"]
    end
    subgraph U["Undo: take it all back"]
        direction TB
        u1["Take back the RPP<br/>payout.reverse"] --> u2["Free up the daily caps<br/>ledger.revert"]
        u2 --> u3["Delete the XP log posts<br/>notes.deleteLog"] --> u4["Remove the ✅"]
    end
    subgraph R["Reject and Reopen"]
        direction TB
        r1["Reject: save the reason,<br/>post in the XP log unless silent"] --> r2["Reopen: work the rewards out again,<br/>delete that post"]
    end
    subgraph O["Override and Note"]
        direction TB
        o1["Override: store the new amount<br/>next to the calculated one"] --> o3["Update the notes post"]
        o2["Note"] --> o3
        o2 --> o4["Update the XP log post,<br/>if there is one"]
    end
    A --> U
    R ~~~ O
```

- **RPP is paid for real only in production.** In DEV it is only logged.
- **Each payment is marked in the ledger straight away,** so clicking Approve again after a crash doesn't pay twice.

## 7. An award's life

The `status` in `award.json`, and the buttons it shows.

```mermaid
stateDiagram-v2
    [*] --> pending: posted by the pipeline
    pending --> applying: Approve
    applying --> approved: finished
    approved --> reverting: Undo
    reverting --> pending: finished
    pending --> rejected: Reject
    rejected --> pending: Reopen
```

- An approval or undo that fails stays `applying` or `reverting`. Clicking the same button again continues it.
- Note, Override, Calcs and Inspect don't change the status.

| Status | Buttons |
|---|---|
| `pending` | Approve, Reject, Note, Override, Calcs, Inspect |
| `applying` | Approve |
| `approved` | Undo, Note, Calcs, Inspect |
| `reverting` | Undo |
| `rejected` | Reopen, Note, Calcs, Inspect |
