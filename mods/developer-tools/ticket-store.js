// The ticket drafts store (~/.claude/tickets/drafts.jsonl), shared by `hx ticket` and the Tickets
// page. An approved draft becomes "filed" once the agent records the key it created.
import { foldReviews, nextId as next, isPending, undelivered, ordered } from "./review-store.js";

export { isPending, undelivered, ordered };

export const fold = (text) => foldReviews(text, (e) => ({
  title: e.title ?? "", body: e.body ?? "", tracker: e.tracker ?? "linear", team: e.team ?? null,
  type: e.type ?? null, points: e.points ?? null, repo: e.repo ?? null, parent: e.parent ?? null,
  batch: e.batch ?? null, key: null, url: null, filed_at: null,
}), (r, e) => {
  if (e.ev === "filed" && r.status === "approved") Object.assign(r, { status: "filed", key: e.key, url: e.url ?? null, filed_at: e.at });
});

export const nextId = (records) => next(records, "T");

export const trackerName = (r) => (r.tracker === "jira" ? `Jira ${r.team ?? "RIPPLE"}` : `Linear ${r.team ?? "RPT"}`);

// "Linear RPT, Bug, 2 pts, RP_25, parent RPT-40"
export const ticketMeta = (r) => [trackerName(r), r.type, r.points != null && `${r.points} ${r.points === 1 ? "pt" : "pts"}`, r.repo, r.parent && `parent ${r.parent}`].filter(Boolean).join(", ");
