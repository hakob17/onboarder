# Onboarder

Understand an unfamiliar codebase in minutes. Onboarder statically analyzes one
or more projects — uploaded as zips or read in place — and renders an
interactive architecture map (endpoints → controllers → services →
repositories → tables), with an AI layer that explains, investigates, and
drives the map. Built for developers onboarding and for non-technical
teammates (PMs, QA, managers) who need to see how the system works without
reading code.

![The Onboarder system map — endpoints, controllers, services, and repositories as layered columns joined by curved evidence-backed edges, here for a Spring Boot e-commerce project](docs/img/map-overview.jpg)

## How it works

1. **Analyze** — code is parsed (never executed) in three tiers: deep
   framework extractors (Spring), a generic tree-sitter pass for any language
   (Express/NestJS, FastAPI/Flask, Go, Retrofit, SQL strings), and an optional
   LLM pass for stacks the first two miss. Migration `.sql` files are the
   authoritative table schema.
2. **Graph** — everything becomes nodes and edges in SQLite, and **every edge
   carries evidence** (`file:line` + snippet), so the UI can always answer
   "why does this edge exist?".
3. **AI on top** — a tool-using agent works against the graph and source:
   scoped summaries, multi-round investigations, guided tours. It can only
   cite what it actually read.

## Features

| Feature | How it works |
|---|---|
| **System map** | Layered columns (Endpoints · Controllers · Services · Repositories · Tables), curved hairline edges, layer hues, zoom + minimap, search-to-highlight, light/dark. Columns adapt to whatever layers a stack actually has. |
| **Trace a flow** | Click an endpoint → its full downstream path lights up (animated), everything else dims. |
| **Table view** | Click a table → star layout with **red = writes, green = reads**, writer/reader chains with `file:line` evidence, column list (from entities, overridden by migrations), shared-table badge. |
| **Evidence everywhere** | Every claim links to `file:line`; clicking shows the code (web) or opens the real file in your editor (VS Code). |
| **AI summary cards** | Per endpoint/service/repository, generated **only from that unit's lines** (an endpoint card sends ~4 lines, and the card header says exactly which: "Generated from OrderController.java:14–17 · 4 lines only"). Cached by content hash. |
| **Chat: explain & investigate** | Ask "how does order placing work?" or "opening an order takes 10s — where should I look?". The agent does real round trips — find endpoints → trace → read each hop's source → rank "places to look" with citations — and highlights what it discusses on the map. Honest about what it could not verify. |
| **Flow reports** ([details](docs/flow-export.md)) | Click any node → **Export flow** turns its end-to-end path — the upstream entry point **and** everything downstream, not just the tail — into an AI-written report: path diagram, plain-language narrative, and numbered `file:line` steps, titled by the node you picked. **Ask in chat** opens the chat seeded with a question about that unit; any grounded chat answer gets its own **Export this flow** button. Save as **Markdown** (committable) or **PDF**. |
| **Ticket → fix (Jira / Azure DevOps)** | Connect Jira or ADO (or paste ticket text), and the agent investigates the graph — finds the responsible endpoints, reads each hop's source, highlights the suspect path on the map — then returns an evidence-grounded card: **problem restatement → root cause (`file:line` + node citations) → described fix → a ready-to-paste implementation prompt for a coding agent → risks/unverified**, with a confidence rating. One click can post the analysis back as a ticket comment. No code is written automatically. |
| **Guided tours** | One click generates a 5–7 step narrated walkthrough (validated against real node ids); each step drives the map. |
| **Infrastructure awareness (Terraform / SAM)** | `*.tf` and SAM/CloudFormation templates become graph nodes: Lambdas/ECS as compute (with runtime + handler), SQS/SNS, RDS/Dynamo/S3, API gateways. SAM `Api` events and API-Gateway routes become real endpoints, SNS subscriptions and event-source mappings become edges, and each compute node is bound (`RUNS`) to the code module that implements its handler — all with `.tf`/template `file:line` evidence. |
| **Multi-project workspaces** | Drop several zips (or open a multi-root VS Code workspace): a linker matches outbound HTTP calls to other projects' endpoints (env-var resolution, normalized path templates, service-name identity), flags **shared database tables**, and renders dotted cross-project edges. Links are confidence-scored, evidence-backed, and human-confirmable. |
| **Export & share** | Export the current view as an **SVG** (vector, for docs/slides) or the workspace graph as **JSON** (a portable, committable artifact). In the extension it saves via a file dialog; in the browser it downloads. |
| **Persona views** | A topbar toggle — **Developer / Manager / Power** — adjusts detail: Manager shows a high-confidence business view (hides low-confidence/inferred noise), Power surfaces per-node confidence, Developer is the balanced default. |
| **Live refresh** | Saving a file (VS Code) or re-analyzing re-runs the affected project; any open map updates in place via server-sent events. |
| **Bring your own API key** | Paste a key in Settings (validated with a free token-count call before storing) — AI features switch on instantly. Or set `ANTHROPIC_API_KEY` on the backend. |
| **VS Code / Antigravity extension** | Maps the open folder(s) **with no upload, no Python, and no server to run** — it ships a **bundled, self-contained analysis engine** (a PyInstaller binary launched locally on first use) that reads the folder in place. Status-bar launcher, `Onboarder: Ask about this codebase`, `Onboarder: Analyze a ticket (Jira / ADO)`, CodeLens above mapped code ("2 routes · show in map", "1 writers · 4 readers"), evidence links open files at the line, save-triggered re-analysis. Falls back to the hosted backend if the local engine can't run (`onboarder.engineMode`). Ships as a `.vsix`. |
| **Privacy & safety** | Analysis is local and static — uploaded/opened code is never executed. Only the small scoped slices for AI features leave the machine, and only once a key is configured. Zip-slip/zip-bomb guards on uploads. |

