// The proofs store, as pure functions: `hx proof` (Node) and the Proofs page both fold the same
// append-only event log (~/.claude/proofs/proofs.jsonl) into records. No imports, so it loads in
// both runtimes.

const idNumber = (id) => Number(String(id).slice(2)) || 0;

// Events in file order -> records by id. An unparseable line (a write in progress) and an event
// for an unknown id are skipped.
export function fold(text) {
  const byId = new Map();
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.ev === "add") {
      byId.set(e.id, {
        id: e.id, ticket: e.ticket ?? null, pr: e.pr ?? null, branch: e.branch ?? null, note: e.note ?? "",
        files: e.files ?? [], asker: e.asker ?? null, replaces: e.replaces ?? null,
        status: "pending", verdict_note: null, answered_at: null, answered_by: null, delivery: null, created_at: e.at,
      });
      continue;
    }
    const r = byId.get(e.id);
    if (!r) continue;
    if ((e.ev === "approve" || e.ev === "reject") && r.status === "pending") {
      Object.assign(r, { status: e.ev === "approve" ? "approved" : "rejected", verdict_note: e.note || null, answered_at: e.at, answered_by: e.by ?? "Alex", delivery: null });
    } else if (e.ev === "withdraw" && r.status === "pending") Object.assign(r, { status: "withdrawn", verdict_note: e.reason ?? "", answered_at: e.at });
    else if (e.ev === "delivery" && r.status === e.of) r.delivery = { to: e.to, name: e.name ?? null, ok: e.ok, error: e.error ?? null, fallback: e.fallback ?? null, at: e.at };
  }
  return [...byId.values()];
}

export const nextId = (records) => `P-${records.reduce((max, r) => Math.max(max, idNumber(r.id)), 0) + 1}`;

export const isPending = (r) => r.status === "pending";

export const undelivered = (r) => (r.status === "approved" || r.status === "rejected") && r.delivery?.ok === false;

// Pending first (oldest first: the first posted is the first reviewed), then answered, newest first.
export function ordered(records) {
  const pending = records.filter(isPending).sort((a, b) => idNumber(a.id) - idNumber(b.id));
  const rest = records.filter((r) => !isPending(r)).sort((a, b) => idNumber(b.id) - idNumber(a.id));
  return [...pending, ...rest];
}
