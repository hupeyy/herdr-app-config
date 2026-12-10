// The proofs store (~/.claude/proofs/proofs.jsonl), shared by `hx proof` and the Proofs page.
import { foldReviews, nextId as next, isPending, undelivered, ordered } from "./review-store.js";

export { isPending, undelivered, ordered };

export const fold = (text) => foldReviews(text, (e) => ({
  ticket: e.ticket ?? null, pr: e.pr ?? null, branch: e.branch ?? null, note: e.note ?? "", files: e.files ?? [],
}));

export const nextId = (records) => next(records, "P");