## Export a flow as a report

Click any node and hit **Export flow** (or **Export this flow** on a chat answer)
to turn its end-to-end path into a shareable report — diagram, plain-language
narrative, and `file:line` steps, saved as **Markdown** or **PDF**. Exporting
from a mid-flow service still walks **up** to the entry point and **down** to the
data, so you get the whole picture, not just the downstream tail.

[![Flow report for categoryService — a path diagram (GET /admin/index → AdminController → categoryService → categoryDao), a Business Meaning and Mechanics narrative, and numbered file:line steps](docs/img/flow-export-report.jpg)](docs/flow-export.md)

Two ways in — a node's detail panel, or any grounded chat answer:

| From a node | From chat |
|---|---|
| [![Export flow and Ask in chat buttons on a node detail panel](docs/img/flow-export-node-panel.jpg)](docs/flow-export.md) | [![Export this flow button on a chat answer, with the discussed nodes highlighted on the map](docs/img/flow-export-chat.jpg)](docs/flow-export.md) |

Full walkthrough: **[docs/flow-export.md](docs/flow-export.md)**.

## Run

```sh
# backend (FastAPI, Python 3.12 via uv)
cd backend && uv run uvicorn app.main:app --port 8000

# web UI (Vite + React)
cd frontend && npm install && npm run dev   # http://localhost:5173

# VS Code extension (standalone — bundles a self-contained engine)
cd backend && ./build_engine.sh                          # PyInstaller engine for this OS/arch
cd ../frontend && npm install && npm run build           # webview UI
cd ../vscode-extension && npm install && npm run package  # → onboarder-<ver>.vsix + stable onboarder-vscode.vsix at repo root

# IntelliJ / JetBrains plugin (same engine, hosted in a JCEF tool window)
cd intellij-plugin && gradle buildPlugin                 # after building the engine + frontend above
```

**Install a prebuilt plugin** (no build):

- **VS Code / Antigravity, any OS** — download **`onboarder-vscode-universal.vsix`**
  from the [latest Release](https://github.com/hakob17/onboarder/releases) and install via
  **Extensions: Install from VSIX…**. It bundles the engine for macOS (arm64), Windows (x64)
  and Linux (x64), so it runs locally with no Python. (The repo-root `onboarder-vscode.vsix`
  is the **macOS-only** build — the universal one is built per-OS in CI, see
  [`.github/workflows/release.yml`](.github/workflows/release.yml).)
- **IntelliJ** — `onboarder-intellij.zip` (repo root) via
  **Settings | Plugins | ⚙ | Install Plugin from Disk…**.

> On a platform without a matching prebuilt engine, point the extension at a Python
> checkout instead: set `onboarder.engineMode` to `python-dev` and `onboarder.backendPath`
> to this repo's `backend/` folder (needs `uv`). No bundled binary required.

### Connect your IDE's AI (MCP)

The engine doubles as an **MCP server** — run `onboarder-engine --mcp` (stdio) and any
MCP-capable assistant (JetBrains AI Assistant, Claude Code, Cursor) can call
`onboarder_overview`, `onboarder_find_nodes`, `onboarder_trace_flow`, `onboarder_get_node`,
`onboarder_read_source`, `onboarder_search_code` to ground answers in the real architecture.
The IntelliJ plugin generates the config for you (Tools → Onboarder → Configure MCP Server).

Details: [backend/README.md](backend/README.md) ·
[frontend/README.md](frontend/README.md) ·
[vscode-extension/README.md](vscode-extension/README.md) ·
[intellij-plugin/README.md](intellij-plugin/README.md) ·
flow export: [docs/flow-export.md](docs/flow-export.md) ·
design: [DESIGN.md](DESIGN.md)
