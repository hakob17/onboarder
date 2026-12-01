import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, chatStream } from "../api";
import { Icon } from "../icons";
import type { DGraph } from "../model";
import { askIdeAi, inVsCode } from "../vscode";

interface ChatMsg {
  role: "user" | "bot";
  text: string;
  activities: string[];
  streaming?: boolean;
  flowIds?: string[];
}

const CHIP_RE = /\[node:([^\]]+)\]/g;

// Turn the user's question into a report heading: the first sentence if it's a
// reasonable length, otherwise a trimmed slice.
function flowTitle(userMsg: { role: string; text: string } | undefined): string {
  const q = (userMsg?.role === "user" ? userMsg.text : "").trim();
  if (!q) return "";
  const firstSentence = q.match(/^.*?[?.!](\s|$)/)?.[0]?.trim();
  if (firstSentence && firstSentence.length <= 100) return firstSentence;
  return q.length <= 100 ? q : q.slice(0, 97).trimEnd() + "…";
}

// Nodes a bot answer can export: the ones it highlighted on the map (focus_view)
// plus any it cited inline as [node:…] chips. Harvesting the chips too means the
// button shows whenever the answer points at a real flow — not only when the model
// happened to call focus_view.
function exportableIds(m: ChatMsg, g: DGraph): string[] {
  const ids: string[] = [...(m.flowIds ?? [])];
  const re = new RegExp(CHIP_RE.source, "g");
  let mm: RegExpExecArray | null;
  while ((mm = re.exec(m.text)) !== null) {
    const id = mm[1];
    if (!ids.includes(id) && g.byId.has(id)) ids.push(id);
  }
  return ids;
}

function prettyActivity(name: string, input: Record<string, any>): string {
  switch (name) {
    case "query_graph": return "Queried graph";
    case "get_node": return `Read ${String(input?.node_id ?? "node").split(":").pop()}`;
    case "trace_paths": return "Traced paths";
    case "read_source": return `Read ${String(input?.file ?? "source").split("/").pop()}`;
    case "search_code": return `Searched code`;
    case "list_projects": return "Listed projects";
    case "focus_view": return "Highlighted on the map";
    default: return name;
  }
}

function renderWithChips(text: string, g: DGraph, onChip: (id: string) => void): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  const re = new RegExp(CHIP_RE.source, "g");
  let k = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(<span key={k++}>{text.slice(last, m.index)}</span>);
    const id = m[1];
    const label = g.byId.get(id)?.label ?? id.split(":").pop() ?? id;
    out.push(
      <span key={k++} className="node-chip" onClick={() => onChip(id)}>{label}</span>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(<span key={k++}>{text.slice(last)}</span>);
  return out;
}

