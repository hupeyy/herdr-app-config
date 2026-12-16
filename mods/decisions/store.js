// The decisions store, as pure functions: `hx decide` (Node) and the Decisions mod both fold the
// same append-only event log (~/.claude/decisions/decisions.jsonl) into records. No imports, so it
// loads in both runtimes.

export const NO_TICKET = "No ticket";

const idNumber = (id) => Number(String(id).slice(2)) || 0;

// Events in file order -> records by id. An unparseable line (a write in progress) and an event
// for an unknown id are skipped: the log is never repaired in place.
export function fold(text) {
  const byId = new Map();
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.ev === "add") {
      byId.set(e.id, {
        id: e.id, ticket: e.ticket ?? null, asker: e.asker ?? null, owner: e.owner ?? "asker",
        decision: e.decision, context: e.context, options: e.options ?? [], suggestion: e.suggestion ?? null,
        command: e.command ?? null, approval: Boolean(e.approval), status: "open", answer: null, answered_at: null, answered_by: null, relayed_by: null,
        withdrawn_reason: null, links: [], delivery: null, questions: [], created_at: e.at,
      });
      continue;
    }
    const r = byId.get(e.id);
    if (!r) continue;
    if (e.ev === "answer" && isOpen(r)) {
      // `more`: Alex asked for more instead of deciding, so the decision stays open.
      if (e.more) { r.status = "question"; r.questions.push({ text: e.answer, at: e.at, by: e.by ?? "Alex" }); }
      else Object.assign(r, { status: "answered", answer: e.answer, answered_at: e.at, answered_by: e.by ?? "Alex", relayed_by: e.relayed_by ?? null });
      r.delivery = null;
    } else if (e.ev === "reopen" && r.status === "answered") {
      // An answer that was a question after all: it moves to the questions, nothing is lost.
      r.questions.push({ text: r.answer, at: r.answered_at, by: r.answered_by });
      Object.assign(r, { status: "question", answer: null, answered_at: null, answered_by: null, relayed_by: null, delivery: null });
    } else if (e.ev === "withdraw" && isOpen(r)) Object.assign(r, { status: "withdrawn", withdrawn_reason: e.reason ?? "", answered_at: e.at });
    else if (e.ev === "edit") { if (e.context) r.context = e.context; if (e.suggestion) r.suggestion = e.suggestion; }
    else if (e.ev === "delivery" && r.status === (e.of ?? "answered")) r.delivery = { to: e.to, name: e.name ?? null, ok: e.ok, error: e.error ?? null, fallback: e.fallback ?? null, at: e.at };
    else if (e.ev === "link") {
      const other = byId.get(e.to);
      if (!other || other === r) continue;
      if (!r.links.includes(other.id)) r.links.push(other.id);
      if (!other.links.includes(r.id)) other.links.push(r.id);
    }
  }
  return [...byId.values()];
}

export const nextId = (records) => `D-${records.reduce((max, r) => Math.max(max, idNumber(r.id)), 0) + 1}`;

// Waiting for Alex: not decided yet, or Alex asked for more first ("question").
// Each decision belongs to its asker's workspace (root); ones recorded before that belong to dev.
export const LEGACY_ROOT = "r-dev";
export const rootOf = (r) => r.asker?.root ?? LEGACY_ROOT;
export const inRoot = (records, rootId) => records.filter((r) => rootOf(r) === (rootId ?? LEGACY_ROOT));
export function openByRoot(records) {
  const out = {};
  for (const r of records) if (isOpen(r)) out[rootOf(r)] = (out[rootOf(r)] ?? 0) + 1;
  return out;
}

export const isOpen = (r) => r.status === "open" || r.status === "question";

// An answer or question that never reached its owner still needs someone, so it counts as waiting.
export const undelivered = (r) => r.status !== "withdrawn" && r.delivery?.ok === false;

// A view only: records grouped by ticket, first in first out: the group whose oldest record came
// first leads, rows by number.
export function groups(records) {
  const byTicket = new Map();
  for (const r of records) {
    const key = r.ticket || NO_TICKET;
    if (!byTicket.has(key)) byTicket.set(key, []);
    byTicket.get(key).push(r);
  }
  return [...byTicket.entries()]
    .map(([ticket, rows]) => ({ ticket, rows: rows.sort((a, b) => idNumber(a.id) - idNumber(b.id)), oldest: rows[0]?.created_at ?? "" }))
    .sort((a, b) => (a.oldest < b.oldest ? -1 : a.oldest > b.oldest ? 1 : 0));
}
