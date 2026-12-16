// What waits on Alex in the review queues (hx review, hx proof), as pure functions. A mod cannot
// import another mod's files, so this repeats the status rules of
// mods/developer-tools/review-store.js that decide "pending". No imports: plain node tests it.

export const KINDS = [
  { key: "reviews", label: "PR reviews", file: "reviews/reviews.jsonl" },
  { key: "proofs", label: "Proofs", file: "proofs/proofs.jsonl" },
  // No file: the tab bar asks `hx ticket` and shares the items as "review.tickets".
  { key: "tickets", label: "Ticket drafts" },
];

// Each item belongs to its asker's workspace (root); ones recorded before that belong to dev.
export const LEGACY_ROOT = "r-dev";
export const rootOf = (asker) => asker?.root ?? LEGACY_ROOT;

const idNumber = (id) => Number(String(id).replace(/^[A-Z]+-/, "")) || 0;

const prLabel = (p) => (p?.repo && p?.number ? `${p.repo}#${p.number}` : null);

function title(e) {
  if (Array.isArray(e.prs)) return [e.prs.map(prLabel).filter(Boolean).join(" + "), e.result].filter(Boolean).join(": ");
  return [e.ticket, e.pr, e.note].filter(Boolean).join(": ");
}

// Event log text -> the items still pending, oldest first.
export function pending(text) {
  const byId = new Map();
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.ev === "add") {
      byId.set(e.id, { id: e.id, title: title(e), asker: e.asker?.name ?? null, root: rootOf(e.asker), at: e.at ?? null, status: "pending" });
      continue;
    }
    const r = byId.get(e.id);
    if (!r) continue;
    if ((e.ev === "approve" || e.ev === "reject") && r.status === "pending") r.status = "answered";
    else if (e.ev === "withdraw" && r.status === "pending") r.status = "withdrawn";
    else if (e.ev === "undo" && r.status === "answered") r.status = "pending";
  }
  return [...byId.values()].filter((r) => r.status === "pending").sort((a, b) => idNumber(a.id) - idNumber(b.id));
}

// The items of one workspace, every kind. An item with no root (an old ticket list) is dev's.
export function inRoot(byKind, rootId) {
  const want = rootId ?? LEGACY_ROOT;
  return Object.fromEntries(Object.entries(byKind).map(([k, items]) => [k, (items ?? []).filter((i) => (i.root ?? LEGACY_ROOT) === want)]));
}

export function countByRoot(items) {
  const out = {};
  for (const i of items ?? []) { const r = i.root ?? LEGACY_ROOT; out[r] = (out[r] ?? 0) + 1; }
  return out;
}

export const total = (byKind) => KINDS.reduce((sum, k) => sum + (byKind[k.key]?.length ?? 0), 0);
