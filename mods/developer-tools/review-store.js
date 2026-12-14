// A review queue as pure functions: items an agent adds for Alex to approve or reject, folded from
// an append-only event log. Proofs and ticket drafts each pass their own id prefix and record
// shape. No imports, so it loads in both Node (`hx`) and the Developer tools page.

export const idNumber = (id) => Number(String(id).replace(/^[A-Z]+-/, "")) || 0;

// Events in file order -> records by id. An unparseable line (a write in progress) and an event
// for an unknown id are skipped. `shape(addEvent)` gives the item's own fields; `more(record,
// event)` handles events beyond add, approve, reject, withdraw and delivery, and also sees an
// approve or reject after it applies, for fields the answer carries.
export function foldReviews(text, shape, more = () => {}) {
  const byId = new Map();
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.ev === "add") {
      byId.set(e.id, {
        id: e.id, ...shape(e), asker: e.asker ?? null, replaces: e.replaces ?? null,
        status: "pending", verdict_note: null, answered_at: null, answered_by: null, delivery: null, undone: [], created_at: e.at,
      });
      continue;
    }
    const r = byId.get(e.id);
    if (!r) continue;
    if ((e.ev === "approve" || e.ev === "reject") && r.status === "pending") {
      Object.assign(r, { status: e.ev === "approve" ? "approved" : "rejected", verdict_note: e.note || null, answered_at: e.at, answered_by: e.by ?? "Alex", delivery: null });
      more(r, e);
    } else if (e.ev === "undo" && isAnswered(r)) {
      // Alex took the answer back (P-3: a rejection note sent with Approve): the item waits again.
      r.undone.push({ status: r.status, note: r.verdict_note, at: e.at });
      Object.assign(r, { status: "pending", verdict_note: null, answered_at: null, answered_by: null, delivery: null });
    } else if (e.ev === "withdraw" && r.status === "pending") Object.assign(r, { status: "withdrawn", verdict_note: e.reason ?? "", answered_at: e.at });
    else if (e.ev === "delivery" && r.status === e.of) r.delivery = { to: e.to, name: e.name ?? null, ok: e.ok, error: e.error ?? null, fallback: e.fallback ?? null, at: e.at };
    // An approve or reject that comes after the answer is ignored, so it cannot change answer fields.
    else if (e.ev !== "approve" && e.ev !== "reject") more(r, e);
  }
  return [...byId.values()];
}

export const nextId = (records, prefix) => `${prefix}-${records.reduce((max, r) => Math.max(max, idNumber(r.id)), 0) + 1}`;

export const isPending = (r) => r.status === "pending";

export const isAnswered = (r) => r.status === "approved" || r.status === "rejected";

// An undo's notice is a delivery too: the agent must hear that the earlier answer no longer holds.
export const undelivered = (r) => (isAnswered(r) || (isPending(r) && r.undone.length > 0)) && r.delivery?.ok === false;

// Pending first (oldest first: the first posted is the first reviewed), then answered, newest first.
export function ordered(records) {
  const pending = records.filter(isPending).sort((a, b) => idNumber(a.id) - idNumber(b.id));
  const rest = records.filter((r) => !isPending(r)).sort((a, b) => idNumber(b.id) - idNumber(a.id));
  return [...pending, ...rest];
}
