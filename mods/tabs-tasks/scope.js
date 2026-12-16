// What waits on Alex, counted per workspace (root). hx decide, review, proof and ticket record the
// asker's root; records from before that belong to the dev workspace. No imports: node tests it.

export const LEGACY_ROOT = "r-dev";
export const rootOf = (asker) => asker?.root ?? LEGACY_ROOT;

// Open decisions in the hx decide event log, by root. A mod cannot import another mod's files, so
// this repeats the one rule of mods/decisions/store.js it needs: added, and not answered or
// withdrawn (an answer that asks for more leaves it open).
export function openDecisions(text) {
  const root = new Map(), open = new Set();
  for (const line of String(text ?? "").split("\n")) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.ev === "add") root.set(e.id, rootOf(e.asker));
    if (e.ev === "add" || e.ev === "reopen") open.add(e.id);
    else if ((e.ev === "answer" && !e.more) || e.ev === "withdraw") open.delete(e.id);
  }
  return countBy([...open].map((id) => root.get(id) ?? LEGACY_ROOT));
}

// Items waiting in a review queue (hx review, hx proof), by root: the pending rule of
// mods/developer-tools/review-store.js, repeated for the same reason.
export function waitingReviews(text) {
  const status = new Map(), root = new Map();
  for (const line of String(text ?? "").split("\n")) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const was = status.get(e.id);
    if (e.ev === "add") { status.set(e.id, "pending"); root.set(e.id, rootOf(e.asker)); }
    else if ((e.ev === "approve" || e.ev === "reject") && was === "pending") status.set(e.id, "answered");
    else if (e.ev === "withdraw" && was === "pending") status.set(e.id, "withdrawn");
    else if (e.ev === "undo" && was === "answered") status.set(e.id, "pending");
  }
  return countBy([...status].filter(([, s]) => s === "pending").map(([id]) => root.get(id)));
}

export function countBy(roots) {
  const out = {};
  for (const r of roots) out[r] = (out[r] ?? 0) + 1;
  return out;
}

// The count for the workspace on screen. No workspace yet (first start): the dev one.
export const countFor = (byRoot, rootId) => byRoot?.[rootId ?? LEGACY_ROOT] ?? 0;
