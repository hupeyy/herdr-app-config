// The PR reviews store (~/.claude/reviews/reviews.jsonl), shared by `hx review` and the Reviews page.
// One item is one drafted review (one PR, or an FE+BE pair). An approved item becomes "posted"
// once the agent records that it posted the review on GitHub.
import { foldReviews, nextId as next, isPending, undelivered, ordered } from "./review-store.js";

export { isPending, undelivered, ordered };

export const OUTCOMES = {
  approve: "APPROVE, no body",
  comment: "COMMENT",
  "request-changes": "REQUEST_CHANGES",
  "fix-approve": "Fix and approve",
};

// What the main button says, and the Status word once GitHub has it.
export const POST_LABEL = {
  approve: "Post approval",
  comment: "Post comments",
  "request-changes": "Post changes requested",
  "fix-approve": "Fix, then approve",
};
export const POSTED_LABEL = { approve: "Approved", comment: "Commented", "request-changes": "Changes requested", "fix-approve": "Fixed, approved" };

// Alex can pick another outcome when approving; `drafted` keeps what the agent proposed.
export const fold = (text) => foldReviews(text, (e) => ({
  prs: e.prs ?? [], risk: e.risk ?? null, result: e.result ?? "", outcome: e.outcome ?? "comment", drafted: e.outcome ?? "comment",
  body: e.body ?? "", comments: e.comments ?? [], batch: e.batch ?? null, posted_at: null, posted_url: null,
}), (r, e) => {
  if (e.ev === "approve" && OUTCOMES[e.outcome]) r.outcome = e.outcome;
  else if (e.ev === "posted" && r.status === "approved") Object.assign(r, { status: "posted", posted_at: e.at, posted_url: e.url ?? null });
});

export const nextId = (records) => next(records, "R");

export const prLabel = (p) => `${p.repo}#${p.number}`;
export const prsLabel = (r) => r.prs.map(prLabel).join(" + ");
export const outcomeName = (r) => OUTCOMES[r.outcome] ?? r.outcome;

// Nothing to post but the approval itself, so it is safe to approve in bulk.
export const isBareApprove = (r) => r.outcome === "approve" && !r.body && !r.comments.length;

// "https://github.com/o/r/pull/12", "o/r#12" or "r#12" (owner defaults) -> { owner, repo, number, url }.
export function parsePr(ref, owner = "ripplepoint") {
  const s = String(ref ?? "").trim();
  const m = s.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/)
    ?? s.match(/^(?:([\w.-]+)\/)?([\w.-]+)#(\d+)$/);
  if (!m) return null;
  const [, o = owner, repo, n] = m;
  const number = Number(n);
  return { owner: o, repo, number, url: `https://github.com/${o}/${repo}/pull/${number}` };
}