export function ChatPanel({ wsId, g, llmEnabled, onDirective, onChip, onClose, ask, onAskConsumed, onExportFlow }: {
  wsId: string;
  g: DGraph;
  llmEnabled: boolean;
  onDirective: (d: { node_ids: string[]; mode: string }) => void;
  onChip: (id: string) => void;
  onClose: () => void;
  ask?: string | null;
  onAskConsumed?: () => void;
  onExportFlow?: (nodeIds: string[], title: string) => void;
}) {
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [histLoaded, setHistLoaded] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    setHistLoaded(false);
    api.chatHistory(wsId)
      .then((rows) => { if (alive) setMsgs(rows.map((r) => ({
        role: r.role === "user" ? "user" : "bot",
        text: r.content,
        activities: [],
      }))); })
      .catch(() => undefined)
      .finally(() => { if (alive) setHistLoaded(true); });
    return () => { alive = false; };
  }, [wsId]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
  }, [msgs]);

  // question handed in from outside (node panel "Ask in chat", VS Code command).
  // Wait for history to load first, else its fetch resolves afterwards and clobbers
  // the question we just sent; the ref guards against the effect firing twice
  // (once for `ask`, once when `histLoaded` flips) and sending it twice.
  const sentAskRef = useRef<string | null>(null);
  useEffect(() => {
    if (!ask) { sentAskRef.current = null; return; }
    if (llmEnabled && !busy && histLoaded && sentAskRef.current !== ask) {
      sentAskRef.current = ask;
      onAskConsumed?.();
      void send(ask);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, llmEnabled, histLoaded]);

  const patchLast = (fn: (m: ChatMsg) => ChatMsg) =>
    setMsgs((ms) => ms.map((m, i) => (i === ms.length - 1 ? fn(m) : m)));

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setInput("");
    setBusy(true);
    setMsgs((ms) => [...ms,
      { role: "user", text: q, activities: [] },
      { role: "bot", text: "", activities: [], streaming: true },
    ]);
    try {
      for await (const ev of chatStream(wsId, q)) {
        if (ev.event === "text_delta") {
          patchLast((m) => ({ ...m, text: m.text + ev.data.text }));
        } else if (ev.event === "tool_started") {
          const label = prettyActivity(ev.data.name, ev.data.input);
          patchLast((m) => ({
            ...m,
            activities: m.activities.includes(label) ? m.activities : [...m.activities, label],
          }));
        } else if (ev.event === "ui_directive") {
          onDirective(ev.data);
          const ids: string[] = ev.data?.node_ids ?? [];
          if (ids.length) {
            patchLast((m) => {
              const merged = [...(m.flowIds ?? [])];
              for (const id of ids) if (!merged.includes(id)) merged.push(id);
              return { ...m, flowIds: merged };
            });
          }
        } else if (ev.event === "error") {
          patchLast((m) => ({ ...m, text: m.text || `⚠ ${ev.data.message}`, streaming: false }));
        } else if (ev.event === "done") {
          patchLast((m) => ({ ...m, streaming: false }));
        }
      }
    } finally {
      patchLast((m) => ({ ...m, streaming: false }));
      setBusy(false);
    }
  }

  const endpoints = g.nodes.filter((n) => n.type === "endpoint");
  const tables = g.nodes.filter((n) => n.type === "table");
  const services = g.nodes.filter((n) => n.type === "service" && !n.cross);
  const getEp = endpoints.find((n) => n.method === "GET") ?? endpoints[1];
  const suggestions = [
    endpoints[0] && `Trace ${endpoints[0].method} ${endpoints[0].path}`,
    tables[0] && `Who writes to the ${tables[0].label} table?`,
    getEp && `${getEp.method} ${getEp.path} is slow — where should I look?`,
    services[0] && `What does ${services[0].label} do?`,
  ].filter(Boolean).slice(0, 3) as string[];

  return (
    <div className="chat-dock" onClick={(e) => e.stopPropagation()}>
      <div className="chat-head">
        <Icon.spark className="ai-spark" style={{ color: "var(--brand)" }} />
        <div style={{ flex: 1 }}>
          <div className="ttl">Ask Onboarder</div>
          <div className="sub">Grounded in this workspace's graph</div>
        </div>
        <button className="tbtn icon" onClick={onClose}><Icon.x /></button>
      </div>

      <div className="chat-body" ref={bodyRef}>
        {!llmEnabled && (
          <div className="msg bot"><div className="bubble">
            Chat needs an Anthropic API key — add yours in Settings (gear icon in the left rail).
          </div></div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={"msg " + (m.role === "user" ? "user" : "bot")}>
            <div className="bubble" style={{ whiteSpace: "pre-wrap" }}>
              {m.role === "bot" ? renderWithChips(m.text, g, onChip) : m.text}
              {m.streaming && !m.text && (
                <span className="chat-thinking"><i /><i /><i /></span>
              )}
              {m.streaming && m.text && <span className="cursor-blink" />}
              {m.activities.length > 0 && (
                <div className="activity-line">
                  <Icon.check />{m.activities.join(" · ")}
                </div>
              )}
              {(() => {
                if (m.role !== "bot" || m.streaming || !onExportFlow) return null;
                const ids = exportableIds(m, g);
                if (ids.length < 2) return null;
                return (
                  <button
                    className="flow-export-btn"
                    onClick={() => onExportFlow(ids, flowTitle(msgs[i - 1]))}
                    title="Turn the nodes I found into a shareable flow report (AI summary + diagram, Markdown / PDF)"
                  >
                    <Icon.file style={{ width: 13, height: 13 }} />
                    Export this flow <span className="flow-export-count">{ids.length} nodes</span>
                  </button>
                );
              })()}
            </div>
          </div>
        ))}
      </div>

      <div className="chat-foot">
        <div className="suggest-row">
          {suggestions.map((s) => (
            <span key={s} className="suggest" onClick={() => send(s)}>{s}</span>
          ))}
        </div>
        {inVsCode && (
          <button className="suggest" style={{ marginBottom: 8, width: "100%", justifyContent: "center", display: "flex", gap: 6, alignItems: "center" }}
            title="Hand this question to your IDE's AI (Claude Code / AI Assistant / Junie) — uses the IDE's model, no key"
            onClick={() => askIdeAi(input.trim() || "Explain how this system works.")}>
            <Icon.spark style={{ width: 13, height: 13 }} />Ask in IntelliJ AI ↗
          </button>
        )}
        <div className="chat-input">
          <input
            placeholder="Ask about this codebase…"
            value={input}
            disabled={!llmEnabled}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send(input)}
          />
          <button className="send" onClick={() => send(input)} disabled={busy || !llmEnabled}>
            <Icon.send style={{ width: 14, height: 14 }} />
          </button>
        </div>
      </div>
    </div>
  );
}
