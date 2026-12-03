# Export a flow as a shareable report

Turn any point on the map into an **end-to-end flow report** — an AI-written
walkthrough (narrative + diagram + `file:line` steps) you can export as Markdown
or PDF and hand to a teammate, drop in a PR, or paste into a ticket.

You don't have to start from an entry point. Click a service in the middle of a
flow and the report still walks **up** to the entry point that reaches it and
**down** to the data it touches — so you always get the whole story, not just the
tail.

It works the same in the web UI, the VS Code / Antigravity extension, and the
IntelliJ / JetBrains plugin.

---

## Two ways in

### 1. From a node — **Export flow** / **Ask in chat**

Click any node on the map. Its detail panel now has two buttons at the top:

![Node detail panel showing the Export flow and Ask in chat buttons, with the categoryService → categoryDao flow traced on the map](img/flow-export-node-panel.jpg)

- **Export flow** builds the report right away (the button reads *Tracing…*
  while it runs). It appears for anything that sits on a flow: entry points,
  pages / screens (mobile), services (logic), and repositories (data access).
- **Ask in chat** opens the chat already seeded with a question about that unit
  — *"Explain the categoryService service and walk through the flows it takes
  part in…"* — so you can dig in conversationally first, then export. It appears
  for every node except outbound calls (and needs an API key — see
  [Requirements](#requirements)).

### 2. From chat — **Export this flow**

When a chat answer actually points at a flow — it highlighted nodes on the map,
or cited them inline as chips — the answer gets its own
**Export this flow · _N_ nodes** button. One click turns the path the assistant
just discussed into the same report.

![Chat answer about categoryService with the Export this flow button, a tool activity line, and the discussed endpoints highlighted on the map](img/flow-export-chat.jpg)

The button shows up whenever the answer grounds itself in real nodes, not only
when the model happened to redraw the map — so "ask, then export what I was just
shown" is a single, reliable path.

---

## What "through a node" means

A plain **trace** follows a node *downstream* only — from a service that would
be just `categoryService → categoryDao`. The report instead traces
**through** the node: it adds the *upstream* path that reaches it, then joins the
two. Export from `categoryService` and you get the full chain:

```
GET /admin/index  →  AdminController  →  categoryService  →  categoryDao
     endpoint          controller           service            repository
```

When several entry points reach the node, the report follows the **single
longest path** up to an entry point. (If you want a report that branches across
*every* entry point that reaches a shared service, that's a small extension —
ask and it can fan out instead of picking the deepest path.)

---

## What's in the report

![The flow report for categoryService: a path diagram, a Business Meaning and Mechanics narrative, numbered flow steps with file:line, and Markdown / Save as PDF buttons](img/flow-export-report.jpg)

Every report is titled **Flow — _the node you clicked_** and contains:

| Section | What it is |
|---|---|
| **Diagram** | The path top to bottom, each hop labelled by layer and project. |
| **Business Meaning** | Plain-language summary of what the flow does and why — written for someone who won't read the code. |
| **Mechanics** | How the request actually moves through the code, hop by hop. |
| **Flow steps (_N_)** | Every node on the path with its exact `file:line` — the receipts behind the narrative. |

The narrative is **grounded**: it's generated only from the nodes and source on
the traced path, so it can't cite code that isn't on the flow.

---

## Export as Markdown or PDF

Two buttons in the report header:

- **Markdown** — saves a portable `.md` (a committable artifact, good for a PR or
  a wiki). In the browser it downloads; in the IDE plugins it saves through a
  file dialog.
- **Save as PDF** — opens the print dialog so you can save a clean PDF for a
  slide or an email.

---

## Requirements

The report's narrative and the chat both call the LLM, so they need an Anthropic
API key — paste one in **Settings** (gear icon in the left rail) or set
`ANTHROPIC_API_KEY` on the backend. Without a key, the map, tracing, tables, and
the flow **diagram + steps** still work; only the written narrative and chat are
switched off.

---

See also: [README](../README.md) · [DESIGN](../DESIGN.md) ·
[frontend/README](../frontend/README.md)
